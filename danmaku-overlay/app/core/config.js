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

// 测试时可以用 --runtime runtime/test 指到别处，免得跟正在跑的实例抢同一份文件。
// 用 path.resolve：相对路径按项目根解析，传绝对路径也能直接用（path.join 会把绝对路径拼坏）
const RUNTIME = path.resolve(ROOT, opt('runtime', 'runtime'));
const STATE_FILE = path.join(RUNTIME, 'state.json');
const FEED_FILE = path.join(RUNTIME, 'danmaku.jsonl');
const CFG_FILE = path.join(RUNTIME, 'overlay-config.json');
const FILTER_FILE = path.join(RUNTIME, 'keyword-filter.json');
const DANMAKU_CFG_FILE = path.join(RUNTIME, 'danmaku-config.json');
const OVERLAY_STATS_FILE = path.join(RUNTIME, 'overlay-stats.json');
const ROOM_TIDY_FILE = path.join(RUNTIME, 'room-tidy-config.json');
const PAGE_CLEAN_FILE = path.join(RUNTIME, 'page-clean-config.json');
const ROOMS_FILE = path.join(RUNTIME, 'rooms.json');
// 短剧来源：独立 feed，不跟抖音直播混在一起（两套来源互不串台）
const DRAMA_FEED_FILE = path.join(RUNTIME, 'danmaku-drama.jsonl');
const SOURCE_FILE = path.join(RUNTIME, 'source-config.json');
const DRAMA_CFG_FILE = path.join(RUNTIME, 'drama-config.json');

const PORT = Number(opt('port', 9222));
// 短剧播放器 WebView2 的调试端口（启动器 tools/launch-drama-debug.ps1 固定用 9223）
const DRAMA_PORT = Number(opt('drama-port', 9223));
const PROFILE = path.join(ROOT, 'edge-profile-' + PORT);
const LIVE_URL = 'https://live.douyin.com';
const UI = flag('ui');
const UI_PORT = Number(opt('ui-port', 8787));
const KEEP_PAGE_DANMAKU = flag('keep-danmaku');
// 帧节拍维持器（方案 A）：往直播页注入每帧微动的小元素，逼合成器每帧提交新画面，
// 让小黄鸭（Lossless Scaling）拿到稳定的 60 输入帧。--no-frame-beat 可关掉
const FRAME_BEAT = !flag('no-frame-beat');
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

// 一键整理直播间：进房后自动关画面弹幕。默认开着，用户可关
function loadRoomTidyCfg() {
  const out = { auto: true };
  try {
    const saved = JSON.parse(fs.readFileSync(ROOM_TIDY_FILE, 'utf8'));
    if (typeof saved.auto === 'boolean') out.auto = saved.auto;
  } catch {}
  return out;
}

// 画面清理：往直播页注入 CSS 把挡补帧的网页元素藏掉（只藏不上屏，不删节点、不改 React 状态）。
// 选择器只用稳定锚点（带 id 的覆盖层 + 语义类名）；抖音的哈希类名（PPcGIai7 这种）不能写进来。
// 四档逐级叠加：第 3 档也不隐藏 .douyin-player-controls（退出全屏 / 设置入口 / 一键整理都靠它）
const PAGE_CLEAN_TIERS = {
  // 第 1 档：礼物相关 —— 特效层、横幅/连击条（含全屏 canvas）、送礼面板、底部送礼条、窗口模式底栏
  // 另含右侧边栏（聊天区/观众榜/输入框）：容器是 flex 子项，display:none 后左侧播放器自然撑满，
  // 窗口模式与 H 全屏都走同一个 #RightBackgroundLayout，不需要前缀区分
  gift: [
    '#GiftTrayLayout',
    '#GiftEffectLayout',
    '#GiftMenuLayout',
    '.douyin-player-controls .OperatingBarPluginContainer',
    '#BottomLayout',
    '#RightBackgroundLayout',
  ],
  // 第 2 档：娱乐信息 —— 顶栏（主播名 / 榜单 / 在线人数）、点赞飘心、水印
  info: ['.douyin-player-top-bar', '#LikeLayout', '#WaterMarkLayout'],
  // 第 3 档：互动挂件 —— 提示、互动卡片、连麦层
  widget: [
    '#ShortTouchLayout',
    '#EcmoCardLayout',
    '#TipsLayout',
    '#LinkMicLayout',
    '#LinkMicBackgroundLayout',
    '#LinkMicAnimationLayout',
  ],
};
const PAGE_CLEAN_PRESETS = [
  { preset: 0, key: 'off', name: '关', desc: '不隐藏任何网页元素', selectors: [] },
  { preset: 1, key: 'gift', name: '第1档·礼物', desc: '礼物特效 / 横幅 / 送礼面板 / 底部送礼条 / 右侧边栏', selectors: PAGE_CLEAN_TIERS.gift },
  { preset: 2, key: 'info', name: '第2档·+信息', desc: '第1档 + 顶栏 / 点赞飘心 / 水印', selectors: PAGE_CLEAN_TIERS.gift.concat(PAGE_CLEAN_TIERS.info) },
  { preset: 3, key: 'widget', name: '第3档·+挂件', desc: '第2档 + 互动挂件 / 提示 / 连麦层', selectors: PAGE_CLEAN_TIERS.gift.concat(PAGE_CLEAN_TIERS.info, PAGE_CLEAN_TIERS.widget) },
];
const PAGE_CLEAN_DEFAULT = { preset: 1, fullscreenOnly: false };
const PAGE_CLEAN_STYLE_ID = 'dyget-page-clean';

// 档位只认 0..3 的整数（也接受纯数字字符串）；null / 空 / 越界 / 小数一律返回 null 让调用方回退
function parsePageCleanPreset(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n >= PAGE_CLEAN_PRESETS.length) return null;
  return n;
}

function pageCleanPreset(preset) {
  const n = parsePageCleanPreset(preset);
  return PAGE_CLEAN_PRESETS[n === null ? PAGE_CLEAN_DEFAULT.preset : n];
}

function pageCleanCss(preset, fullscreenOnly) {
  const def = pageCleanPreset(preset);
  if (!def.selectors.length) return '';
  const prefix = fullscreenOnly ? 'body.xgplayer-fullscreen-parent ' : '';
  return def.selectors.map((s) => prefix + s).join(',\n') + ' {\n  display: none !important;\n}\n';
}

// 页面内幂等注入：样式在且内容一致返回 'present'；新建/更新返回 'injected' / 'updated'；
// 档位为 0 时移除旧 style 返回 'removed'；本来就没有返回 'none'
function cleanExpr(preset, fullscreenOnly) {
  const css = pageCleanCss(preset, fullscreenOnly);
  return `(() => {
  const css = ${JSON.stringify(css)};
  const id = ${JSON.stringify(PAGE_CLEAN_STYLE_ID)};
  const old = document.getElementById(id);
  if (!css) {
    if (old) { old.remove(); return 'removed'; }
    return 'none';
  }
  if (old && old.textContent === css) return 'present';
  const s = old || document.createElement('style');
  s.id = id;
  s.textContent = css;
  if (!old) (document.head || document.documentElement).appendChild(s);
  return old ? 'updated' : 'injected';
})()`;
}

// 读画面清理配置。旧格式（{"preset":"none","items":{...}}）或越界值一律回退默认第 1 档并重写文件
function loadPageCleanCfg() {
  const out = Object.assign({}, PAGE_CLEAN_DEFAULT);
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(PAGE_CLEAN_FILE, 'utf8')); } catch {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    let dirty = false;
    const p = parsePageCleanPreset(raw.preset);
    if (p === null) dirty = true; else out.preset = p;
    if (typeof raw.fullscreenOnly === 'boolean') out.fullscreenOnly = raw.fullscreenOnly; else dirty = true;
    if (dirty) {
      try {
        fs.mkdirSync(RUNTIME, { recursive: true });
        fs.writeFileSync(PAGE_CLEAN_FILE, JSON.stringify(out, null, 2), 'utf8');
      } catch {}
    }
  }
  return out;
}

// 用户自己加的关键词。内置规则不进这张表，控制中心也只显示这张表
// 弹幕来源：抖音直播（默认）/ 短剧播放器。一次只跑一个来源
const SOURCES = ['douyin', 'drama'];
const SOURCE_NAMES = { douyin: '抖音直播', drama: '短剧播放器' };
function loadSourceCfg() {
  const out = { source: 'douyin' };
  try {
    const saved = JSON.parse(fs.readFileSync(SOURCE_FILE, 'utf8'));
    if (SOURCES.includes(saved.source)) out.source = saved.source;
  } catch {}
  return out;
}

// 短剧提前量默认值：比 timeMs 早多少毫秒写 feed（弹幕窗轮询+入队有 ~200ms 延迟）。
// 实际生效值在 runtime.dramaCfg.earlyMs（可由 drama-config.json 覆盖）
const DRAMA_EARLY_MS = 250;

// 短剧来源自己的过滤配置：去重（DEDUP_MS）默认关 —— 短剧弹幕是点播历史数据，
// 重复率高且没有直播那种「重连补发」，直播那套 0.7 秒去重会误杀同句刷屏。
// 冷却默认 0（全放），关键词过滤两套来源共用 runtime.keywords
function loadDramaCfg() {
  const out = { cooldown: 0, scope: 'user', dedup: false, earlyMs: DRAMA_EARLY_MS };
  try {
    const saved = JSON.parse(fs.readFileSync(DRAMA_CFG_FILE, 'utf8'));
    out.cooldown = clampCooldown(saved.cooldown);
    if (COOLDOWN_SCOPES.includes(saved.scope)) out.scope = saved.scope;
    if (typeof saved.dedup === 'boolean') out.dedup = saved.dedup;
    if (Number.isFinite(saved.earlyMs)) out.earlyMs = Math.min(3000, Math.max(0, Math.round(saved.earlyMs)));
  } catch {}
  return out;
}

// 短剧播放器页面：自带弹幕是 DOM（div.dm-layer.dm-shadow），藏掉这层就是干净画面。
// 不做 JS 状态改动，也不影响播放器自己的「开启弹幕」开关，切集/刷新后幂等补注
const DRAMA_HIDE_CSS = '.dm-layer{display:none !important}';
const DRAMA_HIDE_STYLE_ID = 'dyget-drama-hide';
const dramaHideExpr = `(() => {
  if (${KEEP_PAGE_DANMAKU}) return 'keep';
  if (document.getElementById(${JSON.stringify(DRAMA_HIDE_STYLE_ID)})) return 'present';
  const s = document.createElement('style');
  s.id = ${JSON.stringify(DRAMA_HIDE_STYLE_ID)};
  s.textContent = ${JSON.stringify(DRAMA_HIDE_CSS)};
  (document.head || document.documentElement).appendChild(s);
  return 'injected';
})()`;

// 短剧弹幕接口：Wails 绑定 window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)
// 返回 Promise<{items:[{id,userId,text,timeMs,color,likeCount,liked,showDigg,showAddOne}], nextMs}>。
// 内部按 64 秒分桶：bucket = floor(fromMs/64000)*64000，nextMs = bucket+64000
const DRAMA_BUCKET_MS = 64000;
const DRAMA_POLL_MS = 200;
const DRAMA_SEEK_JUMP_MS = 1500; // currentTime 跟预期偏差超过它就算拖动

// 在页面里读：播放进度 + hash 里的剧集/视频 ID + 视频元素状态
const dramaReadExpr = () => `(() => {
  const out = { url: location.href, hash: location.hash || '', title: document.title || '', vis: document.visibilityState || '' };
  const m = out.hash.match(/#\\/play\\/([^\\/?#]+)\\/([^\\/?#]+)/);
  out.seriesId = m ? m[1] : '';
  out.videoId = m ? m[2] : '';
  const vs = [...document.querySelectorAll('video')];
  // 主播放器是 video[0]（第二个是预加载下一集），优先挑非暂停且 readyState 高的
  let v = vs.find(x => !x.paused) || vs[0] || null;
  if (!v && vs.length) v = vs[0];
  if (v) {
    out.video = {
      t: Number.isFinite(v.currentTime) ? v.currentTime : 0,
      dur: Number.isFinite(v.duration) ? v.duration : 0,
      paused: !!v.paused,
      rate: Number.isFinite(v.playbackRate) ? v.playbackRate : 1,
      ready: v.readyState,
      w: v.videoWidth || 0,
      h: v.videoHeight || 0,
      src: String(v.currentSrc || v.src || '').slice(0, 200),
    };
  } else {
    out.video = null;
  }
  return out;
})()`;

function dramaCallExpr(seriesId, videoId, fromMs, toMs) {
  return `(async () => {
  try {
    const App = window.go && window.go.app && window.go.app.App;
    const fn = App && App.Danmaku;
    if (typeof fn !== 'function') return { err: 'no-binding' };
    const r = await fn(${JSON.stringify(String(seriesId))}, ${JSON.stringify(String(videoId))}, ${Number(fromMs) || 0}, ${Number(toMs) || 0});
    return { items: (r && r.items) || [], nextMs: Number(r && r.nextMs) || 0 };
  } catch (e) {
    return { err: String((e && e.message) || e) };
  }
})()`;
}

function dramaSeriesExpr(seriesId) {
  return `(async () => {
  try {
    const App = window.go && window.go.app && window.go.app.App;
    if (!App || typeof App.SeriesDetail !== 'function') return '';
    const r = await App.SeriesDetail(${JSON.stringify(String(seriesId))});
    return (r && (r.title || r.name || '')) || '';
  } catch (e) { return ''; }
})()`;
}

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
  RUNTIME, STATE_FILE, FEED_FILE, CFG_FILE, FILTER_FILE, DANMAKU_CFG_FILE, OVERLAY_STATS_FILE, ROOM_TIDY_FILE, PAGE_CLEAN_FILE, ROOMS_FILE,
  DRAMA_FEED_FILE, SOURCE_FILE, DRAMA_CFG_FILE,
  PORT, DRAMA_PORT, PROFILE, LIVE_URL, UI, UI_PORT, KEEP_PAGE_DANMAKU, FRAME_BEAT, UI_HTML, ASSETS, OVERLAY_SCRIPT,
  BROWSERS, PS_EXE, readExpr, hideExpr,
  DEDUP_MS, WS_IDLE_MS, MAX_KEYWORDS, MAX_ITEMS, maxItemsFor,
  OPACITY_MIN, OPACITY_MAX, clampOpacity,
  SPEED_MIN, SPEED_MAX, clampSpeed,
  COOLDOWN_MAX, COOLDOWN_SCOPES, clampCooldown, loadDanmakuCfg,
  PAGE_CLEAN_PRESETS, PAGE_CLEAN_DEFAULT, PAGE_CLEAN_STYLE_ID, parsePageCleanPreset, pageCleanPreset, pageCleanCss, cleanExpr, loadPageCleanCfg,
  SOURCES, SOURCE_NAMES, loadSourceCfg, loadDramaCfg,
  DRAMA_HIDE_CSS, DRAMA_HIDE_STYLE_ID, dramaHideExpr,
  DRAMA_BUCKET_MS, DRAMA_POLL_MS, DRAMA_SEEK_JUMP_MS, dramaReadExpr, dramaCallExpr, dramaSeriesExpr,
  loadOverlayCfg, loadKeywords, loadRoomTidyCfg,
};
