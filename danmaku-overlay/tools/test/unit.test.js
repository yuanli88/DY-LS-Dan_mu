'use strict';

// 纯逻辑单元测试（node:test，零依赖）。运行：npm test 或 node --test tools/test/unit.test.js
//
// 只测不碰网络/浏览器的确定性逻辑：
//   parse-drama 的归一化与响应解析、config 的夹紧/档位、rooms 的输入归一、
//   protobuf 的基础遍历、http-utils.readBody 的 413/解析、api 的 Host/Origin 校验。
// 运行时数据指向系统临时目录，退出时删除，不碰生产 runtime/。

const os = require('os');
const path = require('path');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');

const TMP_RUNTIME = path.join(os.tmpdir(), 'danmaku-unit-test-' + process.pid);
process.argv.push('--runtime', TMP_RUNTIME);
process.on('exit', () => { try { fs.rmSync(TMP_RUNTIME, { recursive: true, force: true }); } catch {} });

const parse = require('../../app/core/parse-drama');
const textClean = require('../../app/core/text-clean');
const cfg = require('../../app/core/config');
const rooms = require('../../app/core/rooms');
const pb = require('../../app/core/protobuf');
const { readBody, json } = require('../../app/ui/http-utils');
const api = require('../../app/ui/api');

// 把若干 Buffer/字符串块包装成最小的 req（只需要 on('data')/on('end')/on('error')/resume()）
function fakeReq(chunks) {
  return Readable.from(chunks.map((c) => Buffer.from(c)));
}

test('parse-drama: normItem 归一化与丢弃', () => {
  const it = parse.normItem({ id: 7, userId: 9, text: '  hi   there ', timeMs: '120.6', likeCount: '3.4', liked: true, showDigg: false });
  assert.equal(it.id, '7');
  assert.equal(it.user, '9');
  assert.equal(it.text, 'hi there');
  assert.equal(it.timeMs, 121);
  assert.equal(it.likeCount, 3);
  assert.equal(it.liked, true);
  assert.equal(it.showDigg, false);
  assert.equal(it.showAddOne, false);
  assert.equal(parse.normItem({ text: '', timeMs: 1 }), null);
  assert.equal(parse.normItem({ text: 'x', timeMs: -1 }), null);
  assert.equal(parse.normItem({ text: 'x', timeMs: 'abc' }), null);
  assert.equal(parse.normItem(null), null);
});

test('parse-drama: parseDanmakuResponse 排序 / 跳过 / nextMs', () => {
  const r = parse.parseDanmakuResponse({
    items: [
      { id: 1, text: 'b', timeMs: 500 },
      { id: 2, text: '', timeMs: 1 },
      { id: 3, text: 'a', timeMs: '20' },
      { id: 4, text: 'c', timeMs: -5 },
    ],
    nextMs: '64000',
  });
  assert.equal(r.error, '');
  assert.equal(r.skipped, 2);
  assert.equal(r.nextMs, 64000);
  assert.deepEqual(r.items.map((x) => x.text), ['a', 'b']);
  assert.deepEqual(r.items.map((x) => x.timeMs), [20, 500]);

  assert.equal(parse.parseDanmakuResponse(null).error, '响应为空');
  assert.equal(parse.parseDanmakuResponse({ err: 'no-binding' }).error, 'no-binding');
  const empty = parse.parseDanmakuResponse({});
  assert.equal(empty.items.length, 0);
  assert.equal(empty.nextMs, 0);
});

test('parse-drama: parseSample 读真实样本', () => {
  const sample = JSON.parse(fs.readFileSync(path.join(cfg.ROOT, 'docs', 'samples', 'danmaku-sample.json'), 'utf8'));
  const r = parse.parseSample(sample);
  assert.equal(r.skipped, 0);
  assert.ok(r.items.length > 0);
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].timeMs <= r.items[i].timeMs);
});

test('text-clean: 删除表情占位符与缺字形字符，保留其余文字', () => {
  // 表情占位符：整段删掉，其余文字保留
  assert.equal(textClean.cleanText('没吸到血气急败坏[捂脸][捂脸][捂脸]'), '没吸到血气急败坏');
  assert.equal(textClean.cleanText('扎啤倒加我啊[发怒]'), '扎啤倒加我啊');
  assert.equal(textClean.cleanText('[比心][比心][比心]'), '');
  assert.equal(textClean.cleanText('哈哈哈[666]笑死'), '哈哈哈笑死');
  assert.equal(textClean.cleanText('a[不失礼貌的微笑]b'), 'ab');
  // 缺字形字符（emoji 等）删掉，文字保留
  assert.equal(textClean.cleanText('小跑跑擤鼻涕🤧🤧🤧'), '小跑跑擤鼻涕');
  assert.equal(textClean.cleanText('送出洋味涨价橙×99🍊🍊'), '送出洋味涨价橙×99');
  assert.equal(textClean.cleanText('纯绿🈶打手'), '纯绿打手');
  // 正常文字原样保留，空白收尾
  assert.equal(textClean.cleanText('普通弹幕'), '普通弹幕');
  assert.equal(textClean.cleanText('  hi   there  '), 'hi there');
  // 非表情的方括号（超长）不误删
  assert.equal(textClean.cleanText('[这个太长了不是表情]'), '[这个太长了不是表情]');
  // 空输入
  assert.equal(textClean.cleanText(''), '');
  assert.equal(textClean.cleanText(null), '');
  assert.equal(textClean.cleanText('   '), '');
  // 宿主字体有字形时，常用中文/符号能通过
  assert.equal(textClean.hasGlyph('中'.codePointAt(0)), true);
  assert.equal(textClean.hasGlyph('×'.codePointAt(0)), true);
});

test('config: 夹紧与档位', () => {
  assert.equal(cfg.clampCooldown(99), 30);
  assert.equal(cfg.clampCooldown(-5), 0);
  assert.equal(cfg.clampCooldown('abc'), 0);
  assert.equal(cfg.clampCooldown(2.6), 3);
  assert.equal(cfg.clampSpeed('abc'), null);
  assert.equal(cfg.clampSpeed(10), cfg.SPEED_MIN);
  assert.equal(cfg.clampSpeed(999), cfg.SPEED_MAX);
  assert.equal(cfg.clampOpacity(1.5), 1);
  assert.equal(cfg.clampOpacity(0.01), 0.2);
  assert.equal(cfg.clampOpacity(0.954), 0.95);

  assert.equal(cfg.parsePageCleanPreset('2'), 2);
  assert.equal(cfg.parsePageCleanPreset(3), 3);
  assert.equal(cfg.parsePageCleanPreset(4), null);
  assert.equal(cfg.parsePageCleanPreset('none'), null);
  assert.equal(cfg.parsePageCleanPreset(true), null);
  assert.equal(cfg.pageCleanPreset(9).preset, 1);          // 越界回退默认第 1 档
  assert.equal(cfg.pageCleanPreset(0).selectors.length, 0);

  const css = cfg.pageCleanCss(1, false);
  assert.ok(css.includes('#GiftEffectLayout'));
  assert.ok(css.includes('#RightBackgroundLayout')); // 第 1 档隐藏右侧边栏（聊天区/观众榜）
  assert.ok(!css.includes('body.xgplayer-fullscreen-parent'));
  assert.ok(cfg.pageCleanCss(1, true).startsWith('body.xgplayer-fullscreen-parent #GiftTrayLayout'));
  assert.equal(cfg.pageCleanCss(0, false), '');
  // 第 3 档也不隐藏控制条
  assert.ok(!cfg.pageCleanCss(3, false).split('\n').some((l) => l.trim() === '.douyin-player-controls,'));
  assert.equal(cfg.loadDramaCfg().earlyMs, 250);
});

test('rooms: parseInput 只认房间号与抖音链接', () => {
  assert.deepEqual(rooms.parseInput('123456'), { room: '123456', url: 'https://live.douyin.com/123456' });
  assert.deepEqual(rooms.parseInput('https://live.douyin.com/504448096643'), { room: '504448096643', url: 'https://live.douyin.com/504448096643' });
  assert.deepEqual(rooms.parseInput('www.douyin.com/follow/live/897866748433'), { room: '897866748433', url: 'https://live.douyin.com/897866748433' });
  assert.equal(rooms.parseInput('12345'), null);
  assert.equal(rooms.parseInput('https://evil.com/123456'), null);
  assert.equal(rooms.parseInput(''), null);
  assert.equal(rooms.parseInput('https://douyin.com.evil.com/123456'), null);
});

test('protobuf: pbVarint / pbFields 基础遍历', () => {
  assert.deepEqual(pb.pbVarint(Buffer.from([0x96, 0x01]), 0), [150, 2]);
  const f = pb.pbFields(Buffer.from([0x08, 0x01, 0x12, 0x02, 0x68, 0x69]));
  assert.equal(f.length, 2);
  assert.deepEqual(f[0], [1, 0, 1]);
  assert.equal(f[1][0], 2);
  assert.equal(String(f[1][2]), 'hi');
  assert.deepEqual(pb.decodeFrame(''), []);
});

test('http-utils: readBody 正常 / 坏 JSON / 超限 413', async () => {
  assert.deepEqual(await readBody(fakeReq(['{"a":1}'])), { a: 1 });
  assert.deepEqual(await readBody(fakeReq(['not json'])), {});
  assert.deepEqual(await readBody(fakeReq([])), {});

  await assert.rejects(
    readBody(fakeReq(['x'.repeat(5000)])),
    (e) => e.status === 413 && /4096/.test(e.message)
  );
  await assert.rejects(
    readBody(fakeReq(['12345']), 4),
    (e) => e.status === 413 && /4/.test(e.message)
  );
  // 多块累加也算超限，且只 reject 一次
  await assert.rejects(
    readBody(fakeReq(['abc', 'def', 'ghi']), 5),
    (e) => e.status === 413
  );
});

test('api: Host 校验', () => {
  const port = cfg.UI_PORT;
  const ok = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  for (const h of ok) assert.equal(api.hostAllowed(h), true, h);
  assert.equal(api.hostAllowed(`127.0.0.1:${port + 1}`), false);
  assert.equal(api.hostAllowed('evil.com'), false);
  assert.equal(api.hostAllowed(`evil.com:${port}`), false);
  assert.equal(api.hostAllowed(''), false);
  assert.equal(api.hostAllowed(undefined), false);
  assert.equal(api.hostAllowed('127.0.0.1.evil.com:' + port), false);
  // IPv6 在 Host 头里必须带方括号；不带端口按 80 算，不匹配 UI_PORT
  assert.equal(api.hostAllowed('[::1]'), false);
  assert.equal(api.hostAllowed('::1:' + port), false);
});

test('api: Origin 校验', () => {
  const port = cfg.UI_PORT;
  assert.equal(api.originAllowed(undefined), true);            // curl / 脚本无 Origin
  assert.equal(api.originAllowed(`http://127.0.0.1:${port}`), true);
  assert.equal(api.originAllowed(`http://localhost:${port}`), true);
  assert.equal(api.originAllowed('http://[::1]:' + port), true);
  assert.equal(api.originAllowed('https://evil.com'), false);
  assert.equal(api.originAllowed(`https://127.0.0.1:${port}`), false);
  assert.equal(api.originAllowed('http://127.0.0.1:' + (port + 1)), false);
  assert.equal(api.originAllowed('null'), false);
  assert.equal(api.originAllowed(''), false);
  assert.equal(api.originAllowed('not a url'), false);
});

test('http-utils: json 写响应头与 JSON 体', () => {
  const calls = [];
  const res = {
    writeHead(code, headers) { calls.push(['head', code, headers]); },
    end(body) { calls.push(['end', body]); },
  };
  json(res, 403, { ok: false, note: 'x' });
  assert.equal(calls[0][0], 'head');
  assert.equal(calls[0][1], 403);
  assert.equal(calls[0][2]['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(calls[1][1], JSON.stringify({ ok: false, note: 'x' }));
});
