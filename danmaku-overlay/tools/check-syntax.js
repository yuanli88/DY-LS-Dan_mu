'use strict';

// 全量 JS 语法检查：对 app/、tools/ 下所有 .js 跑一遍 node --check。
// 用法：node tools/check-syntax.js（或 npm run check）

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['app', 'tools'];

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(p);
  }
}

const files = [];
for (const d of DIRS) {
  const abs = path.join(ROOT, d);
  if (fs.existsSync(abs)) walk(abs, files);
}
files.sort();

let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad += 1;
    console.error(`FAIL ${path.relative(ROOT, f)}`);
    if (r.stderr) console.error(r.stderr.trim());
  }
}
if (bad) {
  console.error(`\n${bad} 个文件语法检查失败（共 ${files.length} 个）`);
  process.exit(1);
}
console.log(`OK ${files.length} 个 JS 文件语法检查通过`);
