'use strict';

// 采集核心：旁听页面的 WebSocket 弹幕流、解码、去重过滤、落盘，并维护状态机。
// 没有 DOM 兜底：DOM 只是渲染结果，聊天面板收起 / F11 全屏就没了，
// 而弹幕真正的来源是播放器建的那条 WS 连接。断流就是断流，不再猜网页元素。

const cfg = require('./config');
const cdp = require('./cdp');
const pb = require('./protobuf');
const filter = require('./filter');
const clean = require('./text-clean');
const roomTidy = require('./room-tidy');
const pageClean = require('./page-clean');
const frameKeepalive = require('./frame-keepalive');
const rooms = require('./rooms');
const { now, sleep, stats, funnel, state, runtime, appendFeed, writeState } = require('./state');

// 漏斗：流里解出多少条聊天、多少被重复/冷却/关键词吃掉、最后留下多少。
// 少弹幕的时候看这几个数就知道丢在哪一层了

// 过期清理：两个窗口表都不该无限长。超过 500 条时清掉不再可能命中的老记录
function pruneWindow(map, keepMs) {
  if (map.size <= 500) return;
  const cutoff = now() - keepMs;
  for (const [k, v] of map) if (v < cutoff) map.delete(k);
}

function pushText(user, text) {
  // 入库前先清洗：删表情占位符（[捂脸] 等）和渲染字体缺字形的字符（emoji，上屏会变成口口口口）。
  // 清洗后为空 = 整条都是表情/缺字，直接丢弃，不进漏斗关键词/冷却，也不算「上屏」
  const t = clean.cleanText(text);
  if (!t) { funnel.emoji += 1; return; }

  // 第一层：防抖音补发。0.7 秒内同一个人同一句话只算一条（重连会重放最近几条弹幕）。
  // 这一层跟用户的冷却设置无关，永远开着
  const dupKey = user + '\u0001' + t;
  const lastSeen = runtime.recent.get(dupKey) || 0;
  if (now() - lastSeen < cfg.DEDUP_MS) { funnel.dup += 1; return; }
  runtime.recent.set(dupKey, now());
  pruneWindow(runtime.recent, 60000);

  // 第二层：关键词。放在冷却前面 —— 关键词是「不允许上屏」，冷却只管
  // 「本来要上屏的重复内容」，这样关键词的命中数不会因为开了冷却而变少
  const kw = filter.matchKeyword(t);
  if (kw) {
    funnel.kw += 1;
    stats.blocked += 1;
    filter.hitKeyword(kw, t);
    return;
  }

  // 第三层：上屏冷却。key 按 scope 走：
  //   user —— 同一个人重复刷同一句才挡（默认，误伤最小）
  //   all  —— 不管谁说的，同一句话在冷却期内只上一次屏（专门治满屏 666）
  const coolSec = runtime.danmakuCfg.cooldown;
  if (coolSec > 0) {
    const coolKey = (runtime.danmakuCfg.scope === 'all' ? '' : user + '\u0001') + t;
    const lastOnScreen = runtime.cool.get(coolKey) || 0;
    if (now() - lastOnScreen < coolSec * 1000) { funnel.cool += 1; return; }
    runtime.cool.set(coolKey, now());
    pruneWindow(runtime.cool, coolSec * 1000 * 2 + 60000);
  }

  funnel.kept += 1;
  stats.seq += 1;
  stats.total += 1;
  runtime.rateWindow.push(now());
  appendFeed({ id: stats.seq, ts: now(), u: user, t, k: 'chat' });
}

// 一次 WS 帧里解出的每条聊天
function onWsChat(d) {
  if (!runtime.active) return; // 点了「停止抓弹幕」就只旁听不记录
  funnel.page += 1;
  pushText(d.user, d.text); // 解出来的就是聊天，不用再猜系统提示
}

// 用 CDP 的 Network 域旁听页面里的 WebSocket 弹幕流，跟面板开没开、是不是全屏都无关
function attachWs(conn) {
  conn.onEvent((m) => {
    if (m.method !== 'Network.webSocketFrameReceived') return;
    const r = m.params && m.params.response;
    if (!r || r.opcode !== 2 || !r.payloadData) return;
    // 任何二进制帧都算"流还在"：安静的房间没有聊天，但心跳/统计帧照样来。
    // 只看聊天帧的话，没人说话 15 秒就会被误判成断流
    runtime.lastFrameTs = now();
    for (const d of pb.decodeFrame(r.payloadData)) onWsChat(d);
  });
  conn.send('Network.enable', {}).catch(() => {});
}

// 真正建立到某个页面的连接：开 Runtime 域、挂弹幕流旁听、更新连接指纹。
// 单独抽出来，让 attach（复用判断）和 reattach（强制重连）共用。
async function connectTo(page) {
  if (runtime.conn) runtime.conn.close();
  const c = new cdp.Conn(page.webSocketDebuggerUrl);
  await c.open();
  try { await c.send('Runtime.enable'); } catch {}
  attachWs(c);
  runtime.conn = c;
  runtime.connPage = page.id;
  runtime.lastUrl = '';        // 换新页面，URL 指纹清零，让主循环重新识别房间
  runtime.lastTidyUrl = '';    // 同理：新连接就允许重新触发一次进房自动整理
  runtime.lastFrameTs = 0;     // 流时间戳清零，避免误判成「上个间还在流」
  // 新连接立刻把画面清理样式注入当前页面；换房 / 刷新后由主循环每 2 秒幂等补注
  try { await pageClean.apply(c); } catch {}
  // 帧节拍维持器：随连接一起点亮，避免等主循环下一轮才生效
  if (cfg.FRAME_BEAT) { try { await frameKeepalive.apply(c); } catch {} }
  return true;
}

async function attach() {
  const page = await cdp.pickPage();
  if (!page) return false;
  if (runtime.conn && runtime.conn.alive && runtime.connPage === page.id) return true;
  return connectTo(page);
}

// 强制断开并重选当前页面。点「开始抓弹幕」时调用：
// 用户在浏览器里挑好了直播间才点这个按钮，此刻必须连到当前可见的那个间，
// 不能沿用启动时锁定的旧页面。
async function reattach() {
  if (runtime.conn) { runtime.conn.close(); runtime.conn = null; }
  runtime.connPage = '';
  const page = await cdp.pickPage();
  if (!page) return false;
  const ok = await connectTo(page);
  if (ok) console.log(`已接入直播间：${String(page.url).slice(0, 90)}`);
  return ok;
}

async function loop() {
  let lastStateWrite = 0;
  let lastAttachTry = 0;
  let lastHide = 0;
  let lastClean = 0;
  let lastBeat = 0;
  let hiddenSince = 0;
  let lastReselect = 0;

  for (;;) {
    // 来源守卫：只有「抖音直播」来源才跑直播这套（读房间 / 旁听 WS / 写 state）。
    // 切到短剧来源时这里只睡觉，不碰页面也不写状态，避免两套采集互相踩
    if (runtime.sourceCfg.source !== 'douyin') {
      await sleep(300);
      continue;
    }
    try {
      if (!runtime.conn || !runtime.conn.alive) {
        if (now() - lastAttachTry > 2000) {
          lastAttachTry = now();
          const ok = await attach();
          if (!ok) {
            state.phase = 'no-page';
            state.note = '没有可接入的页面';
          }
        }
      }

      if (runtime.conn && runtime.conn.alive && runtime.active) {
        const r = await cdp.ev(runtime.conn, cfg.readExpr());

        if (r) {
          // 用户切走了当前标签页（visibilityState=hidden）：连续隐藏超过 2 秒，
          // 就重新挑一次当前可见的直播间，避免一直抓着后台那个旧间。
          // 加 lastReselect 节流，别每轮都翻 /json/list。
          if (r.vis === 'hidden') {
            if (!hiddenSince) hiddenSince = now();
            if (now() - hiddenSince > 2000 && now() - lastReselect > 2500) {
              lastReselect = now();
              hiddenSince = 0;
              // 先看有没有别的页面可切：所有标签都隐藏（浏览器最小化 / 切到别的窗口）时
              // 选回来还是同一页，重连只会把 lastFrameTs 清零、状态在 reading / waiting-stream
              // 间来回跳，所以只有真的能换到另一个页面才重连
              let next = null;
              try { next = await cdp.pickPage(); } catch {}
              if (next && next.id !== runtime.connPage) {
                if (await connectTo(next)) console.log(`已切到可见页面：${String(next.url).slice(0, 90)}`);
              }
            }
          } else {
            hiddenSince = 0;
          }

          if (r.url !== runtime.lastUrl) {
            runtime.lastUrl = r.url;
            state.pageUrl = r.url;
            // 常用直播间里如果手动加过这个房间号（还没有主播名），进过一次就把名字补上
            if (r.room && r.anchor) rooms.learnAnchor(r.room, r.anchor);
          }
          // 换房间时顺手整理一次直播间（关画面弹幕）。
          // 每轮都问一句，由 maybeAuto 自己按 URL 去重并在失败后按退避重试；
          // 非阻塞：整理过程走页面内合成事件，弹幕流是事件回调，不受影响
          if (r.room) roomTidy.maybeAuto(r.url);
          state.room = r.room || '';
          state.anchor = r.anchor || '';
          state.visibility = r.vis || '';
          state.width = (r.meta && r.meta.w) || 0;
          state.height = (r.meta && r.meta.h) || 0;
          state.quality = (r.meta && r.meta.quality) || '';

          // 弹幕只从 WebSocket 流来：有帧就是流在线，没帧就是还没接上。
          // 房间号只用来显示和判断"有没有进直播间"，跟能不能读到弹幕无关
          const streamAlive = now() - runtime.lastFrameTs < cfg.WS_IDLE_MS;
          state.source = 'ws';
          state.ok = streamAlive;
          if (streamAlive) {
            state.phase = 'reading';
            state.note = '';
          } else if (r.room) {
            state.phase = 'waiting-stream';
            state.note = '已进入直播间，等弹幕流接入（刷新一下页面会重新连）';
          } else {
            state.phase = 'waiting-room';
            state.note = '还没进直播间，进去后自动开始';
          }

          // 隐藏网页弹幕：页面导航后会被重置。检查是幂等的，2 秒看一眼就够，
          // 没必要每轮都多跑一次求值（那点时间用来多读一次弹幕更值）
          if (!cfg.KEEP_PAGE_DANMAKU && now() - lastHide > 2000) {
            lastHide = now();
            try { await cdp.ev(runtime.conn, cfg.hideExpr); } catch {}
          }

          // 画面清理：同样受页面导航影响（换房 / 刷新后 <style> 会没），2 秒幂等补注一次。
          // 档位为 0 时表达式只确认没有残留 style，不会改页面
          if (now() - lastClean > 2000) {
            lastClean = now();
            try { await pageClean.apply(runtime.conn); } catch {}
          }

          // 帧节拍维持器：换房 / 刷新后页面里的元素会丢，2 秒幂等补注一次。
          // 已存活时表达式只做一次轻量探活就返回 present，不会反复重建 rAF 循环
          if (cfg.FRAME_BEAT && now() - lastBeat > 2000) {
            lastBeat = now();
            try { await frameKeepalive.apply(runtime.conn); } catch {}
          }
        }
      }
    } catch (e) {
      state.note = String(e.message || e).slice(0, 80);
      if (runtime.conn) runtime.conn.close();
    }

    if (!runtime.active) {
      state.phase = 'idle';
      state.note = '等你在控制中心点「开始抓弹幕」';
    }

    runtime.rateWindow = runtime.rateWindow.filter((t) => now() - t < 10000);
    stats.rate = runtime.rateWindow.length;

    if (now() - lastStateWrite > 800) {
      lastStateWrite = now();
      writeState();
    }

    // 弹幕来一条处理一条（WS 事件驱动），这一轮只刷新房间信息、看可见性、补藏弹幕。
    // 200ms 是为了切标签页后能快点反应过来，求值本身很便宜
    await sleep(200);
  }
}

// 旁听自检：接上当前页面，把解码出来的弹幕打出来，验证这条流还能不能读
async function wstest(secs) {
  if (!(await cdp.hasDebug())) {
    console.log(`调试端口 ${cfg.PORT} 没开，先开浏览器`);
    process.exit(1);
  }
  const page = await cdp.pickPage();
  if (!page) {
    console.log('没有可接入的页面');
    process.exit(1);
  }
  const c = new cdp.Conn(page.webSocketDebuggerUrl);
  await c.open();
  let n = 0;
  c.onEvent((m) => {
    if (m.method !== 'Network.webSocketFrameReceived') return;
    const r = m.params && m.params.response;
    if (!r || r.opcode !== 2 || !r.payloadData) return;
    for (const d of pb.decodeFrame(r.payloadData)) {
      n += 1;
      if (n <= 10) console.log(`  ${d.user}：${d.text}`);
    }
  });
  await c.send('Network.enable', {});
  console.log(`${String(page.url).slice(0, 70)}  旁听 ${secs} 秒……`);
  await sleep(secs * 1000);
  console.log(`\n解出 ${n} 条聊天`);
  process.exit(0);
}

module.exports = { pushText, onWsChat, attachWs, attach, reattach, loop, wstest };
