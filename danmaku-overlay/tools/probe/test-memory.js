'use strict';

// 长时间运行的驻留内存验证：按虚拟时钟灌几十万条弹幕，看
//   runtime.recent（防补发）、runtime.cool（上屏冷却）、rateWindow
// 是不是随时间线性增长。
//
// 用假时钟是为了几分钟内跑完几小时的量；判定逻辑本身全部走 now()，
// 所以时间推进和真实运行等价。写盘用 --runtime 指到临时目录，不会碰到正在跑的实例。
//
// 用法：node tools/probe/test-memory.js [--runtime <目录>]
// 不传 --runtime 时用系统临时目录，退出时自动删除（不碰正在跑的实例）。

const fs = require('fs');
const os = require('os');
const path = require('path');

// 没传 --runtime 就塞一个临时目录给 config（以前默认是项目里的 runtime/，会误伤生产实例）
const rtArg = process.argv.indexOf('--runtime');
let ownTmp = false;
if (rtArg < 0 || !process.argv[rtArg + 1]) {
  const tmp = path.join(os.tmpdir(), 'danmaku-mem-test-' + process.pid);
  if (rtArg < 0) process.argv.push('--runtime', tmp);
  else process.argv[rtArg + 1] = tmp;
  ownTmp = true;
}
const tmpDir = ownTmp ? process.argv[process.argv.indexOf('--runtime') + 1] : '';
if (ownTmp) process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} });

// 假时钟：从固定时刻起步，每条消息 +33ms（约 30 条/秒）
let clock = Date.UTC(2026, 11, 10, 12, 0, 0);
const realNow = Date.now;
Date.now = () => clock;

// 不真写 jsonl（几十万次同步 append 会把测试拖成分钟级），只测内存
const realAppend = fs.appendFileSync;
fs.appendFileSync = (file, data, enc) => {
  if (String(file).endsWith('danmaku.jsonl')) return;
  return realAppend.call(fs, file, data, enc);
};

const { runtime, funnel } = require('../../app/core/state');
const { pushText } = require('../../app/core/collector');

const MB = (n) => (n / 1048576).toFixed(1) + 'MB';
const rss = () => process.memoryUsage().rss;

// 弹幕池：240 个不同的人在说 400 句不同的话，另有 15% 是重复刷屏
const users = Array.from({ length: 240 }, (_, i) => 'u' + i);
const texts = Array.from({ length: 400 }, (_, i) => '弹幕内容 #' + i);
const hot = ['666', '哈哈哈哈', '主播好呀', '来了来了', '？？？'];

function feed(n, label) {
  const before = { recent: runtime.recent.size, cool: runtime.cool.size };
  for (let i = 0; i < n; i++) {
    clock += 33;
    const dup = Math.random() < 0.15;
    const user = users[(Math.random() * users.length) | 0];
    const text = dup ? hot[(Math.random() * hot.length) | 0] : texts[(Math.random() * texts.length) | 0];
    pushText(user, text);
    // 真实运行里 collector.loop() 每 200ms 裁一次速率窗口，这里按同样节奏模拟
    if (i % 6 === 0) runtime.rateWindow = runtime.rateWindow.filter((t) => clock - t < 10000);
  }
  return {
    label,
    recent: runtime.recent.size,
    cool: runtime.cool.size,
    rateWindow: runtime.rateWindow.length,
    seen: funnel.dup + funnel.kw + funnel.cool + funnel.kept,
    kept: funnel.kept,
    dup: funnel.dup,
    cool_drop: funnel.cool,
    hr: ((clock - Date.UTC(2026, 11, 10, 12)) / 3600000).toFixed(1),
    rss: rss(),
    before,
  };
}

console.log('起始 RSS：' + MB(rss()) + '（node 空跑约 40MB 级别）\n');
console.log('运行时长  已抓条数  上屏    recent   cool    速窗   RSS');
console.log('---------  --------  ------  -------  ------  -----  -------');

runtime.danmakuCfg.cooldown = 5;      // 开冷却，让 cool 表真的被用起来
runtime.danmakuCfg.scope = 'all';
runtime.active = true;

const marks = [];
// 每 10 万条打一个点，共 40 万条 ≈ 3.7 小时（30 条/秒）
for (let i = 0; i < 4; i++) {
  const r = feed(100000, '');
  marks.push(r);
  console.log(
    `${r.hr.padStart(5)} 小时  ${String(r.seen).padStart(8)}  ${String(r.kept).padStart(6)}  ` +
    `${String(r.recent).padStart(7)}  ${String(r.cool).padStart(6)}  ${String(r.rateWindow).padStart(5)}  ${MB(r.rss).padStart(8)}`
  );
}

// 再模拟 1 小时"完全没人说话"，看表会不会自己清空（留着旧 key 也会白占内存）
const idleStart = runtime.recent.size + runtime.cool.size;
clock += 3600 * 1000;
pushText('u1', '一小时后的第一条');
console.log('\n静默 1 小时后推送一条：recent=' + runtime.recent.size + '  cool=' + runtime.cool.size +
  `（静默前合计 ${idleStart}）`);
console.log('  cool 表 500 条以内不触发清理，所以会留一点 —— 这是固定上限，不是泄漏');

// 报表：增长是否随时间线性
const first = marks[0], last = marks[marks.length - 1];
console.log('\n第 1 个点 → 最后 1 个点：');
console.log('  窗口表合计：' + (first.recent + first.cool) + ' → ' + (last.recent + last.cool));
console.log('  RSS：' + MB(first.rss) + ' → ' + MB(last.rss));

// 断言：窗口表不能随时长增长（允许首轮爬升后稳定），RSS 不能翻倍
const growth = (last.recent + last.cool) - (first.recent + first.cool);
const rssGrowth = last.rss - first.rss;
let bad = 0;
if (growth > 0.5 * Math.max(first.recent + first.cool, 1) + 500) { console.log('  ✗ 窗口表仍在随时间增长'); bad++; }
else console.log('  ✓ 窗口表没有随时间增长');
if (rssGrowth > 80 * 1048576) { console.log('  ✗ RSS 增长超过 80MB，像有泄漏'); bad++; }
else console.log('  ✓ RSS 增长在噪声范围内');

// 收尾：还原被劫持的 fs / Date（临时目录由 exit 钩子删除）
fs.appendFileSync = realAppend;
Date.now = realNow;

process.exitCode = bad ? 1 : 0;
console.log(bad ? '\n有 ' + bad + ' 项不通过' : '\n全部通过');
