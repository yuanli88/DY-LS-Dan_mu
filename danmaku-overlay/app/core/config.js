'use strict';

// 命令行参数、路径常量、页面注入表达式、配置加载。
// 所有路径以项目根 ROOT 为基准；core/ 在 app/ 下再下一层，所以 ROOT 要退两级。

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

const args = process.argv.slice(2);
const flag = (n) => args.includes('--' + n);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  if (i < 0) return d;
  return args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};

// 测试时可以用 --runtime runtime/test 指到别处，免得跟正在跑的实例抢同一份文件
const RUNTIME = path.join(ROOT, opt('runtime', 'runtime'));
const STATE_FILE = path.join(RUNTIME, 'state.json');
const FEED_FILE = path.join(RUNTIME, 'danmaku.jsonl');
const CFG_FILE = path.join(RUNTIME, 'overlay-config.json');
const FILTER_FILE = path.join(RUNTIME, 'keyword-filter.json');
const DANMAKU_CFG_FILE = path.join(RUNTIME, 'danmaku-config.json');
const OVERLAY_STATS_FILE = path.join(RUNTIME, 'overlay-stats.json');
const ROOM_TIDY_FILE = path.join(RUNTIME, 'room-tidy-config.json');

const PORT = Number(opt('port', 9222));
const PROFILE = path.join(ROOT, 'edge-profile-' + PORT);
const UI = flag('ui');
const UI_PORT = Number(opt('ui-port', 8787));
const KEEP_PAGE_DANMAKU = flag('keep-danmaku');
const UI_HTML = path.join(__dirname, '..', 'control.html');
const ASSETS = path.join(__dirname, '..', 'assets');
const OVERLAY_SCRIPT = path.join(ROOT, 'app', 'danmaku-dib.ps1');

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const DEDUP_MS = 700;          // 同句话在多少毫秒内算重复（挡抖音重发/重连后的补发）
const WS_IDLE_MS = 15000;      // 弹幕流多久没有任何帧就认为断流（不是"没说话"，是"没帧"）
const MAX_KEYWORDS = 50;

// 同屏条数上限。0 = 不设上限，能挂多少条由轨道让位自己决定
const MAX_ITEMS = { full: 0, half: 0, quarter: 0 };
const maxItemsFor = (region) => (region in MAX_ITEMS ? MAX_ITEMS[region] : 0);

// 页面上那层弹幕还是要藏掉：小黄鸭只该补干净的画面
const HIDE_CSS = `[class*="webcast-chatroom"]{visibility:hidden !important}`;

// 读页面：只要房间信息（房间号/主播/分辨率/清晰度/可见性）。
// 弹幕本身不从这里读，只走 WebSocket 弹幕流，见 collector.js
const readExpr = () => `(() => {
  const out = { url: location.href, title: document.title, vis: document.visibilityState, meta: {} };

  // 抖音有两套地址：live.douyin.com/<房间号>，和 www.douyin.com/follow/live/<房间号>（关注页里嵌的播放器）
  // 后者 pathname 不是 /数字 开头，所以房间号改成从整条 path 里捞第一段 6 位以上数字
  const m = location.pathname.match(/(\\d{6,})/);
  out.room = m ? m[1] : '';
  const tm = document.title.match(/^(.*?)的抖音直播间/);
  out.anchor = tm ? tm[1] : '';

  const v = document.querySelector('video');
  if (v && v.videoWidth) { out.meta.w = v.videoWidth; out.meta.h = v.videoHeight; }

  const qBox = document.querySelector('div.douyin-player-controls-right');
  if (qBox) {
    const qt = qBox.textContent || '';
    const hit = qt.match(/原画|蓝光|超清|高清|标清/);
    if (hit) out.meta.quality = hit[0];
  }

  return out;
})()`;

const hideExpr = `(() => {
  if (${KEEP_PAGE_DANMAKU}) return false;
  if (document.getElementById('dyget-hide-danmaku')) return false;
  const s = document.createElement('style');
  s.id = 'dyget-hide-danmaku';
  s.textContent = ${JSON.stringify(HIDE_CSS)};
  document.head.appendChild(s);
  return true;
})()`;

// 弹幕窗显示参数：区域 + 字号 + 透明度 + 流速。启动时从 runtime 读回来。
// 区域、字号和流速是启动参数，改了要重启弹幕窗；透明度由弹幕窗自己轮询这个文件，改完立刻生效
const OPACITY_MIN = 0.2;       // 再低就基本看不清了，留个下限免得调成"看不见"
const OPACITY_MAX = 1;
const clampOpacity = (v) => Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Math.round(v * 100) / 100));

// 流速：每秒横移多少像素。60 约 32 秒穿过 1920，600 约 3.2 秒
const SPEED_MIN = 60;
const SPEED_MAX = 600;
const clampSpeed = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(n)));
};

function loadOverlayCfg() {
  const cfg = { region: 'full', fontSize: 30, opacity: 0.95, speed: 180 };
  try {
    const saved = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    if (['full', 'half', 'quarter'].includes(saved.region)) cfg.region = saved.region;
    if (Number.isFinite(saved.fontSize)) cfg.fontSize = saved.fontSize;
    if (Number.isFinite(saved.opacity)) cfg.opacity = clampOpacity(saved.opacity);
    const speed = clampSpeed(saved.speed);
    if (speed !== null) cfg.speed = speed;
  } catch {}
  return cfg;
}

// 上屏冷却：同一句话在这段时间内不再上屏。
// 跟下面那个 700ms 的 DEDUP_MS 不是一回事 —— 那个挡的是抖音重连补发，
// 这个挡的是观众刷屏（一堆人「666」「哈哈哈」）。0 = 只留 DEDUP_MS 那层
const COOLDOWN_MAX = 30;
const COOLDOWN_SCOPES = ['user', 'all'];

function clampCooldown(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(COOLDOWN_MAX, Math.max(0, Math.round(n)));
}

function loadDanmakuCfg() {
  const out = { cooldown: 0, scope: 'user' };
  try {
    const saved = JSON.parse(fs.readFileSync(DANMAKU_CFG_FILE, 'utf8'));
    out.cooldown = clampCooldown(saved.cooldown);
    if (COOLDOWN_SCOPES.includes(saved.scope)) out.scope = saved.scope;
  } catch {}
  return out;
}

// 一键整理直播间：进房后自动关画面弹幕 + 开屏蔽礼物特效。默认开着，用户可关
function loadRoomTidyCfg() {
  const out = { auto: true };
  try {
    const saved = JSON.parse(fs.readFileSync(ROOM_TIDY_FILE, 'utf8'));
    if (typeof saved.auto === 'boolean') out.auto = saved.auto;
  } catch {}
  return out;
}

// 用户自己加的关键词。内置规则不进这张表，控制中心也只显示这张表
function loadKeywords() {
  let out = [];
  try {
    const saved = JSON.parse(fs.readFileSync(FILTER_FILE, 'utf8'));
    if (Array.isArray(saved)) {
      out = saved
        .map((x) => (typeof x === 'string' ? { k: x } : x))
        .filter((x) => x && typeof x.k === 'string' && x.k.trim())
        .slice(0, MAX_KEYWORDS)
        .map((x) => ({
          k: x.k.trim(),
          hits: Number.isFinite(x.hits) ? x.hits : 0,
          last: typeof x.last === 'string' ? x.last : '',
          lastAt: Number.isFinite(x.lastAt) ? x.lastAt : 0,
        }));
    }
  } catch {}
  return out;
}

module.exports = {
  ROOT, args, flag, opt,
  RUNTIME, STATE_FILE, FEED_FILE, CFG_FILE, FILTER_FILE, DANMAKU_CFG_FILE, OVERLAY_STATS_FILE, ROOM_TIDY_FILE,
  PORT, PROFILE, UI, UI_PORT, KEEP_PAGE_DANMAKU, UI_HTML, ASSETS, OVERLAY_SCRIPT,
  BROWSERS, PS_EXE, readExpr, hideExpr,
  DEDUP_MS, WS_IDLE_MS, MAX_KEYWORDS, MAX_ITEMS, maxItemsFor,
  OPACITY_MIN, OPACITY_MAX, clampOpacity,
  SPEED_MIN, SPEED_MAX, clampSpeed,
  COOLDOWN_MAX, COOLDOWN_SCOPES, clampCooldown, loadDanmakuCfg,
  loadOverlayCfg, loadKeywords, loadRoomTidyCfg,
};
