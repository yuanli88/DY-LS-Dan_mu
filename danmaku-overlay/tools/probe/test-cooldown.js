'use strict';

// 上屏冷却的时序验证。不是单测框架，就是按时间真的 sleep，把 pushText 走一遍，
// 看漏斗计数对不对。用法：node tools/probe/test-cooldown.js
// 运行时数据写到系统临时目录，不碰正在跑的控制端用的文件；退出时自动删除

const fs = require('fs');
const os = require('os');
const path = require('path');

// 用系统临时目录（而不是项目内的 runtime/），跑完不留垃圾
const TMP_RUNTIME = path.join(os.tmpdir(), 'danmaku-cooldown-test-' + process.pid);
process.argv.push('--runtime', TMP_RUNTIME);
process.on('exit', () => { try { fs.rmSync(TMP_RUNTIME, { recursive: true, force: true }); } catch {} });
const ROOT = path.join(__dirname, '..', '..', 'app');
const { runtime, funnel, saveDanmakuCfg } = require(path.join(ROOT, 'core', 'state'));
const collector = require(path.join(ROOT, 'core', 'collector'));
const cfg = require(path.join(ROOT, 'core', 'config'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = () => ({ dup: funnel.dup, cool: funnel.cool, kw: funnel.kw, kept: funnel.kept });
const reset = () => {
  funnel.dup = funnel.cool = funnel.kw = funnel.kept = 0;
  runtime.recent.clear();
  runtime.cool.clear();
  runtime.keywords = [];
};

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}  got=${got} want=${want}`);
}

async function main() {
  console.log('--- 1) 冷却 0：只保留 700ms 防补发');
  reset();
  runtime.danmakuCfg = { cooldown: 0, scope: 'user' };
  collector.pushText('A', '666');
  collector.pushText('A', '666');          // 700ms 内同人同句 → 重复
  collector.pushText('B', '666');          // 另一个人 → 该留下
  let s = snap();
  check('同人同句被防补发挡掉', s.dup, 1);
  check('另一个人同样的话留下', s.kept, 2);
  check('冷却没参与', s.cool, 0);

  console.log('--- 2) 冷却 2 秒 / 同一个人');
  reset();
  runtime.danmakuCfg = { cooldown: 2, scope: 'user' };
  collector.pushText('A', '哈哈哈哈');
  await sleep(900);
  collector.pushText('A', '哈哈哈哈');     // 900ms > 700ms，但没过冷却 → 冷却丢
  collector.pushText('B', '哈哈哈哈');     // 另一个人 → 留下
  s = snap();
  check('同人同句在冷却内被丢', s.cool, 1);
  check('另一个人不受影响', s.kept, 2);

  console.log('--- 3) 冷却 2 秒 / 所有人');
  reset();
  runtime.danmakuCfg = { cooldown: 2, scope: 'all' };
  collector.pushText('A', '主播好');
  await sleep(800);
  collector.pushText('B', '主播好');       // 换人了，但 scope=all → 冷却丢
  collector.pushText('C', '主播好呀');     // 意思差不多但不是同一句 → 留下
  s = snap();
  check('所有人说同一句只上一条', s.cool, 1);
  check('不同的话不受影响', s.kept, 2);

  console.log('--- 4) 冷却到期后可以再上屏');
  reset();
  runtime.danmakuCfg = { cooldown: 1, scope: 'all' };
  collector.pushText('A', '冲冲冲');
  await sleep(1200);
  collector.pushText('A', '冲冲冲');
  s = snap();
  check('过了冷却期重新放行', s.kept, 2);
  check('没有误杀', s.cool, 0);

  console.log('--- 5) 关键词先判：被关键词挡下的不占冷却名额');
  reset();
  runtime.danmakuCfg = { cooldown: 5, scope: 'all' };
  runtime.keywords = [{ k: '广告', hits: 0, last: '', lastAt: 0 }];
  collector.pushText('A', '这是广告');
  await sleep(800);
  collector.pushText('B', '这是广告');
  s = snap();
  check('两次都被关键词挡', s.kw, 2);
  check('冷却没吃掉关键词的命中', s.cool, 0);

  console.log('--- 6) 配置落盘 / 读回 / 越界夹紧');
  reset();
  runtime.danmakuCfg = { cooldown: 7, scope: 'all' };
  saveDanmakuCfg();
  const file = path.join(cfg.RUNTIME, 'danmaku-config.json');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('盘上是 7 秒 / all', `${onDisk.cooldown}/${onDisk.scope}`, '7/all');
  const back = cfg.loadDanmakuCfg();
  check('读回来一致', `${back.cooldown}/${back.scope}`, '7/all');
  check('上限夹紧（99 -> 30）', cfg.clampCooldown(99), 30);
  check('负数夹到 0', cfg.clampCooldown(-5), 0);
  check('乱码夹到 0', cfg.clampCooldown('abc'), 0);
  check('步进取整（2.6 -> 3）', cfg.clampCooldown(2.6), 3);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();
