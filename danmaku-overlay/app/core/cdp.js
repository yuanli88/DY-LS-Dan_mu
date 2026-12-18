'use strict';

// Edge/Chrome 调试通道封装：连接管理、浏览器启动、页面选取、表达式求值。
// 不碰弹幕解析，只负责「把命令发到页面、把事件拿回来」。

const fs = require('fs');
const { spawn } = require('child_process');
const cfg = require('./config');
const { now, sleep } = require('./state');

class Conn {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.alive = false;
    this.handlers = []; // CDP 事件的回调（Network.* 这类没有 id 的消息）
  }
  onEvent(fn) { this.handlers.push(fn); }
  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const t = setTimeout(() => reject(new Error('WS 连接超时')), 6000);
      ws.addEventListener('open', () => { clearTimeout(t); this.alive = true; resolve(); });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('WS 连接失败')); });
      ws.addEventListener('message', (ev) => this.handle(ev.data));
      ws.addEventListener('close', () => { this.alive = false; });
    });
  }
  handle(data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m.id && this.pending.has(m.id)) {
      const { res, rej } = this.pending.get(m.id);
      this.pending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
      return;
    }
    if (m.method) for (const fn of this.handlers) { try { fn(m); } catch {} }
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      if (!this.alive) return rej(new Error('连接已断开'));
      this.pending.set(id, { res, rej });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { this.pending.delete(id); return rej(e); }
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); }
      }, 8000);
    });
  }
  close() { try { this.ws.close(); } catch {} this.alive = false; }
}

async function api(p) {
  const r = await fetch(`http://127.0.0.1:${cfg.PORT}${p}`);
  return r.json();
}

async function hasDebug() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 700);
    const r = await fetch(`http://127.0.0.1:${cfg.PORT}/json/version`, { signal: ctl.signal });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

function launchBrowser(url) {
  const exe = cfg.BROWSERS.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('没找到 Edge 或 Chrome');
  fs.mkdirSync(cfg.PROFILE, { recursive: true });
  const argv = [
    `--remote-debugging-port=${cfg.PORT}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${cfg.PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=msEdgeFirstRunFeature,msEdgeFirstRunExperience,msImplicitSignin',
    url || cfg.LIVE_URL,
  ];
  spawn(exe, argv, { detached: true, stdio: 'ignore' }).unref();
}

// 在抓弹幕浏览器里打开指定地址（常用直播间快速链接走这里，不能普通 <a> 跳转——
// 面板自己跑在 ui-profile 的 Edge app 里，跟抓弹幕用的调试浏览器不是同一个实例）：
//   - 浏览器没开：直接以目标地址启动，不先开首页再跳，也不闪一下推荐间
//   - 浏览器已开：复用采集端当前连着的那页（优先 preferPageId），没有就挑当前可见的
//     抖音页，原地 Page.navigate；不开新窗口/新标签，采集连接跟着同一个 target 走
async function openUrl(url, preferPageId) {
  if (!(await hasDebug())) {
    launchBrowser(url);
    const up = await waitDebug(20000);
    return { ok: up, launched: true, note: up ? '' : '浏览器调试端口没起来，看日志' };
  }

  let page = null;
  if (preferPageId) {
    try {
      const list = await api('/json/list');
      if (Array.isArray(list)) {
        page = list.find((t) => t.type === 'page' && t.id === preferPageId && t.webSocketDebuggerUrl) || null;
      }
    } catch {}
  }
  if (!page) {
    try { page = await pickPage(); } catch {}
  }
  if (!page) return { ok: false, launched: false, note: '浏览器开着，但没找到可复用的标签页' };

  try {
    const c = new Conn(page.webSocketDebuggerUrl);
    await c.open();
    try {
      try { await c.send('Page.bringToFront'); } catch {}
      await c.send('Page.navigate', { url });
    } finally {
      c.close();
    }
    return { ok: true, launched: false, note: '' };
  } catch (e) {
    return { ok: false, launched: false, note: '切换直播间失败：' + String((e && e.message) || e).slice(0, 60) };
  }
}

async function waitDebug(ms) {
  const end = now() + ms;
  while (now() < end) {
    if (await hasDebug()) return true;
    await sleep(300);
  }
  return false;
}

// 优雅关掉本项目启动的浏览器：走 Browser.close，让它自己退出，避免强杀留下「恢复页面」提示。
// Browser.close 通常不回消息、直接断连，所以把 socket 关闭也算成功。
// 连不上或超时就返回 false，交给调用方用按命令行匹配的强杀兜底。
async function closeBrowser() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1200);
    const r = await fetch(`http://127.0.0.1:${cfg.PORT}/json/version`, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return false;
    const info = await r.json();
    if (!info.webSocketDebuggerUrl) return false;

    const ws = new WebSocket(info.webSocketDebuggerUrl);
    return await new Promise((resolve) => {
      let done = false;
      let timer;
      const finish = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.close(); } catch {}
        resolve(v);
      };
      timer = setTimeout(() => finish(false), 2500);
      ws.addEventListener('open', () => {
        try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); }
        catch { finish(false); }
      });
      ws.addEventListener('message', () => finish(true));
      ws.addEventListener('close', () => finish(true));
      ws.addEventListener('error', () => finish(false));
    });
  } catch {
    return false;
  }
}

async function ev(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: false });
  if (r && r.exceptionDetails) {
    const txt = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text;
    throw new Error(String(txt).split('\n')[0]);
  }
  return r && r.result ? r.result.value : undefined;
}

// 等 Promise 的求值：短剧弹幕接口是 Wails 绑定的 async 方法，必须 awaitPromise 才拿得到值
async function evAsync(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) {
    const txt = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text;
    throw new Error(String(txt).split('\n')[0]);
  }
  return r && r.result ? r.result.value : undefined;
}

// 任意端口上的调试端点：短剧播放器用的是独立的 DRAMA_PORT（9223），不能走 cfg.PORT 那套 api()
async function apiOn(port, p, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || 1500);
  try {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: ctl.signal });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function hasDebugOn(port) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 700);
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctl.signal });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

// 是不是直播间页面：URL 里带房间号。
// 首页 live.douyin.com（无房间号）会自动播一个推荐间，但它本身不是用户要看的那个，
// 只把带房间号的页面算作候选，避免锁死在首页推荐位。
function isRoomUrl(u) {
  return /live\.douyin\.com\/\d/.test(u) || /douyin\.com\/(follow\/)?live\/\d/.test(u);
}

async function pickPage() {
  const list = await api('/json/list');
  if (!Array.isArray(list)) return null;
  const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) return null;

  // 候选优先级：带房间号的直播间 > 任意抖音页面 > 第一个页面
  const rooms = pages.filter((t) => isRoomUrl(t.url));
  const pool = rooms.length ? rooms : pages.filter((t) => /douyin\.com/.test(t.url));
  const candidates = pool.length ? pool : pages;
  if (candidates.length === 1) return candidates[0];

  // 多个直播间页面时，选「用户当前正在看的那个」：
  // visibilityState=visible 的最强；再看 title 是不是「XXX的抖音直播间」。
  // 只对候选建临时连接读一次，不启用 Network 域，不干扰主连接的弹幕流。
  let best = null;
  let bestScore = -1;
  for (const p of candidates) {
    let vis = 'hidden';
    let title = '';
    try {
      const c = new Conn(p.webSocketDebuggerUrl);
      await c.open();
      try { vis = (await ev(c, 'document.visibilityState')) || 'hidden'; } catch {}
      try { title = (await ev(c, 'document.title')) || ''; } catch {}
      c.close();
    } catch {}
    let score = 0;
    if (vis === 'visible') score += 10;
    if (/的抖音直播间|抖音直播/.test(title)) score += 3;
    if (isRoomUrl(p.url)) score += 2;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best || candidates[0];
}

module.exports = { Conn, api, hasDebug, launchBrowser, waitDebug, closeBrowser, openUrl, ev, evAsync, apiOn, hasDebugOn, pickPage, isRoomUrl };
