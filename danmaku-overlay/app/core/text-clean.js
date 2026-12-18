'use strict';

// 弹幕文本清洗：去掉表情占位符和渲染字体会显示成「口口口口」的缺字字符。
//
// 两个来源共用这一层（collector.js 的 pushText、collector-drama.js 的 pushDramaItem）：
//   1) 抖音直播弹幕的 content 里，表情只是 `[捂脸]`、`[流泪]` 这种文本占位符，协议不带图片；
//      短剧弹幕文本里也会出现同类占位符。整段删掉占位符本身，保留其余文字。
//   2) 渲染端 DibOverlay.cs 用 GDI+ 画 "Microsoft YaHei" Bold（msyhbd.ttc），
//      字体 cmap 里没有的码点（emoji 等）会画成空心方框，看起来就是「口口口口」。
//      这里直接读字体文件的 cmap 判断有没有字形，没有的字符删掉，避免上屏变方框。
//
// 清洗后为空 = 整条都是表情/缺字，调用方直接丢弃整条弹幕。

const fs = require('fs');
const path = require('path');

// 与 DibOverlay.cs 的字体保持一致：Font("Microsoft YaHei", ..., Bold)
const FONT_CANDIDATES = [
  path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'msyhbd.ttc'),
  path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'msyh.ttc'),
];

// 表情占位符：方括号 + 1~8 个非空白字符，例如 [捂脸] [流泪] [666] [kisskiss] [不失礼貌的微笑]
const PLACEHOLDER_RE = /\[[^\[\]\s]{1,8}\]/g;

// 兜底：读不到字体文件时，按已知的 emoji / 变体选择符 / 零宽字符区间剔除
function fallbackHasGlyph(cp) {
  if (cp < 0x80) return true;
  if (cp > 0xFFFF) return false;                        // 补充平面基本都是 emoji
  if (cp >= 0xFE00 && cp <= 0xFE0F) return false;       // 变体选择符
  if (cp >= 0x200B && cp <= 0x200F) return false;       // 零宽
  if (cp === 0xFEFF) return false;
  if (cp >= 0x2600 && cp <= 0x27BF) return false;       // 杂项符号 / 丁巴符号（字体大多没有）
  if (cp >= 0x1F000 && cp <= 0x1FAFF) return false;
  return true;
}

// 从 TTC/TTF 的 cmap 表里解析出「有字形的码点区间」，合并成升序 [start, end] 数组
function parseCmapRanges(buf) {
  let off = 0;
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'ttcf') off = buf.readUInt32BE(12);
  const numTables = buf.readUInt16BE(off + 4);
  let cmapOff = 0;
  for (let i = 0; i < numTables; i++) {
    const p = off + 12 + i * 16;
    if (p + 4 > buf.length) break;
    if (buf.toString('ascii', p, p + 4) === 'cmap') { cmapOff = buf.readUInt32BE(p + 8); break; }
  }
  if (!cmapOff) return null;
  const n = buf.readUInt16BE(cmapOff + 2);
  let fmt12 = 0, fmt4 = 0;
  for (let i = 0; i < n; i++) {
    const p = cmapOff + 4 + i * 8;
    const plat = buf.readUInt16BE(p);
    const sub = cmapOff + buf.readUInt32BE(p + 4);
    const fmt = buf.readUInt16BE(sub);
    if (fmt === 12 && (plat === 3 || plat === 0)) fmt12 = sub;
    else if (fmt === 4 && (plat === 3 || plat === 0)) fmt4 = sub;
  }
  const out = [];
  if (fmt12) {
    const ng = buf.readUInt32BE(fmt12 + 12);
    for (let i = 0; i < ng; i++) {
      const g = fmt12 + 16 + i * 12;
      out.push([buf.readUInt32BE(g), buf.readUInt32BE(g + 4)]);
    }
  } else if (fmt4) {
    const segX2 = buf.readUInt16BE(fmt4 + 6);
    const endO = fmt4 + 14;
    const startO = endO + segX2 + 2;
    for (let i = 0; i < segX2 / 2; i++) {
      const s = buf.readUInt16BE(startO + i * 2);
      const e = buf.readUInt16BE(endO + i * 2);
      if (s === 0xFFFF) break;
      out.push([s, e]);
    }
  }
  if (!out.length) return null;
  out.sort((a, b) => a[0] - b[0]);
  // 合并相邻/重叠区间
  const merged = [out[0].slice()];
  for (let i = 1; i < out.length; i++) {
    const last = merged[merged.length - 1];
    if (out[i][0] <= last[1] + 1) last[1] = Math.max(last[1], out[i][1]);
    else merged.push(out[i].slice());
  }
  return merged;
}

let ranges = null;
let hasFont = false;
try {
  for (const f of FONT_CANDIDATES) {
    if (!fs.existsSync(f)) continue;
    const r = parseCmapRanges(fs.readFileSync(f));
    if (r) { ranges = r; hasFont = true; break; }
  }
} catch {
  ranges = null;
}

function hasGlyph(cp) {
  if (cp < 0x80) return true;          // ASCII 一定有
  if (!hasFont || !ranges) return fallbackHasGlyph(cp);
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (cp < r[0]) hi = mid - 1;
    else if (cp > r[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// 清洗一条弹幕文本；返回清洗后的文本（可能为空串，空 = 整条丢弃）
function cleanText(text) {
  let s = String(text == null ? '' : text);
  if (!s) return '';
  // 1) 删表情占位符
  s = s.replace(PLACEHOLDER_RE, '');
  // 2) 删渲染字体没有字形的字符（按码点遍历，代理对也要正确处理）
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 0x20 || cp === 0x7F) { out += ' '; continue; }  // 控制字符按空白处理
    if (!hasGlyph(cp)) continue;
    out += ch;
  }
  // 3) 收尾：压缩空白、去首尾
  return out.replace(/\s+/g, ' ').trim();
}

module.exports = { cleanText, hasGlyph, PLACEHOLDER_RE, hasFont };
