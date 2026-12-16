'use strict';

// 常用直播间：收藏列表 + 启动默认房间，落盘 runtime/rooms.json。
// 只是「收藏了哪些间 + 启动时先开哪个」，不碰浏览器，也不读弹幕。
//
// 文件格式：{ "defaultRoom": "504448096643", "rooms": [{ room, anchor, url, addedAt }] }
// 兼容老的纯数组或字符串数组；坏条目直接跳过。defaultRoom 必须仍在 rooms 里才生效。

const fs = require('fs');
const cfg = require('./config');
const { now, state } = require('./state');

const MAX_ROOMS = 30;
const LIVE_ORIGIN = 'https://live.douyin.com/';

function cleanText(s, max) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// 把「房间号」或「直播间链接」归一成 { room, url }。
// 只认 6 位以上数字房间号（跟 cdp.isRoomUrl / readExpr 的判定一致），
// 抖音自己域名的链接可以带 /follow/live/<号> 这类路径；其他域名一律不认。
function parseInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{6,}$/.test(s)) return { room: s, url: LIVE_ORIGIN + s };

  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  if (!/(^|\.)douyin\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/(\d{6,})/);
  if (!m) return null;
  return { room: m[1], url: LIVE_ORIGIN + m[1] };
}

function load() {
  const empty = { defaultRoom: '', rooms: [] };
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(cfg.ROOMS_FILE, 'utf8')); } catch { return empty; }
  const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.rooms) ? raw.rooms : null);
  if (!arr) return empty;

  const out = { defaultRoom: '', rooms: [] };
  for (const x of arr) {
    if (!x) continue;
    const p = typeof x === 'string' ? parseInput(x) : parseInput(x.room || x.url || '');
    if (!p) continue;
    if (out.rooms.some((r) => r.room === p.room)) continue;
    if (out.rooms.length >= MAX_ROOMS) break;
    out.rooms.push({
      room: p.room,
      anchor: typeof x === 'object' ? cleanText(x.anchor, 30) : '',
      url: p.url,
      addedAt: typeof x === 'object' && Number.isFinite(x.addedAt) ? x.addedAt : 0,
    });
  }
  if (raw && !Array.isArray(raw)) {
    const def = parseInput(raw.defaultRoom || '');
    if (def && out.rooms.some((r) => r.room === def.room)) out.defaultRoom = def.room;
  }
  return out;
}

let store = load();

function save() {
  try {
    fs.mkdirSync(cfg.RUNTIME, { recursive: true });
    fs.writeFileSync(cfg.ROOMS_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch {}
}

function find(room) {
  const id = String(room || '');
  return store.rooms.find((r) => r.room === id) || null;
}

function defaultEntry() {
  return store.defaultRoom ? find(store.defaultRoom) : null;
}

// 列表快照：当前正在看的主播名如果对得上收藏但还没记下来，展示时先补上
function snapshot() {
  const rooms = store.rooms.map((r) => ({
    room: r.room,
    url: r.url,
    anchor: r.anchor || (state.room === r.room ? cleanText(state.anchor, 30) : ''),
    addedAt: r.addedAt,
  }));
  return { rooms, defaultRoom: store.defaultRoom, max: MAX_ROOMS };
}

// 添加收藏：input 可以是房间号或直播间链接；已经收藏过就补全主播名并返回 existed。
function add(input, anchor) {
  const p = parseInput(input);
  if (!p) return { ok: false, note: '只认 6 位以上房间号，或 live.douyin.com 直播间链接' };
  const a = cleanText(anchor, 30) || (state.room === p.room ? cleanText(state.anchor, 30) : '');

  const want = find(p.room);
  if (want) {
    let changed = false;
    if (a && want.anchor !== a) { want.anchor = a; changed = true; }
    if (changed) save();
    return { ok: true, existed: true, room: p.room, note: `「${want.anchor || want.room}」已经在常用里了` };
  }
  if (store.rooms.length >= MAX_ROOMS) {
    return { ok: false, note: `最多收藏 ${MAX_ROOMS} 个直播间` };
  }
  store.rooms.push({ room: p.room, anchor: a, url: p.url, addedAt: now() });
  save();
  return { ok: true, room: p.room, note: `已收藏${a ? '「' + a + '」' : '直播间 ' + p.room}` };
}

function remove(room) {
  const id = String(room || '');
  const i = store.rooms.findIndex((r) => r.room === id);
  if (i < 0) return { ok: false, note: '常用里没有这个直播间' };
  const [gone] = store.rooms.splice(i, 1);
  if (store.defaultRoom === gone.room) store.defaultRoom = '';
  save();
  return { ok: true, note: `已从常用里删掉${gone.anchor ? '「' + gone.anchor + '」' : '直播间 ' + gone.room}` };
}

// 设/取消启动间：传同一个房间号 = 取消（换成启动时开抖音首页），传别的 = 切过去
function setDefault(room) {
  const id = String(room || '');
  if (!id) return { ok: false, note: '没指定直播间' };
  if (store.defaultRoom === id) {
    store.defaultRoom = '';
    save();
    return { ok: true, note: '已取消启动间（启动时打开抖音首页）' };
  }
  const hit = find(id);
  if (!hit) return { ok: false, note: '常用里没有这个直播间' };
  store.defaultRoom = id;
  save();
  return { ok: true, note: `启动时将直接打开「${hit.anchor || hit.room}」直播间` };
}

// 采集端发现进了某个直播间时顺手把主播名记到收藏里，免得手动添加的链接只有房间号
function learnAnchor(room, anchor) {
  const hit = find(room);
  const a = cleanText(anchor, 30);
  if (!hit || !a || hit.anchor === a) return false;
  hit.anchor = a;
  save();
  return true;
}

module.exports = {
  MAX_ROOMS, parseInput, snapshot, find, defaultEntry, add, remove, setDefault, learnAnchor,
};
