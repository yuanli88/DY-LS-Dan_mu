'use strict';

// 全局共享状态 + 日志 ring + 落盘。
// 只有一个实例：所有模块 require 的都是同一份对象，语义等同原来的模块级变量。

const fs = require('fs');
const cfg = require('./config');

const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 控制台要显示日志，把输出的最后几百行留一份。在模块加载时就劫持，
// 保证任何模块后续的 console.log 都进 ring。
const ring = [];
const rawLog = console.log.bind(console);
console.log = (...a) => {
  const s = a.join(' ');
  ring.push(s);
  if (ring.length > 300) ring.shift();
  rawLog(...a);
};

const stats = { total: 0, seq: 0, rate: 0, blocked: 0, startedAt: now() };
// 漏斗：弹幕流一共解出多少条聊天、多少被重复/关键词吃掉、最后留下多少。
// 少了"系统规则"这一层 —— 送礼/进场/点赞按 protobuf 的 method 直接不进这条管道
const funnel = { page: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0 };
const state = {
  ok: false,
  phase: 'starting',
  port: cfg.PORT,
  pageUrl: '',
  room: '',
  anchor: '',
  width: 0,
  height: 0,
  quality: '',
  visibility: '',
  danmakuTotal: 0,
  rate: 0,
  blocked: 0,
  funnel: { page: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0 },
  source: 'ws', // 弹幕只有一个来源：WebSocket 弹幕流
  hidden: !cfg.KEEP_PAGE_DANMAKU,
  updated: 0,
  note: '',
  // 短剧来源的状态（来源为 drama 时有效）
  drama: null,
};

// 控制中心：没点「获取弹幕」之前不读，只保持接入
const runtime = {
  stats,
  funnel,
  state,
  rateWindow: [],
  keywords: cfg.loadKeywords(),
  overlayCfg: cfg.loadOverlayCfg(),
  danmakuCfg: cfg.loadDanmakuCfg(),   // 上屏冷却：cooldown 秒 + scope（user / all）
  roomTidyCfg: cfg.loadRoomTidyCfg(), // 一键整理直播间：auto = 进房自动整理
  pageCleanCfg: cfg.loadPageCleanCfg(), // 画面清理：preset 0~3 + fullscreenOnly
  sourceCfg: cfg.loadSourceCfg(),       // 弹幕来源：douyin / drama
  dramaCfg: cfg.loadDramaCfg(),         // 短剧来源过滤配置：dedup / cooldown / scope / earlyMs
  drama: null,                          // 短剧采集器运行时状态（collector-drama 维护）
  dramaTotals: { total: 0, rate: 0, blocked: 0, funnel: { page: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0 } }, // 短剧聚合数，writeState 用
  pageClean: { applied: false, state: '', at: 0, note: '' }, // 最近一次注入结果（injected/updated/present/removed/none）
  frameBeat: { applied: false, state: '', at: 0, note: '' }, // 帧节拍维持器最近一次注入结果（started/present/restarted）
  roomTidy: { running: false, at: 0, ok: false, reason: '', steps: [] },
  lastTidyUrl: '',    // 最近一次触发过自动整理的页面 URL，避免同一页面反复跑
  recent: new Map(),    // 防补发窗口（user + 原文）
  cool: new Map(),      // 上屏冷却窗口，key 随 scope 变：原文 / user + 原文
  active: !cfg.UI,
  overlay: null,        // 弹幕窗进程句柄
  conn: null,           // CDP 连接
  connPage: '',
  lastUrl: '',
  lastFrameTs: 0,     // 最近一次收到任何 WebSocket 二进制帧的时间（判断流在不在）
  lastFilterSave: 0,
};

function writeState() {
  state.updated = now();
  // 两套来源各算各的：抖音直播用 stats/funnel，短剧用 runtime.dramaTotals（collector-drama 维护）
  const dt = runtime.sourceCfg.source === 'drama' ? runtime.dramaTotals : null;
  if (dt) {
    state.danmakuTotal = dt.total;
    state.rate = dt.rate;
    state.blocked = dt.blocked;
    state.funnel = dt.funnel;
  } else {
    state.danmakuTotal = stats.total;
    state.rate = stats.rate;
    state.blocked = stats.blocked;
    state.funnel = funnel;
  }
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch {}
}

function appendFeed(line) {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.appendFileSync(cfg.FEED_FILE, JSON.stringify(line) + '\n', 'utf8');
  } catch {}
}

// 短剧来源写入独立 feed（默认 danmaku-drama.jsonl），与抖音直播的 danmaku.jsonl 互相隔离
function appendDramaFeed(line) {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.appendFileSync(cfg.DRAMA_FEED_FILE, JSON.stringify(line) + '\n', 'utf8');
  } catch {}
}

function saveSourceCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.SOURCE_FILE, JSON.stringify(runtime.sourceCfg, null, 2), 'utf8');
  } catch {}
}

function saveDramaCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.DRAMA_CFG_FILE, JSON.stringify(runtime.dramaCfg, null, 2), 'utf8');
  } catch {}
}

function saveCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.CFG_FILE, JSON.stringify(runtime.overlayCfg, null, 2), 'utf8');
  } catch {}
}

function saveFilter() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.FILTER_FILE, JSON.stringify(runtime.keywords, null, 2), 'utf8');
  } catch {}
}

function saveDanmakuCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.DANMAKU_CFG_FILE, JSON.stringify(runtime.danmakuCfg, null, 2), 'utf8');
  } catch {}
}

function saveRoomTidyCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.ROOM_TIDY_FILE, JSON.stringify(runtime.roomTidyCfg, null, 2), 'utf8');
  } catch {}
}

function savePageCleanCfg() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.PAGE_CLEAN_FILE, JSON.stringify(runtime.pageCleanCfg, null, 2), 'utf8');
  } catch {}
}

module.exports = {
  now, sleep, ring,
  stats, funnel, state, runtime,
  writeState, appendFeed, appendDramaFeed, saveCfg, saveFilter, saveDanmakuCfg, saveRoomTidyCfg, savePageCleanCfg,
  saveSourceCfg, saveDramaCfg,
};
