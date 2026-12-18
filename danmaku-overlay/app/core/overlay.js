'use strict';

// 弹幕窗（danmaku-dib.ps1）的起停与状态回报。
// 进程句柄存在 runtime.overlay，点「停止」时按 pid 整棵树杀掉。

const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const cfg = require('./config');
const { now, runtime } = require('./state');

function readOverlayStats() {
  try {
    const o = JSON.parse(fs.readFileSync(cfg.OVERLAY_STATS_FILE, 'utf8'));
    if (!o || typeof o.at !== 'number') return null;
    if (now() / 1000 - o.at > 15) return null; // 超过 15 秒没更新就当它没在跑
    return o;
  } catch {
    return null;
  }
}

function startOverlay(extraArgs) {
  if (runtime.overlay) return { ok: true, note: '已经在跑了' };
  // 只有一套渲染：danmaku-dib.ps1 + DibOverlay.cs（32 位 DIB + UpdateLayeredWindow）。
  // 原来那版 WPF 的 danmaku.ps1 在 90 条以上会掉到 60 帧、单核 87%，已删掉
  if (!fs.existsSync(cfg.OVERLAY_SCRIPT)) return { ok: false, note: '找不到 app\\danmaku-dib.ps1' };
  // 来源决定弹幕窗读哪个 feed：抖音直播读 danmaku.jsonl，短剧播放器读 danmaku-drama.jsonl
  const feed = runtime.sourceCfg.source === 'drama' ? cfg.DRAMA_FEED_FILE : cfg.FEED_FILE;
  const argv = ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', cfg.OVERLAY_SCRIPT,
    '-Region', runtime.overlayCfg.region,
    '-FontSize', String(runtime.overlayCfg.fontSize),
    '-Speed', String(runtime.overlayCfg.speed),
    '-Opacity', String(runtime.overlayCfg.opacity),
    '-MaxItems', String(cfg.maxItemsFor(runtime.overlayCfg.region)),
    '-Feed', feed,
  ].concat(extraArgs || []);
  const p = spawn(cfg.PS_EXE, argv, { windowsHide: false });
  runtime.overlay = p;

  // 把弹幕窗的输出接进日志，它要是启动失败，这里能看到原因
  const tail = (buf) => {
    const s = String(buf).trim();
    if (s) s.split(/\r?\n/).forEach((l) => console.log('[弹幕窗] ' + l.slice(0, 200)));
  };
  if (p.stdout) p.stdout.on('data', tail);
  if (p.stderr) p.stderr.on('data', tail);

  p.on('exit', (code) => {
    if (runtime.overlay === p) runtime.overlay = null;
    // 我们自己杀的（点「关闭弹幕窗」）不算异常
    if (p.__stopping) return;
    if (code && code !== 0) {
      console.log(`弹幕窗异常退出（代码 ${code}）。排查：在命令行里跑 powershell -NoProfile -STA -File app\\danmaku-dib.ps1 -Demo，看它报什么`);
    } else {
      console.log('弹幕窗已关闭');
    }
  });
  p.on('error', (e) => {
    runtime.overlay = null;
    console.log(`弹幕窗起不来：${e.message}`);
  });
  console.log(`弹幕窗已启动（区域 ${runtime.overlayCfg.region}，字号 ${runtime.overlayCfg.fontSize}，流速 ${runtime.overlayCfg.speed}px/s，透明度 ${Math.round(runtime.overlayCfg.opacity * 100)}%）`);
  return { ok: true, note: '已启动' };
}

function stopOverlay() {
  if (!runtime.overlay) return { ok: true, note: '本来就没在跑' };
  const pid = runtime.overlay.pid;
  runtime.overlay.__stopping = true;
  runtime.overlay = null;
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {}
  console.log('弹幕窗已停止');
  return { ok: true, note: '已停止' };
}

module.exports = { startOverlay, stopOverlay, readOverlayStats };
