#!/usr/bin/env node
'use strict';

/*
  server.js - 弹幕采集端 + 控制中心（入口 / 编排）

  两个身份：
  1. 采集端：通过 Edge 调试通道读直播间弹幕，把结果落到 runtime/ 里。
     弹幕窗（danmaku-dib.ps1）读这两个文件，两个进程之间不直接通信。
       runtime/state.json    整体状态，每秒覆盖写
       runtime/danmaku.jsonl 新弹幕，只追加
  2. 控制中心：在 127.0.0.1:8787 挂一个网页，按钮控制 开浏览器 / 开始抓 / 开弹幕窗。

  实现按职责拆到 app/core/（采集、CDP、protobuf、过滤、状态、配置）和 app/ui/（HTTP API）。

  用法：
    node app/server.js                  只跑采集端（老用法，启动即开始抓）
    node app/server.js --ui             连控制中心一起跑（双击 控制中心.bat 走这条）
    node app/server.js --port 9222      指定调试端口
    node app/server.js --ui-port 8787   指定控制台端口
    node app/server.js --keep-danmaku   不隐藏网页弹幕（默认会隐藏）
    node app/server.js --wstest 8       旁听 8 秒弹幕流，验证还能不能读
*/

const fs = require('fs');
const cfg = require('./core/config');
const cdp = require('./core/cdp');
const collector = require('./core/collector');
const collectorDrama = require('./core/collector-drama');
const { now, stats, state, runtime, writeState } = require('./core/state');
const ui = require('./ui/api');

async function main() {
  fs.mkdirSync(cfg.RUNTIME, { recursive: true });
  // 抖音直播的 feed 清空；短剧 feed 也清空（两套独立）
  try { fs.writeFileSync(cfg.FEED_FILE, '', 'utf8'); } catch {}
  collectorDrama.resetFeed();

  console.log(`弹幕采集端启动  端口 ${cfg.PORT}  短剧端口 ${cfg.DRAMA_PORT}  隐藏网页弹幕=${!cfg.KEEP_PAGE_DANMAKU}`);
  console.log(`来源：${cfg.SOURCE_NAMES[runtime.sourceCfg.source] || runtime.sourceCfg.source}`);
  console.log(`输出：${cfg.STATE_FILE}`);
  console.log(`      ${cfg.FEED_FILE}`);
  console.log(`      ${cfg.DRAMA_FEED_FILE}`);
  console.log('');

  if (cfg.UI) {
    ui.startUi();
    state.phase = 'idle';
    state.note = '等你在控制中心点「打开抖音」';
    writeState();
    console.log('控制中心模式：先在网页里点按钮');
    console.log('');
    // 两套采集循环并行跑，各自有来源守卫，同一时刻只有当前来源那个在工作
    await Promise.all([collector.loop(), collectorDrama.loop()]);
    return;
  }

  // 短剧来源：跟抖音不是同一条链路，不拉 9222 的 Edge，直接跑短剧采集循环
  // （不依赖 --ui，双击 bin\弹幕叠加.bat 也能用）
  if (runtime.sourceCfg.source !== 'douyin') {
    state.phase = 'idle';
    state.note = '短剧来源：在播放器里点开一集即可';
    writeState();
    console.log('短剧来源模式：监听短剧播放器调试端口 ' + cfg.DRAMA_PORT + '（先用「短剧播放器-调试.bat」启动播放器）');
    console.log('在播放器里点开一集短剧即可自动开始');
    console.log('');
    await collectorDrama.loop();
    return;
  }

  if (!(await cdp.hasDebug())) {
    console.log('调试端口没开，启动浏览器（复用 dyget 的配置目录，登录态还在）');
    cdp.launchBrowser();
    if (!(await cdp.waitDebug(20000))) {
      state.phase = 'error';
      state.note = '浏览器调试端口没起来';
      writeState();
      throw new Error('浏览器调试端口没起来');
    }
  } else {
    console.log('调试端口已在线，直接接入');
  }

  state.phase = 'attached';
  writeState();
  console.log('接入成功，监听中……（在浏览器里进直播间即可）');
  console.log('');

  let lastLog = 0;
  setInterval(() => {
    if (now() - lastLog < 5000) return;
    lastLog = now();
    if (state.phase === 'reading') {
      console.log(`[${new Date().toTimeString().slice(0, 8)}] ${state.anchor || '?'}  房间 ${state.room}  ${state.width}x${state.height}  累计 ${stats.total} 条  当前 ${stats.rate}/10秒`);
    } else if (state.phase === 'waiting-room') {
      console.log(`[${new Date().toTimeString().slice(0, 8)}] 等待进入直播间……`);
    }
  }, 1000);

  await collector.loop();
}

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

if (cfg.flag('wstest')) {
  // 这里只是旁听，别顺手把 main() 也跑起来，否则会写 state/danmaku 文件
  const secs = Number(cfg.opt('wstest', 8)) || 8;
  collector.wstest(secs);
} else if (cfg.flag('dramatest')) {
  // 短剧来源自检：不写 feed/state，把预取到的弹幕打出来
  collectorDrama.selftest().then((r) => {
    console.log('短剧自检：', JSON.stringify(r).slice(0, 300));
    process.exit(r && r.ok ? 0 : 1);
  }).catch((e) => { console.error('短剧自检出错：' + e.message); process.exit(1); });
} else {
  main().catch((e) => {
    console.error('出错了：' + e.message);
    process.exit(1);
  });
}
