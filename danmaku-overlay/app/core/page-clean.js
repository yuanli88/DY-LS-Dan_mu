'use strict';

// 画面清理：往直播页注入 <style id="dyget-page-clean">，用 CSS 隐藏窗口模式 / H 全屏下
// 挡补帧的网页元素（送礼条、礼物特效/横幅/面板、顶栏、点赞飘心、水印、互动挂件）。
//
// 只藏不上屏：不删节点、不拦接口、不改 React 状态，换房 / 刷新后由采集主循环幂等补注。
// 一键整理不再操作「屏蔽礼物特效」开关后，礼物特效 / 横幅 / 面板 / 送礼条都由这里的 CSS 负责
// （礼物动画的 JS/canvas 可能仍在跑，只是不绘制）。

const cdp = require('./cdp');
const cfg = require('./config');
const { now, runtime, savePageCleanCfg } = require('./state');

// 在当前连接上执行一次幂等注入（没传连接就用采集端那条）。
// 返回 { ok, applied, state }，state 为页面内返回的 injected / updated / present / removed / none
async function apply(conn) {
  const c = conn || runtime.conn;
  const conf = runtime.pageCleanCfg;
  if (!c || !c.alive) {
    runtime.pageClean = { applied: false, state: '', at: now(), note: '还没接入直播间' };
    return { ok: false, applied: false, state: '' };
  }
  let result = '';
  try {
    result = String((await cdp.ev(c, cfg.cleanExpr(conf.preset, conf.fullscreenOnly))) || '');
  } catch (e) {
    runtime.pageClean = { applied: false, state: '', at: now(), note: '注入失败：' + String((e && e.message) || e).slice(0, 60) };
    return { ok: false, applied: false, state: '' };
  }
  const applied = result === 'injected' || result === 'updated' || result === 'present';
  runtime.pageClean = { applied, state: result, at: now(), note: '' };
  return { ok: true, applied, state: result };
}

// 切档：只接受 0~3 的枚举；先落盘，再尝试立即应用到当前页面（没连接也不报错，等接入后自动补注）
async function setPreset(preset, fullscreenOnly) {
  const p = cfg.parsePageCleanPreset(preset);
  if (p === null) return { ok: false, note: '档位只能是 0~3', pageClean: snapshot() };

  const conf = runtime.pageCleanCfg;
  const fsOnly = typeof fullscreenOnly === 'boolean' ? fullscreenOnly : conf.fullscreenOnly;
  const changed = p !== conf.preset || fsOnly !== conf.fullscreenOnly;
  conf.preset = p;
  conf.fullscreenOnly = fsOnly;
  if (changed) savePageCleanCfg();

  const def = cfg.pageCleanPreset(p);
  const r = await apply();
  let note;
  if (!changed && r.ok) note = `画面清理：${def.name}`;
  else if (!r.ok) note = p === 0 ? '画面清理已关闭（接入直播间后生效）' : `画面清理：${def.name}（接入直播间后自动生效）`;
  else note = p === 0 ? '画面清理已关闭' : `画面清理：${def.name}`;
  return { ok: true, note, pageClean: snapshot() };
}

function snapshot() {
  const conf = runtime.pageCleanCfg;
  const def = cfg.pageCleanPreset(conf.preset);
  const st = runtime.pageClean || {};
  return {
    preset: def.preset,
    name: def.name,
    desc: def.desc,
    fullscreenOnly: !!conf.fullscreenOnly,
    applied: !!st.applied,
    state: st.state || '',
    at: st.at || 0,
    note: st.note || '',
    connected: !!(runtime.conn && runtime.conn.alive),
    presets: cfg.PAGE_CLEAN_PRESETS.map((x) => ({
      preset: x.preset, name: x.name, desc: x.desc, count: x.selectors.length,
    })),
  };
}

module.exports = { apply, setPreset, snapshot };
