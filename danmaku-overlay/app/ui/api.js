'use strict';

// 控制中心：本地 HTTP 服务 + 路由。
// 只监听 127.0.0.1，按钮控制 开浏览器 / 开始抓 / 开弹幕窗 / 关键词过滤。

const fs = require('fs');
const http = require('http');
const path = require('path');
const cfg = require('../core/config');
const cdp = require('../core/cdp');
const collector = require('../core/collector');
const overlay = require('../core/overlay');
const { now, ring, stats, funnel, runtime, saveCfg, saveFilter, saveDanmakuCfg } = require('../core/state');
const { json, readBody } = require('./http-utils');

// 图标等静态资源。只放行白名单里的文件名，别把整个 assets 目录暴露成文件服务器。
const ICON_MIME = {
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

// Edge 的 --app 窗口任务栏图标取自页面 favicon，所以这里必须能拿到 icon.ico。
// 顺带给一套 manifest，将来真要「安装成应用」也是现成的。
function webmanifest() {
  const icon = (s, purpose) => ({
    src: `/assets/icon-${s}.png`,
    sizes: `${s}x${s}`,
    type: 'image/png',
    purpose,
  });
  return {
    name: '弹幕控制中心',
    short_name: '弹幕控制',
    description: '抖音直播间弹幕采集与弹幕窗控制',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#0b0d10',
    theme_color: '#0b0d10',
    icons: [icon(192, 'any'), icon(256, 'any'), icon(512, 'any')],
  };
}

function sendAsset(res, name) {
  const isManifest = name.endsWith('.webmanifest');
  let body;
  if (isManifest) {
    body = Buffer.from(JSON.stringify(webmanifest(), null, 2), 'utf8');
  } else {
    try {
      body = fs.readFileSync(path.join(cfg.ASSETS, name));
    } catch {
      return json(res, 404, { ok: false, note: '没有这个图标' });
    }
  }
  res.writeHead(200, {
    'Content-Type': isManifest ? ICON_MIME['.webmanifest'] : (ICON_MIME[path.extname(name)] || 'application/octet-stream'),
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(body);
}

async function snapshot() {
  return {
    state: require('../core/state').state,
    active: runtime.active,
    overlay: !!runtime.overlay,
    overlayPid: runtime.overlay ? runtime.overlay.pid : 0,
    overlayStats: overlay.readOverlayStats(),
    browser: await cdp.hasDebug(),
    overlayCfg: Object.assign({}, runtime.overlayCfg, {
      maxItems: cfg.maxItemsFor(runtime.overlayCfg.region),
      speedMin: cfg.SPEED_MIN, speedMax: cfg.SPEED_MAX,
    }),
    filter: { keywords: runtime.keywords, blocked: stats.blocked },
    danmaku: {
      cooldown: runtime.danmakuCfg.cooldown,
      scope: runtime.danmakuCfg.scope,
      cooled: funnel.cool,
      cooldownMax: cfg.COOLDOWN_MAX,
    },
    log: ring.slice(-120),
    uptime: Math.round((now() - stats.startedAt) / 1000),
  };
}

function startUi() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;

    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const html = fs.readFileSync(cfg.UI_HTML, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html);
      }

      // 图标：favicon 走根路径（浏览器默认就去这儿找），其余走 /assets/。
      // 白名单匹配，不做目录遍历。
      if (req.method === 'GET') {
        if (p === '/favicon.ico') return sendAsset(res, 'icon.ico');
        if (p === '/manifest.webmanifest') return sendAsset(res, 'manifest.webmanifest');
        const m = p.match(/^\/assets\/(icon(?:-\d+)?\.(?:png|ico|svg))$/);
        if (m) return sendAsset(res, m[1]);
      }

      if (req.method === 'GET' && p === '/api/state') return json(res, 200, await snapshot());

      if (req.method === 'POST') {
        if (p === '/api/open-browser') {
          if (await cdp.hasDebug()) return json(res, 200, { ok: true, note: '浏览器已经开着，直接在那边挑直播间' });
          cdp.launchBrowser();
          const up = await cdp.waitDebug(20000);
          return json(res, 200, { ok: up, note: up ? '浏览器已打开' : '浏览器调试端口没起来，看日志' });
        }
        if (p === '/api/start') {
          // 用户挑好直播间才点这个按钮：先强制重连到当前可见的页面，
          // 再开始抓，避免沿用启动时锁定的首页推荐间。
          let reattached = false;
          try { reattached = await collector.reattach(); } catch (e) { console.log('重连失败：' + e.message); }
          runtime.active = true;
          console.log('开始抓弹幕');
          return json(res, 200, {
            ok: true,
            note: reattached ? '已接入当前直播间，开始抓取' : '已开始抓取（没找到可接入的直播间，检查浏览器）',
          });
        }
        if (p === '/api/stop') {
          runtime.active = false;
          console.log('停止抓弹幕');
          return json(res, 200, { ok: true, note: '已停止抓取' });
        }
        if (p === '/api/overlay/config') {
          const body = await readBody(req);
          const region = ['full', 'half', 'quarter'].includes(body.region) ? body.region : runtime.overlayCfg.region;
          let fontSize = Number(body.fontSize);
          fontSize = Number.isFinite(fontSize) ? Math.min(60, Math.max(18, Math.round(fontSize))) : runtime.overlayCfg.fontSize;
          let speed = Number(body.speed);
          speed = Number.isFinite(speed) ? cfg.clampSpeed(speed) : runtime.overlayCfg.speed;
          let opacity = Number(body.opacity);
          opacity = Number.isFinite(opacity) && opacity > 0
            ? cfg.clampOpacity(opacity)
            : runtime.overlayCfg.opacity;

          // 区域、字号和流速是弹幕窗的启动参数，变了得重启；透明度是弹幕窗每 0.5 秒自己读文件的，
          // 所以它变了不算 changed —— 拖动滑块时不该把正在飘的弹幕全清掉
          const changed = region !== runtime.overlayCfg.region
            || fontSize !== runtime.overlayCfg.fontSize
            || speed !== runtime.overlayCfg.speed;
          const opacityChanged = opacity !== runtime.overlayCfg.opacity;
          runtime.overlayCfg.region = region;
          runtime.overlayCfg.fontSize = fontSize;
          runtime.overlayCfg.speed = speed;
          runtime.overlayCfg.opacity = opacity;
          if (changed || opacityChanged) saveCfg();

          if (changed && runtime.overlay) {
            overlay.stopOverlay();
            overlay.startOverlay();
            console.log(`显示的设置改了：区域 ${region}，字号 ${fontSize}，流速 ${speed}px/s，弹幕窗已重启`);
            return json(res, 200, { ok: true, note: '已应用，弹幕窗重启了', cfg: runtime.overlayCfg });
          }
          if (opacityChanged && runtime.overlay) {
            return json(res, 200, { ok: true, note: `透明度 ${Math.round(opacity * 100)}%（即时生效）`, cfg: runtime.overlayCfg });
          }
          if (opacityChanged) {
            return json(res, 200, { ok: true, note: `透明度 ${Math.round(opacity * 100)}%，开弹幕窗时生效`, cfg: runtime.overlayCfg });
          }
          return json(res, 200, { ok: true, note: changed ? '已保存，开弹幕窗时生效' : '没有变化', cfg: runtime.overlayCfg });
        }
        if (p === '/api/danmaku/config') {
          const body = await readBody(req);
          const cooldown = cfg.clampCooldown(body.cooldown === undefined ? runtime.danmakuCfg.cooldown : body.cooldown);
          const scope = cfg.COOLDOWN_SCOPES.includes(body.scope) ? body.scope : runtime.danmakuCfg.scope;

          // 冷却判定在采集侧（pushText），所以改完立刻生效，不用重启弹幕窗
          const changed = cooldown !== runtime.danmakuCfg.cooldown || scope !== runtime.danmakuCfg.scope;
          runtime.danmakuCfg.cooldown = cooldown;
          runtime.danmakuCfg.scope = scope;
          if (changed) {
            saveDanmakuCfg();
            console.log(cooldown > 0
              ? `上屏冷却：${scope === 'all' ? '所有人' : '同一个人'}说同一句话，${cooldown} 秒内只上一次屏`
              : '上屏冷却已关（仍挡抖音重发的重复弹幕）');
          }
          return json(res, 200, {
            ok: true,
            note: !changed ? '没有变化'
              : cooldown === 0 ? '冷却已关，只挡抖音重发的重复弹幕'
                : `${scope === 'all' ? '所有人' : '同一个人'}说同一句话，${cooldown} 秒内只上一次屏`,
            danmaku: runtime.danmakuCfg,
          });
        }
        if (p === '/api/filter/add') {
          const body = await readBody(req);
          const k = String(body.keyword || '').replace(/\s+/g, ' ').trim();
          if (!k) return json(res, 200, { ok: false, note: '关键词是空的' });
          if (k.length > 30) return json(res, 200, { ok: false, note: '关键词最多 30 个字' });
          if (runtime.keywords.some((x) => x.k.toLowerCase() === k.toLowerCase())) {
            return json(res, 200, { ok: false, note: `「${k}」已经在里面了` });
          }
          if (runtime.keywords.length >= cfg.MAX_KEYWORDS) {
            return json(res, 200, { ok: false, note: `最多 ${cfg.MAX_KEYWORDS} 个关键词` });
          }
          runtime.keywords.push({ k, hits: 0, last: '', lastAt: 0 });
          saveFilter();
          console.log(`加了过滤关键词：${k}`);
          return json(res, 200, { ok: true, note: `已加「${k}」`, keywords: runtime.keywords });
        }
        if (p === '/api/filter/remove') {
          const body = await readBody(req);
          const k = String(body.keyword || '').trim();
          const before = runtime.keywords.length;
          runtime.keywords = runtime.keywords.filter((x) => x.k !== k);
          saveFilter();
          const gone = before !== runtime.keywords.length;
          if (gone) console.log(`删了过滤关键词：${k}`);
          return json(res, 200, { ok: gone, note: gone ? `已删「${k}」` : '没这个关键词', keywords: runtime.keywords });
        }
        if (p === '/api/filter/clear') {
          runtime.keywords = [];
          saveFilter();
          console.log('清空了过滤关键词');
          return json(res, 200, { ok: true, note: '已清空', keywords: runtime.keywords });
        }
        if (p === '/api/overlay/start') return json(res, 200, overlay.startOverlay());
        if (p === '/api/overlay/stop') return json(res, 200, overlay.stopOverlay());
        if (p === '/api/quit') {
          overlay.stopOverlay();
          json(res, 200, { ok: true, note: '已退出' });
          setTimeout(() => process.exit(0), 300);
          return;
        }
      }

      json(res, 404, { ok: false, note: '没有这个接口' });
    } catch (e) {
      json(res, 500, { ok: false, note: String(e.message || e) });
    }
  });

  server.on('error', (e) => {
    console.log(`控制台端口 ${cfg.UI_PORT} 起不来：${e.message}`);
  });

  server.listen(cfg.UI_PORT, '127.0.0.1', () => {
    console.log(`控制中心：http://127.0.0.1:${cfg.UI_PORT}`);
  });
}

module.exports = { startUi, snapshot };
