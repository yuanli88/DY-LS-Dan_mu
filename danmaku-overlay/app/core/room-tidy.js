'use strict';

// 一键整理直播间：进房后把画面弹幕关掉（等同按 B）——
// 只负责「关画面弹幕」。2026-12-16 起不再打开「屏蔽礼物特效」（礼物相关元素由 page-clean 的 CSS 隐藏）。
//
// 做法：全部用页面内 JS 合成事件（MouseEvent / PointerEvent），不依赖 CDP 真实鼠标，
// 也不依赖坐标和滚动 —— 直播间控制栏虽然会隐藏、按钮在视口外，但合成 hover 一样能唤起面板。
// 抖音的类名是哈希化的（2026-12-16 实测旧类名 SpsbqNUm 已消失），状态判读不再看 class：
//   1. 几何：圆点中心在轨道右半边 = 开；
//   2. 交叉校验：轨道底色不透明（开=主题色实底，关=半透明灰），画面弹幕另看 canvas 是否还在。
// 开关是 toggle：只合成点一下，点完轮询等状态到位，绝不再补第二下把它点回去。
// 任何一步失败都如实回报，不假装成功；失败不影响抓弹幕。

const cdp = require('./cdp');
const { now, sleep, runtime } = require('./state');

const DANMAKU = {
  key: 'danmaku',
  label: '画面弹幕',
  iconSel: '[data-e2e="danmaku-setting-icon"]',
  switchSel: '[data-e2e="danmaku-switch"]',
  want: false, // 要关掉
  // 交叉校验：画面弹幕开着时插件里有 canvas，关掉后 canvas 被移除
  sideExpr: `!!document.querySelector('.CanvasDanmakuPlugin canvas')`,
};
const sleepMs = (ms) => sleep(ms);

// ---- 页面内表达式（选择器用 JSON 序列化后拼进去，避免引号问题） ----

// 合成 hover：mouseenter/mouseover/mousemove + pointerenter/pointerover/pointermove
const hoverExpr = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  el.dispatchEvent(new MouseEvent('mouseenter', Object.assign({}, o, { bubbles: false })));
  el.dispatchEvent(new MouseEvent('mouseover', o));
  el.dispatchEvent(new MouseEvent('mousemove', o));
  el.dispatchEvent(new PointerEvent('pointerenter', Object.assign({}, o, { bubbles: false })));
  el.dispatchEvent(new PointerEvent('pointerover', o));
  el.dispatchEvent(new PointerEvent('pointermove', o));
  return true;
})()`;

// 合成 leave：把面板收起来。不用 Esc —— F11 全屏下 Esc 会直接退出全屏
const leaveExpr = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y };
  el.dispatchEvent(new MouseEvent('mouseleave', Object.assign({}, o, { bubbles: false })));
  el.dispatchEvent(new MouseEvent('mouseout', o));
  el.dispatchEvent(new PointerEvent('pointerleave', Object.assign({}, o, { bubbles: false })));
  el.dispatchEvent(new PointerEvent('pointerout', o));
  return true;
})()`;

// 读开关状态：面板没开 / 开关没出现 / 不可见（量不到尺寸）都返回 null，不当成"关"
//   on    几何判读：圆点中心在轨道右半边
//   solid 交叉校验：轨道底色 alpha（开=实底 >= 0.8，关=半透明）
//   dx    圆点左边相对轨道左边的位移，仅用于失败原因展示
const readExpr = (sel) => `(() => {
  const sw = document.querySelector(${JSON.stringify(sel)});
  if (!sw) return null;
  const track = sw.firstElementChild || sw;
  const knob = track.firstElementChild || track;
  const tr = track.getBoundingClientRect();
  const kr = knob.getBoundingClientRect();
  if (!(tr.width > 0 && tr.height > 0 && kr.width > 0 && kr.height > 0)) return null;
  const on = (kr.left + kr.width / 2) > (tr.left + tr.width / 2);
  const dx = kr.left - tr.left;
  const bgRaw = getComputedStyle(track).backgroundColor || '';
  const a = bgRaw.indexOf('('), b = bgRaw.lastIndexOf(')');
  let solid = null;
  if (a >= 0 && b > a) {
    const nums = bgRaw.slice(a + 1, b).split(',').map((x) => parseFloat(x));
    if (nums.length >= 3 && !nums.slice(0, 3).some((x) => Number.isNaN(x))) {
      const alpha = nums.length > 3 && !Number.isNaN(nums[3]) ? nums[3] : 1;
      solid = alpha >= 0.8;
    }
  }
  return { on, solid, dx: Math.round(dx * 10) / 10 };
})()`;

function stateOk(st, item) {
  if (!st || st.on !== item.want) return false;
  if (typeof st.solid === 'boolean' && st.solid !== item.want) return false;
  if (typeof st.side === 'boolean' && st.side !== item.want) return false;
  return true;
}

// 合成点击开关：mousedown/pointerdown → mouseup/pointerup → click
const clickExpr = (sel) => `(() => {
  const sw = document.querySelector(${JSON.stringify(sel)});
  if (!sw) return false;
  const el = sw.firstElementChild || sw;
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  el.dispatchEvent(new MouseEvent('mousedown', o));
  el.dispatchEvent(new PointerEvent('pointerdown', o));
  const u = Object.assign({}, o, { buttons: 0 });
  el.dispatchEvent(new MouseEvent('mouseup', u));
  el.dispatchEvent(new PointerEvent('pointerup', u));
  el.dispatchEvent(new MouseEvent('click', u));
  return true;
})()`;

const existsExpr = (sel) => `!!document.querySelector(${JSON.stringify(sel)})`;

// 轮询等某个元素出现：面板是动态挂载的，打开需要一点时间
async function waitFor(conn, sel, timeoutMs) {
  const end = now() + timeoutMs;
  while (now() < end) {
    try {
      if (await cdp.ev(conn, existsExpr(sel))) return true;
    } catch {}
    await sleepMs(120);
  }
  return false;
}

// 读开关状态 + 交叉校验信号，重试几次（点完开关后 React 重渲染有一点点延迟）
async function readState(conn, item, tries) {
  for (let i = 0; i < (tries || 1); i += 1) {
    const st = await cdp.ev(conn, readExpr(item.switchSel));
    if (st) {
      if (item.sideExpr) {
        try {
          const side = await cdp.ev(conn, item.sideExpr);
          if (typeof side === 'boolean') st.side = side;
        } catch {}
      }
      return st;
    }
    if (i < tries - 1) await sleepMs(120);
  }
  return null;
}

// 轮询等状态到位（点击后状态切换 + 过渡动画）。只读不点，超时如实返回最后的读数
async function waitState(conn, item, timeoutMs) {
  const end = now() + timeoutMs;
  let last = null;
  for (;;) {
    const st = await readState(conn, item, 1);
    if (st) {
      last = st;
      if (stateOk(st, item)) return { ok: true, st };
    }
    if (now() >= end) break;
    await sleepMs(120);
  }
  return { ok: false, st: last };
}

function stateDesc(st) {
  if (!st) return '读不到状态';
  const parts = [`开关${st.on ? '开' : '关'}`];
  if (typeof st.solid === 'boolean') parts.push(`底色${st.solid ? '实' : '虚'}`);
  if (typeof st.side === 'boolean') parts.push(`画布${st.side ? '在' : '无'}`);
  return parts.join('、');
}

// 收起面板：合成 leave 后确认真的关了，最多再补一次
async function closePanel(conn, iconSel, switchSel) {
  try {
    await cdp.ev(conn, leaveExpr(iconSel));
    await sleepMs(220);
    if (await cdp.ev(conn, existsExpr(switchSel))) {
      await cdp.ev(conn, leaveExpr(iconSel));
      await sleepMs(220);
    }
  } catch {}
}

// 处理开关项，返回 { key, label, status, detail }
//   status: already = 本来就符合；done = 这次改好了；failed = 没做成
async function tidyOne(conn, item) {
  const { key, label, iconSel, switchSel, want } = item;
  const at = now();
  const fail = (detail) => ({ key, label, status: 'failed', detail, at });

  // 先看面板是不是本来就开着（用户可能正悬停在控制栏上）；本来开着就不负责关
  let weOpened = false;
  try {
    const openBefore = await cdp.ev(conn, existsExpr(switchSel));
    if (!openBefore) {
      const iconOk = await cdp.ev(conn, hoverExpr(iconSel));
      if (!iconOk) return fail('找不到设置按钮');
      weOpened = true;
    }
    const opened = await waitFor(conn, switchSel, 1500);
    if (!opened) {
      if (weOpened) await closePanel(conn, iconSel, switchSel);
      return fail('设置面板没弹出');
    }

    const st = await readState(conn, item, 3);
    if (!st) return fail('找到面板了但没找到开关');

    if (st.on === want) {
      // 开关已经朝目标方向：绝不能点（toggle 一点就反）。只复核交叉信号是否一致
      if (!stateOk(st, item)) {
        const settled = await waitState(conn, item, 400);
        if (settled.ok) {
          if (weOpened) await closePanel(conn, iconSel, switchSel);
          return { key, label, status: 'already', detail: want ? '本来就是开的' : '本来就是关的', at };
        }
        if (weOpened) await closePanel(conn, iconSel, switchSel);
        return fail(`开关朝向对但交叉校验不一致（${stateDesc(settled.st || st)}）`);
      }
      if (weOpened) await closePanel(conn, iconSel, switchSel);
      return { key, label, status: 'already', detail: want ? '本来就是开的' : '本来就是关的', at };
    }

    // 只合成点一次；toggle 开关连点第二下就是反向撤销，所以没到位也不补点
    const clicked = await cdp.ev(conn, clickExpr(switchSel));
    if (!clicked) {
      if (weOpened) await closePanel(conn, iconSel, switchSel);
      return fail('开关点不到');
    }
    const after = await waitState(conn, item, 1200);
    if (weOpened) await closePanel(conn, iconSel, switchSel);

    if (!after.ok) {
      return fail(`点击一次后未达到目标（${stateDesc(after.st)}）`);
    }
    return { key, label, status: 'done', detail: want ? '已开启' : '已关闭', at };
  } catch (e) {
    if (weOpened) await closePanel(conn, iconSel, switchSel);
    return fail('出错：' + String((e && e.message) || e).slice(0, 60));
  }
}

// 取连接：优先复用采集端那条，没有就临时连一下当前直播间页面
async function getConn() {
  if (runtime.conn && runtime.conn.alive) return { conn: runtime.conn, temp: false, url: '' };
  const page = await cdp.pickPage();
  if (!page) return { conn: null, err: '没找到可用的浏览器页面' };
  if (!cdp.isRoomUrl(page.url)) return { conn: null, err: '当前页面不是直播间' };
  const c = new cdp.Conn(page.webSocketDebuggerUrl);
  await c.open();
  return { conn: c, temp: true, url: page.url };
}

function summarize(steps) {
  const okCount = steps.filter((s) => s.status !== 'failed').length;
  if (!okCount) return '整理失败';
  const what = steps.map((s) => {
    if (s.status === 'failed') return `${s.label}失败`;
    return `${s.label}${s.status === 'already' ? '已符合' : '已处理'}`;
  }).join('，');
  return `一键整理：${what}`;
}

// 执行一次整理。opts.conn 可传入已有连接；不传就自己取。
// 返回 { ok, at, reason, steps, note }
async function tidy(opts) {
  const options = opts || {};
  if (runtime.roomTidy.running) {
    return { ok: false, busy: true, at: now(), reason: options.reason || 'manual', steps: runtime.roomTidy.steps || [], note: '正在整理中，请稍候' };
  }
  runtime.roomTidy.running = true;
  const reason = options.reason || 'manual';
  const t0 = now();
  let conn = options.conn || null;
  let temp = false;
  try {
    if (!conn) {
      const got = await getConn();
      if (!got.conn) {
        const steps = [tidyOneNoConn(DANMAKU, got.err)];
        runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
        console.log(`${summarize(steps)}（${got.err}）`);
        return { ok: false, at: runtime.roomTidy.at, reason, steps, note: got.err };
      }
      conn = got.conn;
      temp = got.temp;
    }

    // 确认当前页面确实是直播间
    let url = '';
    try { url = await cdp.ev(conn, 'location.href'); } catch {}
    if (!cdp.isRoomUrl(String(url || ''))) {
      const steps = [tidyOneNoConn(DANMAKU, '当前页面不是直播间')];
      if (temp) conn.close();
      runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
      console.log('一键整理：当前页面不是直播间');
      return { ok: false, at: runtime.roomTidy.at, reason, steps, note: '当前页面不是直播间' };
    }

    // 等播放器控制栏出现（刚换房时 DOM 可能还没挂好）
    let ready = false;
    const deadline = now() + 10000;
    while (now() < deadline) {
      try {
        ready = await cdp.ev(conn, `!!document.querySelector('[data-e2e="danmaku-setting-icon"]')`);
      } catch {}
      if (ready) break;
      await sleepMs(300);
    }
    if (!ready) {
      const steps = [tidyOneNoConn(DANMAKU, '播放器控制栏没出现')];
      if (temp) conn.close();
      runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
      console.log('一键整理：播放器控制栏没出现，这次跳过');
      return { ok: false, at: runtime.roomTidy.at, reason, steps, note: '播放器控制栏没出现，这次跳过' };
    }

    const steps = [await tidyOne(conn, DANMAKU)];

    if (temp) conn.close();

    const ok = steps.every((s) => s.status !== 'failed');
    runtime.roomTidy = { running: false, at: now(), ok, reason, steps };
    const note = summarize(steps);
    console.log(`${note}（${Math.round((now() - t0) / 100) / 10}s）`);
    if (!ok) {
      for (const s of steps) if (s.status === 'failed') console.log(`  ${s.label}失败原因：${s.detail}`);
    }
    return { ok, at: runtime.roomTidy.at, reason, steps, note };
  } catch (e) {
    if (temp && conn) { try { conn.close(); } catch {} }
    const err = String((e && e.message) || e).slice(0, 80);
    const steps = [tidyOneNoConn(DANMAKU, err)];
    runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
    console.log(`一键整理失败：${err}`);
    return { ok: false, at: runtime.roomTidy.at, reason, steps, note: err };
  }
}

function tidyOneNoConn(item, detail) {
  return { key: item.key, label: item.label, status: 'failed', detail, at: now() };
}

// 采集主循环每轮调用：只在「进房自动整理」开着、且当前 URL 是直播间时整理一次。
// 按 URL 去重（成功整理过的 URL 不再重复）；失败（比如控制栏还没出来）不永久封死该 URL，
// 隔 RETRY_MS 再试，直到成功或用户离开该房间。
// 非阻塞：整理过程不影响弹幕流旁听（WS 帧走事件回调）。
const AUTO_RETRY_MS = 10000;
let lastAutoFailAt = 0;

function maybeAuto(url) {
  const cfg = runtime.roomTidyCfg;
  if (!cfg || !cfg.auto) return;
  const u = String(url || '');
  if (!cdp.isRoomUrl(u)) return;
  if (runtime.roomTidy.running) return;
  if (runtime.lastTidyUrl === u) return;
  if (lastAutoFailAt && now() - lastAutoFailAt < AUTO_RETRY_MS) return;
  runtime.lastTidyUrl = u;
  tidy({ reason: 'auto', conn: runtime.conn }).then((r) => {
    if (r && (r.ok || r.busy)) return;
    // 失败：放开该 URL，等退避时间到了再试（成功才真正记住）
    if (runtime.lastTidyUrl === u) runtime.lastTidyUrl = '';
    lastAutoFailAt = now();
  }).catch(() => {
    if (runtime.lastTidyUrl === u) runtime.lastTidyUrl = '';
    lastAutoFailAt = now();
  });
}

function snapshot() {
  const t = runtime.roomTidy;
  return {
    auto: !!(runtime.roomTidyCfg && runtime.roomTidyCfg.auto),
    running: !!t.running,
    at: t.at || 0,
    ok: !!t.ok,
    reason: t.reason || '',
    steps: t.steps || [],
  };
}

module.exports = { tidy, maybeAuto, snapshot, DANMAKU };
