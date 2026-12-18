'use strict';

// 帧节拍维持器：往直播页注入一个 2x2 像素的隐形小方块，用 requestAnimationFrame 每帧
// 做一次亚像素级改动。目的是让浏览器合成器每帧都有新的 damage 提交给 DWM，
// 避免视频层走硬件直通/被合成器合并提交时，小黄鸭（Lossless Scaling）捕获到的
// 原始帧在 48~50 之间抖动（补帧后 96~100 不稳定）。效果等同后台挂一个持续刷新的网页，
// 但不依赖外网。
//
// 幂等：已存在且 rAF 还在跑就直接返回 'present'；页面刷新 / 换房后由采集主循环补注。

const cdp = require('./cdp');
const { now, runtime } = require('./state');

const ELEMENT_ID = 'dyget-frame-beat';

// 页面内幂等注入脚本。返回 'started' / 'present' / 'restarted'
const beatExpr = `(() => {
  const ID = ${JSON.stringify(ELEMENT_ID)};
  const old = document.getElementById(ID);
  if (old && window.__dygetBeatAlive && window.__dygetBeatAlive()) return 'present';
  if (old) old.remove();
  if (window.__dygetBeatStop) { try { window.__dygetBeatStop(); } catch {} }
  if (!document.documentElement) return 'no-doc';

  const el = document.createElement('div');
  el.id = ID;
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = [
    'position:fixed', 'left:0', 'top:0', 'width:2px', 'height:2px',
    'pointer-events:none', 'z-index:2147483647',
    'background-color:rgba(0,0,0,0)', 'will-change:transform,opacity',
  ].join(';');
  document.documentElement.appendChild(el);

  let n = 0;
  let raf = 0;
  const tick = () => {
    n = (n + 1) % 2;
    // 每帧翻转一个几乎看不见的亚像素位移 + 极低透明度，保证合成器每帧产生 damage
    el.style.transform = n ? 'translate3d(0.5px,0,0)' : 'translate3d(0,0,0)';
    el.style.opacity = n ? '0.004' : '0.006';
    window.__dygetBeatFrames = (window.__dygetBeatFrames || 0) + 1;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  window.__dygetBeatAlive = () => !!document.getElementById(ID) && !!(raf || window.__dygetBeatFrames);
  window.__dygetBeatStop = () => {
    if (raf) { try { cancelAnimationFrame(raf); } catch {} raf = 0; }
    const e = document.getElementById(ID);
    if (e) e.remove();
    window.__dygetBeatAlive = () => false;
  };
  return 'started';
})()`;

// 在当前连接上执行一次幂等注入（没传连接就用采集端那条）
async function apply(conn) {
  const c = conn || runtime.conn;
  if (!c || !c.alive) {
    runtime.frameBeat = { applied: false, state: '', at: now(), note: '还没接入直播间' };
    return { ok: false, applied: false, state: '' };
  }
  let result = '';
  try {
    result = String((await cdp.ev(c, beatExpr)) || '');
  } catch (e) {
    runtime.frameBeat = { applied: false, state: '', at: now(), note: '注入失败：' + String((e && e.message) || e).slice(0, 60) };
    return { ok: false, applied: false, state: '' };
  }
  const applied = result === 'started' || result === 'restarted' || result === 'present';
  runtime.frameBeat = { applied, state: result, at: now(), note: '' };
  return { ok: true, applied, state: result };
}

module.exports = { ELEMENT_ID, beatExpr, apply };
