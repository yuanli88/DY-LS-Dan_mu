'use strict';

// 一键退出用的进程清理。
// 原则：只杀本项目自己拉起来的进程，按命令行特征精确匹配，不按进程名一刀切。
// 抓弹幕浏览器用的是独立 user-data-dir（edge-profile-<port>），面板浏览器用的是 ui-profile，
// 两者命令行不同，所以这里不会误杀用户自己开的 Edge。
//
// PowerShell 查询脚本里也带着同样的特征串，必须用 $PID 排除查询进程自己。

const { spawnSync } = require('child_process');
const path = require('path');
const cfg = require('./config');

function queryPids(marker, nameFilter) {
  const ps = `$m=${JSON.stringify(marker)}; Get-CimInstance Win32_Process -Filter ${JSON.stringify(nameFilter)} | `
    + `Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($m) } | `
    + `ForEach-Object { $_.ProcessId }`;
  try {
    const r = spawnSync(cfg.PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    });
    if (r.error || r.status !== 0) return [];
    return String(r.stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number);
  } catch {
    return [];
  }
}

function killTree(pids, label) {
  // 自测实例用 DANMAKU_NO_KILL=1 跑，验证流程但不碰真实服务
  if (process.env.DANMAKU_NO_KILL === '1') {
    console.log(`[自测] 跳过关闭${label}（${pids.length} 个进程）`);
    return 0;
  }
  let n = 0;
  for (const pid of pids) {
    if (!pid || pid === process.pid) continue;
    try {
      const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore', timeout: 5000,
      });
      if (!r.error && (r.status === 0 || r.status === 1)) n++;
    } catch {}
  }
  if (n) console.log(`已关闭${label}（${n} 个进程）`);
  return n;
}

// 兜底强杀：CDP 优雅关闭失败时用。marker 用配置目录名，不含端口以外的路径差异。
function closeBrowser() {
  const marker = path.basename(cfg.PROFILE);
  return killTree(queryPids(marker, "Name='msedge.exe' OR Name='chrome.exe'"), '抓弹幕浏览器');
}

// 上一轮服务遗留的弹幕窗（本轮 runtime.overlay 里没有句柄，stopOverlay 管不到）
function closeOrphanOverlay() {
  return killTree(queryPids(cfg.OVERLAY_SCRIPT, "Name='powershell.exe'"), '遗留弹幕窗');
}

module.exports = { closeBrowser, closeOrphanOverlay };
