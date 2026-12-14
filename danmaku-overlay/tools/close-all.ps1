# 一键关闭弹幕叠加的所有服务（兜底脚本）
# 优先走服务端接口让它正常退出；接口连不上（比如服务卡死）时再按命令行特征强杀。
# 只匹配带本项目调试端口 + 项目路径的浏览器，不碰用户自己开的 Edge。
$ErrorActionPreference = 'SilentlyContinue'

try {
  Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/shutdown-all' -Method Post -TimeoutSec 3 -UseBasicParsing | Out-Null
  Start-Sleep -Milliseconds 2200
} catch {}

function Stop-ByMarker([string]$marker, [string]$nameFilter, [string]$label) {
  $procs = @(Get-CimInstance Win32_Process -Filter $nameFilter |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($marker) })
  foreach ($p in $procs) {
    taskkill /PID $p.ProcessId /T /F | Out-Null
  }
  if ($procs.Count -gt 0) {
    Write-Host "已关闭$label（$($procs.Count) 个进程）"
  }
}

$browsers = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" |
  Where-Object {
    $_.ProcessId -ne $PID -and $_.CommandLine -and
    $_.CommandLine.Contains('--remote-debugging-port=') -and
    $_.CommandLine.Contains('danmaku-overlay')
  })
foreach ($p in $browsers) {
  taskkill /PID $p.ProcessId /T /F | Out-Null
}
if ($browsers.Count -gt 0) {
  Write-Host "已关闭抓弹幕浏览器（$($browsers.Count) 个进程）"
}

Stop-ByMarker 'danmaku-dib.ps1' "Name='powershell.exe'" '弹幕窗'

$conns = @(Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue)
if ($conns.Count -gt 0) {
  foreach ($procId in ($conns.OwningProcess | Select-Object -Unique)) {
    if ($procId -ne $PID) {
      taskkill /PID $procId /T /F | Out-Null
    }
  }
  Write-Host '已关闭控制端服务'
}

Write-Host '完成。'
