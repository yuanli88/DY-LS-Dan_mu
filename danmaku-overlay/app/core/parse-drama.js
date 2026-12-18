'use strict';

// 短剧弹幕解析（纯函数，不碰网络/文件/状态）。
//
// 原始数据来自短剧播放器页面里的 Wails 绑定：
//   window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)
//   → { items: [{ id, userId, text, timeMs, color, likeCount, liked, showDigg, showAddOne }], nextMs }
// 接口按 64 秒分桶：bucket = floor(fromMs / 64000) * 64000，nextMs = bucket + 64000。
// 这里只负责把响应整理成「按 timeMs 升序、字段齐全、文本干净」的记录列表，
// 分页/调度/过滤/写 feed 都在 collector-drama.js 里。

const BUCKET_MS = 64000;     // 服务端分桶大小（与 config.DRAMA_BUCKET_MS 一致）

const str = (v) => (typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)));
const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : d;
};

// 单条归一化：timeMs 必须是非负有限数，否则这条在时间轴上无位置，直接丢
function normItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const timeMs = Number(raw.timeMs);
  if (!Number.isFinite(timeMs) || timeMs < 0) return null;
  const text = str(raw.text).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return {
    id: str(raw.id),
    timeMs: Math.round(timeMs),
    user: str(raw.userId),
    text,
    color: str(raw.color),
    likeCount: int(raw.likeCount, 0),
    liked: raw.liked === true,
    showDigg: raw.showDigg !== false,
    showAddOne: raw.showAddOne === true,
  };
}

// 解析一次 Danmaku() 响应。返回 { items, nextMs, skipped, error }
function parseDanmakuResponse(resp) {
  if (!resp || typeof resp !== 'object') return { items: [], nextMs: 0, skipped: 0, error: '响应为空' };
  if (resp.err) return { items: [], nextMs: 0, skipped: 0, error: str(resp.err).slice(0, 120) };
  const raw = Array.isArray(resp.items) ? resp.items : [];
  const items = [];
  let skipped = 0;
  for (const r of raw) {
    const it = normItem(r);
    if (it) items.push(it); else skipped += 1;
  }
  // 桶内原本就按 timeMs 升序，这里再稳一次，防止服务端顺序变化
  items.sort((a, b) => a.timeMs - b.timeMs);
  const nextMs = Number(resp.nextMs);
  return {
    items,
    nextMs: Number.isFinite(nextMs) && nextMs > 0 ? Math.round(nextMs) : 0,
    skipped,
    error: '',
  };
}

// 旧样本/离线文件（docs/samples/danmaku-sample.json 那种 {buckets:[{items}]}）解析成扁平记录
function parseSample(sample) {
  const buckets = sample && Array.isArray(sample.buckets) ? sample.buckets : [];
  const items = [];
  let skipped = 0;
  for (const b of buckets) {
    const raw = b && Array.isArray(b.items) ? b.items : [];
    for (const r of raw) {
      const it = normItem(r);
      if (it) items.push(it); else skipped += 1;
    }
  }
  items.sort((a, b) => a.timeMs - b.timeMs);
  return { items, skipped };
}

// 漏斗统计用：把一条归一化记录变回 feed 需要的字段形状（不含 id/ts）
function toFeedFields(it, ts, seq) {
  return { id: seq, ts, u: it.user, t: it.text, k: 'chat' };
}

module.exports = { BUCKET_MS, normItem, parseDanmakuResponse, parseSample, toFeedFields };
