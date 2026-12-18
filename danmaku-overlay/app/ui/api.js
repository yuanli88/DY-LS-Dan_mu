'use strict';

// 控制中心：本地 HTTP 服务 + 路由。
// 只监听 127.0.0.1，按钮控制 开浏览器 / 开始抓 / 开弹幕窗 / 关键词过滤。

const fs = require('fs');
const http = require('http');
const path = require('path');
const cfg = require('../core/config');
const cdp = require('../core/cdp');
const collector = require('../core/collector');
const collectorDrama = require('../core/collector-drama');
const overlay = require('../core/overlay');
const roomTidy = require('../core/room-tidy');
const pageClean = require('../core/page-clean');
const rooms = require('../core/rooms');
const shutdown = require('../core/shutdown');
const { now, ring, stats, funnel, runtime, state, writeState, saveCfg, saveFilter, saveDanmakuCfg, saveRoomTidyCfg, saveSourceCfg, saveDramaCfg } = require('../core/state');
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
  const src = runtime.sourceCfg.source;
  const isDrama = src === 'drama';
  return {
    state: require('../core/state').state,
    active: runtime.active,
    overlay: !!runtime.overlay,
    overlayPid: runtime.overlay ? runtime.overlay.pid : 0,
    overlayStats: overlay.readOverlayStats(),
    source: src,
    sources: cfg.SOURCES.map((s) => ({ key: s, name: cfg.SOURCE_NAMES[s] })),
    browser: await cdp.hasDebug(),
    dramaPort: await cdp.hasDebugOn(cfg.DRAMA_PORT),
    drama: isDrama ? {
      port: cfg.DRAMA_PORT,
      connected: !!(runtime.drama && (state.phase === 'reading' || state.phase === 'paused')),
      seriesId: (state.drama && state.drama.seriesId) || '',
      videoId: (state.drama && state.drama.videoId) || '',
      seriesTitle: (state.drama && state.drama.seriesTitle) || '',
      t: (state.drama && state.drama.t) || 0,
      paused: !!(state.drama && state.drama.paused),
      cursor: (state.drama && state.drama.cursor) || 0,
      items: (state.drama && state.drama.items) || 0,
      hidden: !!(state.drama && state.drama.hidden),
      funnel: (state.drama && state.drama.funnel) || null,
      latencyMs: (state.drama && state.drama.latencyMs) || 0,
      rate10: (state.drama && state.drama.rate10) || 0,
      cfg: Object.assign({}, runtime.dramaCfg),
    } : null,
    overlayCfg: Object.assign({}, runtime.overlayCfg, {
      maxItems: cfg.maxItemsFor(runtime.overlayCfg.region),
      speedMin: cfg.SPEED_MIN, speedMax: cfg.SPEED_MAX,
    }),
    // 命中数按来源取：短剧用 state.blocked（collector-drama 聚合），抖音用 stats.blocked
    filter: { keywords: runtime.keywords, blocked: isDrama ? state.blocked : stats.blocked },
    roomTidy: roomTidy.snapshot(),
    pageClean: pageClean.snapshot(),
    rooms: rooms.snapshot(),
    danmaku: isDrama ? {
      cooldown: runtime.dramaCfg.cooldown,
      scope: runtime.dramaCfg.scope,
      cooled: (state.drama && state.drama.funnel && state.drama.funnel.cool) || 0,
      cooldownMax: cfg.COOLDOWN_MAX,
      dedup: runtime.dramaCfg.dedup,
    } : {
      cooldown: runtime.danmakuCfg.cooldown,
      scope: runtime.danmakuCfg.scope,
      cooled: funnel.cool,
      cooldownMax: cfg.COOLDOWN_MAX,
    },
    log: ring.slice(-120),
    uptime: Math.round((now() - stats.startedAt) / 1000),
  };
}

// 浏览器相关的重操作（打开 / 切换直播间）串成一条队列：
// 用户连点「打开抖音」和快速链接时可能同时到达，串行之后
// 只会起一个浏览器，也按请求先后落地，不会两次 launch 抢同一个配置目录或开两个标签。
let browserQueue = Promise.resolve();
function queueBrowser(task) {
  const run = browserQueue.then(task, task);
  browserQueue = run.then(() => {}, () => {});
  return run;
}

// 一键退出：先回包，再延时执行。
// 延时的意义：网页刷新也会触发 beforeunload/pagehide，新页面加载后调 /api/cancel-shutdown
// 就能把这次退出取消掉；真正关窗没有新页面，延时到了就全关。
let shuttingDown = false;
let shutdownTimer = null;
let shutdownToken = null;
const cancelledTokens = new Map(); // token -> 时间，防止「取消」比 beacon 先到时反而没取消掉
const SHUTDOWN_DELAY = 1800;

async function doShutdown() {
  runtime.active = false;
  try { if (runtime.conn) runtime.conn.close(); } catch {}
  overlay.stopOverlay();
  shutdown.closeOrphanOverlay();

  const graceful = await cdp.closeBrowser();
  if (graceful) {
    // Browser.close 后端口可能还要一小会儿才释放
    for (let i = 0; i < 4 && (await cdp.hasDebug()); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (await cdp.hasDebug()) shutdown.closeBrowser();

  writeState();
  console.log('一键退出：所有服务已关闭');
  setTimeout(() => process.exit(0), 200);
}

function rememberCancelled(token) {
  if (!token) return;
  const t = now();
  for (const [k, at] of cancelledTokens) if (t - at > 10000) cancelledTokens.delete(k);
  cancelledTokens.set(token, t);
}

function startShutdown(res, token) {
  // 刷新场景：取消请求可能比卸载时发出的 beacon 先到，令牌记下来后到的一次也一并忽略
  if (token && cancelledTokens.has(token)) {
    if (res) json(res, 200, { ok: true, note: '已取消退出' });
    return;
  }
  if (shuttingDown) {
    if (res) json(res, 200, { ok: true, note: '正在关闭所有服务' });
    return;
  }
  shuttingDown = true;
  shutdownToken = token || null;
  if (res) json(res, 200, { ok: true, note: '正在关闭所有服务' });
  shutdownTimer = setTimeout(() => { doShutdown().catch((e) => {
    console.log('退出时出错：' + e.message);
    process.exit(1);
  }); }, SHUTDOWN_DELAY);
}

function cancelShutdown(res, token) {
  rememberCancelled(token);
  if (!shuttingDown || (token && shutdownToken && token !== shutdownToken)) {
    if (res) json(res, 200, { ok: true, note: '没有待执行的退出' });
    return;
  }
  clearTimeout(shutdownTimer);
  shutdownTimer = null;
  shuttingDown = false;
  shutdownToken = null;
  console.log('取消退出：控制中心继续运行');
  if (res) json(res, 200, { ok: true, note: '已取消退出' });
}

// Host 校验：只认本机控制中心自己的地址（防 DNS rebinding）。
// 允许 127.0.0.1 / localhost / [::1]，且端口必须是当前 UI_PORT（未写端口按 80 算）
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
function hostAllowed(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (!h) return false;
  const m = h.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  if (!m) return false;
  if (!LOCAL_HOSTS.includes(m[1])) return false;
  const port = m[2] ? Number(m[2]) : 80;
  return port === cfg.UI_PORT;
}

// Origin 校验：非 GET 请求必须来自本机控制中心页面（或非浏览器客户端，无 Origin）。
// 任意网页的 no-cors POST（text/plain、无预检）会带自己的 Origin，在这里被挡掉
function originAllowed(origin) {
  if (origin === undefined) return true;   // curl / 探针 / 同源 GET 不带的场景
  if (!origin || origin === 'null') return false;
  try {
    const u = new URL(String(origin));
    if (u.protocol !== 'http:') return false;
    if (!LOCAL_HOSTS.includes(u.hostname)) return false;
    return Number(u.port || 80) === cfg.UI_PORT;
  } catch {
    return false;
  }
}

function startUi() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;

    try {
      // 来源校验放在最前：只允许本机控制台自身，挡掉跨站请求与 DNS rebinding
      if (!hostAllowed(req.headers.host)) {
        return json(res, 403, { ok: false, note: 'Host 不允许（只接受本机控制中心地址）' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD' && !originAllowed(req.headers.origin)) {
        return json(res, 403, { ok: false, note: '跨站请求被拒绝' });
      }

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
        // 弹幕来源切换：douyin（抖音直播）/ drama（短剧播放器）。
        // 切换时先停当前抓取并关掉弹幕窗（两边 feed 不同，弹幕窗要换 -Feed 重启），
        // 再切来源、清空另一套采集状态，由用户重新点「开始抓弹幕」
        if (p === '/api/source') {
          const body = await readBody(req);
          const want = cfg.SOURCES.includes(body.source) ? body.source : null;
          if (!want) return json(res, 200, { ok: false, note: '来源只能是 douyin 或 drama' });
          const cur = runtime.sourceCfg.source;
          if (want === cur) return json(res, 200, { ok: true, note: '来源没有变化', source: cur });
          // 切换就停掉当前抓取，避免两个来源同时写
          runtime.active = false;
          if (runtime.overlay) overlay.stopOverlay();
          runtime.sourceCfg.source = want;
          saveSourceCfg();
          if (want === 'drama') {
            // 抖音侧断开、状态复位；短剧侧计数器清零
            try { if (runtime.conn) runtime.conn.close(); } catch {}
            runtime.conn = null; runtime.connPage = ''; runtime.lastUrl = ''; runtime.lastFrameTs = 0;
            collectorDrama.resetStats();
            state.phase = 'idle';
            state.note = '已切到短剧播放器，点「开始抓弹幕」连接';
          } else {
            collectorDrama.detach();
            state.drama = null;
            state.phase = 'idle';
            state.note = '已切到抖音直播，点「开始抓弹幕」';
          }
          state.source = want === 'drama' ? 'drama' : 'ws';
          state.room = ''; state.anchor = ''; state.drama = null;
          writeState();
          console.log(`弹幕来源切换：${cfg.SOURCE_NAMES[want]}`);
          return json(res, 200, { ok: true, note: `已切到${cfg.SOURCE_NAMES[want]}，点「开始抓弹幕」`, source: want });
        }
        // 短剧过滤配置：dedup / cooldown / scope / earlyMs
        if (p === '/api/drama/config') {
          const body = await readBody(req);
          const cur = runtime.dramaCfg;
          const next = Object.assign({}, cur);
          if (body.dedup === true || body.dedup === false) next.dedup = body.dedup;
          if (body.cooldown !== undefined) next.cooldown = cfg.clampCooldown(body.cooldown);
          if (cfg.COOLDOWN_SCOPES.includes(body.scope)) next.scope = body.scope;
          if (body.earlyMs !== undefined) {
            const n = Number(body.earlyMs);
            if (Number.isFinite(n)) next.earlyMs = Math.min(3000, Math.max(0, Math.round(n)));
          }
          const changed = JSON.stringify(next) !== JSON.stringify(cur);
          runtime.dramaCfg = next;
          if (changed) {
            saveDramaCfg();
            console.log(`短剧过滤：去重${next.dedup ? '开' : '关'}，冷却 ${next.cooldown ? next.cooldown + '秒（' + (next.scope === 'all' ? '所有人' : '同一个人') + '）' : '关'}，提前量 ${next.earlyMs}ms`);
          }
          return json(res, 200, { ok: true, note: changed ? '已保存' : '没有变化', dramaCfg: next });
        }
        if (p === '/api/open-browser') {
          if (runtime.sourceCfg.source === 'drama') {
            return json(res, 200, { ok: false, note: '短剧来源不用开抖音浏览器；要抓抖音先切回「抖音直播」' });
          }
          const out = await queueBrowser(async () => {
            if (await cdp.hasDebug()) return { ok: true, note: '浏览器已经开着，直接在那边挑直播间' };
            cdp.launchBrowser();
            const up = await cdp.waitDebug(20000);
            return { ok: up, note: up ? '浏览器已打开' : '浏览器调试端口没起来，看日志' };
          });
          return json(res, 200, out);
        }
        // 常用直播间快速链接：不能用 <a> 直接跳——面板跑在 ui-profile 的 Edge app 里，
        // 跟抓弹幕的调试浏览器不是同一个实例，普通链接只会开错地方（或把面板自己导走）。
        // 统一让后端在抓弹幕浏览器里原地切房，复用同一个标签页与采集连接。
        if (p === '/api/open-room') {
          const body = await readBody(req);
          const target = rooms.parseInput(body.room || body.input || '');
          if (!target) return json(res, 200, { ok: false, note: '房间号或链接不对（要 6 位以上房间号 / live.douyin.com 链接）' });
          const entry = rooms.find(target.room);
          const label = entry && entry.anchor ? `「${entry.anchor}」直播间` : `直播间 ${target.room}`;
          const out = await queueBrowser(async () => {
            const r = await cdp.openUrl(target.url, runtime.connPage);
            return Object.assign({ room: target.room, launched: !!r.launched }, r);
          });
          if (!out.ok) return json(res, 200, out);
          console.log(`打开常用直播间：${entry && entry.anchor ? entry.anchor : target.room}（${target.room}）${out.launched ? '，新开浏览器' : '，原地切房'}`);
          return json(res, 200, Object.assign(out, { note: out.launched ? `已打开浏览器并进入${label}` : `已切换到${label}` }));
        }
        if (p === '/api/rooms/add') {
          const body = await readBody(req);
          if (body.current && !state.room) return json(res, 200, { ok: false, note: '还没读到当前直播间：先点「开始抓弹幕」再收藏' });
          const input = body.current ? state.room : (body.input || '');
          const anchor = body.current ? state.anchor : body.anchor;
          const r = rooms.add(input, anchor);
          if (r.ok) console.log(r.note);
          return json(res, 200, Object.assign(r, { rooms: rooms.snapshot() }));
        }
        if (p === '/api/rooms/remove') {
          const body = await readBody(req);
          const r = rooms.remove(body.room);
          if (r.ok) console.log(r.note);
          return json(res, 200, Object.assign(r, { rooms: rooms.snapshot() }));
        }
        if (p === '/api/start') {
          if (runtime.sourceCfg.source === 'drama') {
            // 短剧来源：先确认 9223 有播放页，再开始抓；真正的调度由 collector-drama.loop 做
            const up = await cdp.hasDebugOn(cfg.DRAMA_PORT);
            if (!up) {
              return json(res, 200, {
                ok: false,
                note: `短剧播放器的调试端口 ${cfg.DRAMA_PORT} 没开：先双击「短剧播放器-调试.bat」启动播放器`,
              });
            }
            runtime.active = true;
            console.log('开始抓弹幕（短剧播放器）');
            return json(res, 200, { ok: true, note: '已连接短剧播放器，开始按播放进度上屏' });
          }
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
          if (runtime.sourceCfg.source === 'drama') {
            // 短剧来源走 dramaCfg：默认不去重、不冷却，只保留关键词；这里只改冷却/范围
            const cur = runtime.dramaCfg;
            const cooldown = cfg.clampCooldown(body.cooldown === undefined ? cur.cooldown : body.cooldown);
            const scope = cfg.COOLDOWN_SCOPES.includes(body.scope) ? body.scope : cur.scope;
            const changed = cooldown !== cur.cooldown || scope !== cur.scope;
            cur.cooldown = cooldown; cur.scope = scope;
            if (changed) {
              saveDramaCfg();
              console.log(cooldown > 0 ? `短剧上屏冷却：${scope === 'all' ? '所有人' : '同一个人'}说同一句话，${cooldown} 秒内只上一次屏` : '短剧上屏冷却已关');
            }
            return json(res, 200, {
              ok: true,
              note: !changed ? '没有变化' : cooldown === 0 ? '短剧冷却已关' : `短剧：${scope === 'all' ? '所有人' : '同一个人'}说同一句话，${cooldown} 秒内只上一次屏`,
              danmaku: { cooldown: cur.cooldown, scope: cur.scope, dedup: cur.dedup },
            });
          }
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
        if (p === '/api/room/tidy') {
          const r = await roomTidy.tidy({ reason: 'manual' });
          return json(res, 200, { ok: r.ok, note: r.note, roomTidy: roomTidy.snapshot() });
        }
        if (p === '/api/page-clean') {
          const body = await readBody(req);
          // 档位只认 0~3 的枚举，不接受任意 CSS；非法或缺失就回退当前值（默认第 1 档），不报 500
          const want = cfg.parsePageCleanPreset(body.preset);
          const cur = runtime.pageCleanCfg;
          const preset = want === null ? cur.preset : want;
          const fullscreenOnly = typeof body.fullscreenOnly === 'boolean' ? body.fullscreenOnly : cur.fullscreenOnly;
          const r = await pageClean.setPreset(preset, fullscreenOnly);
          const bad = body.preset !== undefined && want === null;
          if (r.ok && !bad) console.log(r.note);
          return json(res, 200, {
            ok: r.ok,
            note: bad ? '档位无效（只能是 0~3），保持当前档位' : r.note,
            pageClean: pageClean.snapshot(),
          });
        }
        if (p === '/api/room/tidy/config') {
          const body = await readBody(req);
          const auto = body.auto === true || body.auto === false ? body.auto : runtime.roomTidyCfg.auto;
          const changed = auto !== runtime.roomTidyCfg.auto;
          runtime.roomTidyCfg.auto = auto;
          if (changed) {
            saveRoomTidyCfg();
            console.log(auto ? '进房自动整理：已开启' : '进房自动整理：已关闭');
          }
          return json(res, 200, {
            ok: true,
            note: changed ? (auto ? '之后进入直播间会自动整理' : '已关闭自动整理') : '没有变化',
            roomTidy: roomTidy.snapshot(),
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
        // 旧按钮接口保留，行为升级成和一键退出一致
        if (p === '/api/quit' || p === '/api/shutdown-all') {
          const body = await readBody(req);
          startShutdown(res, body.token);
          return;
        }
        if (p === '/api/cancel-shutdown') {
          const body = await readBody(req);
          cancelShutdown(res, body.token);
          return;
        }
      }

      json(res, 404, { ok: false, note: '没有这个接口' });
    } catch (e) {
      // readBody 超限等带 status 的错误按原状态码回（如 413），其余 500
      const code = e && Number.isInteger(e.status) ? e.status : 500;
      json(res, code, { ok: false, note: String(e.message || e) });
    }
  });

  server.on('error', (e) => {
    console.log(`控制台端口 ${cfg.UI_PORT} 起不来：${e.message}`);
  });

  server.listen(cfg.UI_PORT, '127.0.0.1', () => {
    console.log(`控制中心：http://127.0.0.1:${cfg.UI_PORT}`);
  });
}

module.exports = { startUi, snapshot, hostAllowed, originAllowed };
