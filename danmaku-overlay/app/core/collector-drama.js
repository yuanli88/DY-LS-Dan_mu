'use strict';

// 短剧来源采集器：把「短剧播放器」的弹幕接到现有弹幕窗。
//
// 跟抖音直播的 collector.js 是两条独立的路，互不 require：
//   抖音：CDP 9222 旁听 WebSocket 二进制帧 → protobuf 解码 → runtime/danmaku.jsonl
//   短剧：CDP 9223 调页面里的 Wails 绑定 → JSON 明文 → 按视频时间轴调度 → runtime/danmaku-drama.jsonl
//
// 数据接口（实测）：window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)
//   返回 { items: [{ id, userId, text, timeMs, color, likeCount, liked, showDigg, showAddOne }], nextMs }
//   接口按 64 秒分桶：bucket = floor(fromMs / 64000) * 64000，nextMs = bucket + 64000
//
// 点播跟直播的本质差异：弹幕不是"实时来一条"，而是整集带 timeMs 的静态列表。
// 所以这里不是收到就写，而是：
//   换集 → 预取整集 → 按 video.currentTime 推进游标 → 把到点的条目写进 feed
//   暂停 → 不推进；拖动 → 游标重定位；切集 → 清空重来

const fs = require('fs');
const cfg = require('./config');
const cdp = require('./cdp');
const filter = require('./filter');
const clean = require('./text-clean');
const parse = require('./parse-drama');
const { now, sleep, stats, state, runtime, appendDramaFeed, writeState } = require('./state');

// 短剧采集自己的计数器（不混进直播的 stats/funnel，两个来源各算各的）
const dramaStats = {
  total: 0,          // 已写入 feed 的条数（本来源本次运行累计）
  seq: 0,
  blocked: 0,        // 关键词屏蔽数
  rateWindow: [],    // 最近 10 秒写入时间戳
  funnel: { loaded: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0, skipped: 0 },
  latencySum: 0,
  latencyN: 0,
  latencyAvg: 0,
};

// 运行时游标/缓存
let conn = null;
let connPage = '';
let session = null;   // { seriesId, videoId, seriesTitle, durationMs, items, cursor, loaded, prefetching, ... }
let hiddenState = false;   // 页面自带弹幕（.dm-layer）是否已被隐藏（隐藏成功置 true）
let connectedState = false; // CDP 连接是否已建立

function funnelReset() {
  dramaStats.funnel = { loaded: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0, skipped: 0 };
}

function resetStats() {
  dramaStats.total = 0;
  dramaStats.blocked = 0;
  dramaStats.rateWindow = [];
  dramaStats.latencySum = 0;
  dramaStats.latencyN = 0;
  dramaStats.latencyAvg = 0;
  funnelReset();
  runtime.dramaTotals = { total: 0, rate: 0, blocked: 0, funnel: { page: 0, emoji: 0, dup: 0, cool: 0, kw: 0, kept: 0 } };
}

// 空闲时重置会话（切来源/停抓/断连时调用）
function clearSession() {
  session = null;
}

function clearHidden() {
  hiddenState = false;
}

// 同一个人同一句话在 dedup 窗口内只算一条：开 dedup 时才用（短剧默认关）
const recent = new Map();
function pruneWindow(map, keepMs) {
  if (map.size <= 500) return;
  const cutoff = now() - keepMs;
  for (const [k, v] of map) if (v < cutoff) map.delete(k);
}

// 推送一条归一化弹幕 → 过滤 → 写独立 feed。
// it: parse-drama.normItem 的输出；ts: 写入时刻（也是弹幕窗看到它的时刻）
function pushDramaItem(it, ts) {
  // 入库前清洗：跟抖音直播共用同一套规则（删表情占位符 + 渲染字体缺字形的字符），
  // 清洗后为空 = 整条都是表情/缺字，直接丢弃
  const t = clean.cleanText(it.text);
  if (!t) { dramaStats.funnel.emoji += 1; return false; }

  const dcfg = runtime.dramaCfg;
  if (dcfg.dedup) {
    const key = (it.user || '') + '\u0001' + t;
    const last = recent.get(key) || 0;
    if (now() - last < cfg.DEDUP_MS) { dramaStats.funnel.dup += 1; return false; }
    recent.set(key, now());
    pruneWindow(recent, 60000);
  }

  const kw = filter.matchKeyword(t);
  if (kw) {
    dramaStats.funnel.kw += 1;
    dramaStats.blocked += 1;
    filter.hitKeyword(kw, t);
    return false;
  }

  const coolSec = dcfg.cooldown;
  if (coolSec > 0) {
    const coolKey = (dcfg.scope === 'all' ? '' : (it.user || '') + '\u0001') + t;
    const last = (session && session.cool && session.cool.get(coolKey)) || 0;
    if (now() - last < coolSec * 1000) { dramaStats.funnel.cool += 1; return false; }
    if (session) { if (!session.cool) session.cool = new Map(); session.cool.set(coolKey, now()); }
  }

  dramaStats.seq += 1;
  dramaStats.total += 1;
  dramaStats.funnel.kept += 1;
  dramaStats.rateWindow.push(now());
  appendDramaFeed({ id: dramaStats.seq, ts, u: it.user || '', t, k: 'chat', src: 'drama', mt: it.timeMs });
  return true;
}

// 找短剧播放器的页面：wails.localhost 且在播放页（#/play/...）
async function pickDramaPage() {
  let list;
  try { list = await cdp.apiOn(cfg.DRAMA_PORT, '/json/list'); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  const wails = pages.filter((t) => /wails\.localhost/.test(t.url));
  const pool = wails.length ? wails : pages;
  return pool.find((t) => /#\/play\//.test(t.url)) || pool[0] || null;
}

async function ensureConn() {
  const page = await pickDramaPage();
  if (!page) {
    if (conn) { try { conn.close(); } catch {} }
    conn = null; connPage = '';
    connectedState = false;
    return null;
  }
  if (conn && conn.alive && connPage === page.id) return conn;
  if (conn) { try { conn.close(); } catch {} }
  const c = new cdp.Conn(page.webSocketDebuggerUrl);
  await c.open();
  conn = c;
  connPage = page.id;
  connectedState = true;
  return conn;
}

// 预取整集弹幕：从 0 开始按 nextMs 翻桶，直到超过视频时长或服务端不再前进。
// 结果写进 session.items（按 timeMs 升序），cursor=0
async function prefetchEpisode(c, s) {
  const maxMs = s.durationMs > 0 ? s.durationMs + cfg.DRAMA_BUCKET_MS : 20 * cfg.DRAMA_BUCKET_MS;
  const seen = new Set();
  const items = [];
  let from = 0;
  let pages = 0;
  let skipped = 0;
  let lastNext = -1;
  for (let i = 0; i < 40; i++) {
    const resp = await cdp.evAsync(c, cfg.dramaCallExpr(s.seriesId, s.videoId, from, from + cfg.DRAMA_BUCKET_MS));
    const p = parse.parseDanmakuResponse(resp);
    if (p.error) throw new Error('弹幕接口返回错误：' + p.error);
    pages += 1;
    skipped += p.skipped;
    for (const it of p.items) {
      // 以 id 去重（同一条跨桶边界可能重复出现）
      const key = it.id || (it.timeMs + '|' + it.user + '|' + it.text);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(it);
    }
    const next = p.nextMs > 0 ? p.nextMs : from + cfg.DRAMA_BUCKET_MS;
    if (next <= from || next === lastNext) break;  // 服务端不再前进，防死循环
    lastNext = next;
    from = next;
    if (from >= maxMs) break;
    // 桶里有步进但没到时长：继续翻；空桶也继续，直到超过时长
  }
  items.sort((a, b) => a.timeMs - b.timeMs);
  s.items = items;
  s.cursor = 0;
  s.prefetchPages = pages;
  s.loadedAt = now();
  dramaStats.funnel.loaded += items.length;
  if (skipped) dramaStats.funnel.skipped += skipped;
  return items.length;
}

// 二分：找第一个 timeMs >= t 的下标
function lowerBound(items, t) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].timeMs < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// 预取失败后的重试间隔：接口偶发失败（页面还在切集 / Wails 绑定短暂不可用）时不把整集永久判死，
// 隔一会儿自动重试，成功后清掉失败标记
const PREFETCH_RETRY_MS = 2000;

// 预取一整集弹幕并让游标对齐到当前播放位置。失败只记 prefetchFailedAt 由 loop 退避重试，不抛
async function runPrefetch(c, s, durMs) {
  s.prefetching = true;
  try {
    const n = await prefetchEpisode(c, s);
    console.log(`短剧预取完成：${n} 条弹幕（${s.prefetchPages} 个桶，视频 ${(durMs / 1000).toFixed(1)}s）`);
    s.prefetchFailedAt = 0;
    s.prefetchError = '';
    // 预取期间视频可能已经播了一会儿：把游标对到当前时间
    let rr;
    try { rr = await cdp.ev(c, cfg.dramaReadExpr()); } catch { rr = null; }
    if (rr && rr.video) {
      const nowMs = Math.max(0, Number(rr.video.t) || 0) * 1000;
      s.cursor = lowerBound(s.items, Math.max(0, nowMs - 1500));
      s.t = nowMs / 1000;
      s.paused = !!rr.video.paused;
      s.rate = Number(rr.video.rate) || 1;
      s.prefetching = false;
      return { ok: true, hasVideo: true, videoMs: nowMs };
    }
    s.prefetching = false;
    return { ok: true, hasVideo: false, videoMs: 0 };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 120);
    s.prefetchFailedAt = now();
    s.prefetchError = msg;
    s.prefetching = false;
    console.log('短剧预取失败：' + msg + '（稍后自动重试）');
    state.note = '预取失败：' + msg.slice(0, 80);
    return { ok: false, hasVideo: false, videoMs: 0 };
  }
}

function pushState(s) {
  // 写进 state.drama 供控制中心显示（扁平、可 JSON 序列化）
  const d = state.drama || {};
  d.port = cfg.DRAMA_PORT;
  d.seriesId = s ? s.seriesId : '';
  d.videoId = s ? s.videoId : '';
  d.seriesTitle = s ? s.seriesTitle : '';
  d.durationMs = s ? s.durationMs : 0;
  d.t = s ? Math.round(s.t * 1000) : 0;
  d.paused = s ? !!s.paused : false;
  d.rate = s ? s.rate : 1;
  d.cursor = s ? s.cursor : 0;
  d.items = s ? s.items.length : 0;
  d.prefetchPages = s ? (s.prefetchPages || 0) : 0;
  d.prefetching = !!(s && s.prefetching);
  d.funnel = Object.assign({}, dramaStats.funnel, { total: dramaStats.total, blocked: dramaStats.blocked });
  d.rate10 = dramaStats.rateWindow.filter((x) => now() - x < 10000).length;
  d.latencyMs = Math.round(dramaStats.latencyAvg || 0);
  d.hidden = hiddenState;
  d.connected = connectedState;
  state.drama = d;
}

// 主循环：server.js 启动时跟 collector.loop() 并列跑起来。
// 只在来源=drama 时工作；来源是抖音时只保持空闲、不碰 9223。
async function loop() {
  let lastStateWrite = 0;
  let lastHide = 0;
  let lastAttachTry = 0;
  let tRefWall = 0;       // 上一次读到的播放时间的墙钟
  let tRefVideo = 0;      // 上一次读到的播放时间（毫秒）
  let lastSeriesTitle = '';
  let noPortSince = 0;
  let wasActive = false;  // 上一轮 runtime.active，用于「点开始」时对齐游标

  for (;;) {
    try {
      const isDrama = runtime.sourceCfg.source === 'drama';
      if (!isDrama) {
        if (conn) { try { conn.close(); } catch {} conn = null; connPage = ''; }
        connectedState = false;
        clearHidden();
        clearSession();
        if (state.drama) { state.drama = null; }
        // 抖音模式下这里什么都不做，让 collector.loop() 管
        await sleep(300);
        if (now() - lastStateWrite > 800) { lastStateWrite = now(); writeState(); }
        continue;
      }

      runtime.drama = runtime.drama || {};
      state.source = 'drama';

      // 1) 调试端口 / 连接
      if (!conn || !conn.alive) {
        if (now() - lastAttachTry > 1000) {
          lastAttachTry = now();
          const ok = await cdp.hasDebugOn(cfg.DRAMA_PORT);
          if (!ok) {
            if (!noPortSince) noPortSince = now();
            if (state.drama) state.drama.ok = false;
            if (runtime.active) {
              state.phase = 'no-port';
              state.note = `短剧播放器的调试端口 ${cfg.DRAMA_PORT} 没开：用「短剧播放器-调试.bat」启动播放器`;
            }
            state.ok = false;
            await sleep(600);
            if (now() - lastStateWrite > 800) { lastStateWrite = now(); writeState(); }
            continue;
          }
          noPortSince = 0;
          try { await ensureConn(); } catch (e) { conn = null; }
        }
        if (!conn || !conn.alive) {
          await sleep(300);
          continue;
        }
      }

      // 2) 读页面：hash 里的 seriesId/videoId + video.currentTime/paused
      let r;
      try {
        r = await cdp.ev(conn, cfg.dramaReadExpr());
      } catch (e) {
        try { conn.close(); } catch {}
        conn = null; connPage = '';
        await sleep(300);
        continue;
      }
      if (!r) { await sleep(cfg.DRAMA_POLL_MS); continue; }

      state.pageUrl = r.url || '';

      // 3) 页面没在播放页：不抓，等用户点开一集
      if (!r.seriesId || !r.videoId || !r.video) {
        if (runtime.active) {
          state.phase = 'no-play';
          state.note = '播放器已连上，但没有在播放页（先点开一集短剧）';
        }
        state.ok = false;
        if (session) clearSession();
        // 依然把自带弹幕藏掉（如果页面有 .dm-layer）
        if (!cfg.KEEP_PAGE_DANMAKU && now() - lastHide > 2000) {
          lastHide = now();
          try { const res = await cdp.ev(conn, cfg.dramaHideExpr); hiddenState = res === 'present' || res === 'injected'; } catch {}
        }
        await sleep(cfg.DRAMA_POLL_MS);
        if (now() - lastStateWrite > 800) { lastStateWrite = now(); writeState(); }
        continue;
      }

      const v = r.video;
      const curMs = Math.max(0, Number(v.t) || 0) * 1000;
      const durMs = Math.max(0, Number(v.dur) || 0) * 1000;
      const paused = !!v.paused;
      const rate = Number.isFinite(v.rate) && v.rate > 0 ? v.rate : 1;

      // 4) 换集 / 首次进入：建新 session 并预取整集
      if (!session || session.seriesId !== r.seriesId || session.videoId !== r.videoId) {
        session = {
          seriesId: r.seriesId,
          videoId: r.videoId,
          seriesTitle: lastSeriesTitle || '',
          durationMs: durMs,
          items: [],
          cursor: 0,
          t: 0,
          paused,
          rate,
          prefetching: true,
          prefetchFailedAt: 0,
          prefetchError: '',
          prefetchPages: 0,
          loadedAt: 0,
          cool: new Map(),
        };
        tRefWall = 0; tRefVideo = 0;
        state.phase = 'prefetch';
        state.note = '';
        console.log(`短剧换集：${r.seriesId} / ${r.videoId}，开始预取弹幕…`);
        // 标题异步补（不阻塞预取）
        cdp.evAsync(conn, cfg.dramaSeriesExpr(r.seriesId)).then((title) => {
          if (title && typeof title === 'string') {
            lastSeriesTitle = title;
            if (session && session.seriesId === r.seriesId) session.seriesTitle = title;
          }
        }).catch(() => {});
        const pr = await runPrefetch(conn, session, durMs);
        if (pr.ok && pr.hasVideo) { tRefWall = now(); tRefVideo = pr.videoMs; }
      } else if (session.prefetchFailedAt && now() - session.prefetchFailedAt >= PREFETCH_RETRY_MS) {
        // 上一轮预取失败：退避时间到了就重试（成功才清 prefetchFailedAt，否则继续等下一轮）
        state.phase = 'prefetch';
        state.note = '';
        const pr = await runPrefetch(conn, session, session.durationMs > 0 ? session.durationMs : durMs);
        if (pr.ok && pr.hasVideo) { tRefWall = now(); tRefVideo = pr.videoMs; }
      }

      // 5) 每 tick 更新状态
      session.t = curMs / 1000;
      session.paused = paused;
      session.rate = rate;
      if (durMs > 0) session.durationMs = durMs;

      // 6) 时间轴调度（只在抓取开启、预取成功且没暂停时推进）
      if (runtime.active && !session.prefetching && !session.prefetchFailedAt) {
        const early = Number(runtime.dramaCfg.earlyMs) || 0;
        // 刚点开始抓取：游标对齐到当前播放位置。预取可能发生在点开始之前，
        // 中间差的这段不能补播（那会儿用户还没在抓），直接从当前时间往后走
        if (!wasActive) {
          session.cursor = Math.max(session.cursor, lowerBound(session.items, curMs));
          tRefVideo = curMs; tRefWall = now();
        }
        wasActive = true;
        // 拖动判定：跟上一 tick 的预期偏差过大（再看一眼墙钟漂移），就重定位游标
        if (tRefVideo > 0) {
          const wallDt = now() - tRefWall;
          const expect = tRefVideo + wallDt * rate;
          if (Math.abs(curMs - expect) > cfg.DRAMA_SEEK_JUMP_MS) {
            // 拖动（前进或后退）：只从当前时间点往后播，不回放拖动前积压的旧弹幕
            session.cursor = lowerBound(session.items, curMs);
            tRefVideo = curMs; tRefWall = now();
          }
        }
        tRefVideo = curMs; tRefWall = now();

        if (paused) {
          state.phase = 'paused';
          state.note = '视频暂停中，弹幕跟着停';
          state.ok = true;
        } else {
          state.phase = 'reading';
          state.note = '';
          state.ok = true;
          const target = curMs + early;
          const items = session.items;
          let guard = 0;
          while (session.cursor < items.length && items[session.cursor].timeMs <= target && guard < 200) {
            const it = items[session.cursor];
            session.cursor += 1;
            guard += 1;
            // 明显落后于当前播放进度太多的就跳过，避免一上来爆一屏
            if (target - it.timeMs > 3000) { dramaStats.funnel.skipped += 1; continue; }
            const okEmit = pushDramaItem(it, now());
            if (okEmit) {
              // 粗略延迟：写入时刻 - 该条本应上屏的墙钟时刻（负数=提前，正数=滞后）
              const wallShould = tRefWall + (it.timeMs - curMs) / rate;
              const lat = now() - (wallShould - early);
              if (lat > -early - 50 && lat < 3000) {
                dramaStats.latencySum += lat; dramaStats.latencyN += 1;
                dramaStats.latencyAvg = dramaStats.latencySum / dramaStats.latencyN;
              }
            }
          }
        }
      } else if (runtime.active && session.prefetching) {
        state.phase = 'prefetch';
      } else if (!runtime.active) {
        wasActive = false;
      }

      // 7) 隐藏自带弹幕（DOM .dm-layer），2 秒幂等补注一次
      if (!cfg.KEEP_PAGE_DANMAKU && now() - lastHide > 2000) {
        lastHide = now();
        try {
          const res = await cdp.ev(conn, cfg.dramaHideExpr);
          hiddenState = res === 'present' || res === 'injected';
        } catch {}
      }

      connectedState = true;
      pushState(session);
    } catch (e) {
      state.note = String((e && e.message) || e).slice(0, 80);
      if (conn) { try { conn.close(); } catch {} }
      conn = null; connPage = '';
    }

    if (!runtime.active) {
      state.phase = 'idle';
      state.note = '等你在控制中心点「开始抓弹幕」';
      state.ok = false;
      // 停止抓取时游标不动：重新点开始会从当前位置继续；同时清空写 feed 的节流
    }

    // 速率窗口
    dramaStats.rateWindow = dramaStats.rateWindow.filter((t) => now() - t < 10000);
    stats.rate = 0;

    if (runtime.sourceCfg.source === 'drama') {
      // 供 writeState 做来源化聚合（state.danmakuTotal / rate / blocked / funnel）
      runtime.dramaTotals = {
        total: dramaStats.total,
        rate: dramaStats.rateWindow.length,
        blocked: dramaStats.blocked,
        funnel: {
          page: dramaStats.funnel.loaded,
          emoji: dramaStats.funnel.emoji,
          dup: dramaStats.funnel.dup,
          cool: dramaStats.funnel.cool,
          kw: dramaStats.funnel.kw,
          kept: dramaStats.funnel.kept,
        },
      };
      state.danmakuTotal = dramaStats.total;
      state.rate = dramaStats.rateWindow.length;
      state.blocked = dramaStats.blocked;
      state.funnel = runtime.dramaTotals.funnel;
    }

    if (now() - lastStateWrite > 500) {
      lastStateWrite = now();
      pushState(session);
      writeState();
    }

    await sleep(cfg.DRAMA_POLL_MS);
  }
}

// 切走来源时调用：彻底断连清空
function detach() {
  if (conn) { try { conn.close(); } catch {} }
  conn = null; connPage = '';
  connectedState = false;
  clearHidden();
  clearSession();
  resetStats();
}

// 启动时清空短剧 feed（跟抖音 feed 在 server.js 启动时清空一致）
function resetFeed() {
  try { fs.mkdirSync(cfg.RUNTIME, { recursive: true }); fs.writeFileSync(cfg.DRAMA_FEED_FILE, '', 'utf8'); } catch {}
}

// 自检：不写 feed，把预取到的弹幕前几条打出来（排查用）
async function selftest() {
  if (!(await cdp.hasDebugOn(cfg.DRAMA_PORT))) {
    console.log(`短剧调试端口 ${cfg.DRAMA_PORT} 没开`);
    return { ok: false, note: '端口没开' };
  }
  const c = await ensureConn();
  if (!c) return { ok: false, note: '没有页面' };
  const r = await cdp.ev(c, cfg.dramaReadExpr());
  console.log('页面：', r && r.url, ' series:', r && r.seriesId, ' video:', r && r.videoId, ' t:', r && r.video && r.video.t);
  if (!r || !r.seriesId || !r.videoId) return { ok: false, note: '不在播放页' };
  const s = { seriesId: r.seriesId, videoId: r.videoId, durationMs: (r.video.dur || 0) * 1000, items: [], cursor: 0, prefetching: true };
  const n = await prefetchEpisode(c, s);
  console.log(`预取 ${n} 条：`);
  for (const it of s.items.slice(0, 12)) console.log(`  [${(it.timeMs / 1000).toFixed(1)}s] ${it.user}：${it.text}`);
  return { ok: true, n, items: s.items.length, seriesId: s.seriesId, videoId: s.videoId };
}

module.exports = {
  loop, selftest, detach, resetFeed, resetStats, pushDramaItem, clearSession,
  stats: dramaStats,
};
