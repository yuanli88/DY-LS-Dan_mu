'use strict';

// 一键整理直播间：进房后把两件每次都要手动做的事自动做掉 ——
//   1. 关闭画面弹幕（等同按 B）
//   2. 礼物设置 → 打开「屏蔽礼物特效」
//
// 做法：全部用页面内 JS 合成事件（MouseEvent / PointerEvent），不依赖 CDP 真实鼠标，
// 也不依赖坐标和滚动 —— 直播间控制栏虽然会隐藏、按钮在视口外，但合成 hover 一样能唤起面板。
// 抖音的类名是哈希化的，这里只用 data-e2e 定位，再用开关子元素的 class 判断状态：
//   开 = 子元素 class 带 SpsbqNUm（内层带动画类 gDrxzyfK），关 = 不带。
// 任何一步失败都如实回报，不假装成功；失败只影响这一项，不影响抓弹幕。

const cdp = require('./cdp');
const { now, sleep, runtime } = require('./state');

const DANMAKU = {
  key: 'danmaku',
  label: '画面弹幕',
  iconSel: '[data-e2e="danmaku-setting-icon"]',
  switchSel: '[data-e2e="danmaku-switch"]',
  want: false, // 要关掉
};
const EFFECT = {
  key: 'effect',
  label: '屏蔽礼物特效',
  iconSel: '[data-e2e="gift-setting"]',
  switchSel: '[data-e2e="effect-switch"]',
  want: true, // 要打开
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

// 读开关状态：面板没开 / 开关没出现返回 null
const readExpr = (sel) => `(() => {
  const sw = document.querySelector(${JSON.stringify(sel)});
  if (!sw) return null;
  const inner = sw.firstElementChild || sw;
  return { on: /SpsbqNUm/.test(String(inner.className)) };
})()`;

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

// 读开关状态，重试几次（点完开关后 React 重渲染有一点点延迟）
async function readSwitch(conn, sel, tries) {
  for (let i = 0; i < (tries || 1); i += 1) {
    const r = await cdp.ev(conn, readExpr(sel));
    if (r) return r;
    if (i < tries - 1) await sleepMs(120);
  }
  return null;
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

// 处理一个开关项，返回 { key, label, status, detail }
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

    const st = await readSwitch(conn, switchSel, 3);
    if (!st) return fail('找到面板了但没找到开关');

    if (st.on === want) {
      if (weOpened) await closePanel(conn, iconSel, switchSel);
      return { key, label, status: 'already', detail: want ? '本来就是开的' : '本来就是关的', at };
    }

    // 点开关，最多试 2 次；每次点完重新读状态确认
    let cur = st;
    for (let attempt = 0; attempt < 2 && cur.on !== want; attempt += 1) {
      const clicked = await cdp.ev(conn, clickExpr(switchSel));
      if (!clicked) return fail('开关点不到');
      await sleepMs(320);
      const again = await readSwitch(conn, switchSel, 3);
      if (again) cur = again;
    }

    if (weOpened) await closePanel(conn, iconSel, switchSel);

    if (cur.on !== want) {
      return fail(`点击后状态没变（仍为${cur.on ? '开' : '关'}）`);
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
        const steps = [DANMAKU, EFFECT].map((item) => tidyOneNoConn(item, got.err));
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
      const steps = [DANMAKU, EFFECT].map((item) => tidyOneNoConn(item, '当前页面不是直播间'));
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
        ready = await cdp.ev(conn, `!!document.querySelector('[data-e2e="gift-setting"]') && !!document.querySelector('[data-e2e="danmaku-setting-icon"]')`);
      } catch {}
      if (ready) break;
      await sleepMs(300);
    }
    if (!ready) {
      const steps = [DANMAKU, EFFECT].map((item) => tidyOneNoConn(item, '播放器控制栏没出现'));
      if (temp) conn.close();
      runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
      console.log('一键整理：播放器控制栏没出现，这次跳过');
      return { ok: false, at: runtime.roomTidy.at, reason, steps, note: '播放器控制栏没出现，这次跳过' };
    }

    // 两项依次做。弹幕先做，避免礼物面板动画挡着
    const steps = [];
    for (const item of [DANMAKU, EFFECT]) {
      steps.push(await tidyOne(conn, item));
    }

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
    const steps = [DANMAKU, EFFECT].map((item) => tidyOneNoConn(item, err));
    runtime.roomTidy = { running: false, at: now(), ok: false, reason, steps };
    console.log(`一键整理失败：${err}`);
    return { ok: false, at: runtime.roomTidy.at, reason, steps, note: err };
  }
}

function tidyOneNoConn(item, detail) {
  return { key: item.key, label: item.label, status: 'failed', detail, at: now() };
}

// 采集主循环里看到页面 URL 变了之后调用：只在「进房自动整理」开着、且新 URL 是直播间时跑一次。
// 非阻塞：整理过程不影响弹幕流旁听（WS 帧走事件回调）。
function maybeAuto(url) {
  const cfg = runtime.roomTidyCfg;
  if (!cfg || !cfg.auto) return;
  const u = String(url || '');
  if (!cdp.isRoomUrl(u)) return;
  if (runtime.roomTidy.running) return;
  if (runtime.lastTidyUrl === u) return;
  runtime.lastTidyUrl = u;
  tidy({ reason: 'auto', conn: runtime.conn }).catch(() => {});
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

module.exports = { tidy, maybeAuto, snapshot, DANMAKU, EFFECT };
