<#
  带 WebView2 调试端口（9223）启动「短剧播放器」。

  为什么需要它：短剧播放器的弹幕由 Wails 绑定 window.go.app.App.Danmaku 提供，
  采集端只能通过 WebView2 的 CDP 调试端口 9223 连进去调用，所以播放器必须带
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223 启动。

  行为：
    1. 9223 已在线 → 直接提示，不重复启动
    2. 播放器已在运行但没开调试端口 → 询问后重启（会关掉当前播放器）
    3. 找到 exe（优先 runtime\drama-player.json 里记的路径，其次桌面搜索）→ 带环境变量启动
#>

param(
  [switch]$Restart,   # 播放器已运行但没调试端口时，直接重启不询问
  [switch]$Force      # 跳过 9223 在线检查，强制再启动一次
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'runtime'
$pointerFile = Join-Path $runtime 'drama-player.json'
$port = 9223

function Test-DebugPort {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 2
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Find-PlayerExe {
  # 1) 上次记住的路径
  if (Test-Path -LiteralPath $pointerFile) {
    try {
      $p = (Get-Content -LiteralPath $pointerFile -Raw -Encoding UTF8 | ConvertFrom-Json).exe
      if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    } catch {}
  }
  # 2) 桌面常见位置：guo-v* 目录，或桌面根目录
  $cands = @()
  $desk = [Environment]::GetFolderPath('Desktop')
  if ($desk -and (Test-Path -LiteralPath $desk)) {
    $cands += Get-ChildItem -LiteralPath $desk -Recurse -Depth 2 -Filter '短剧播放器.exe' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
  }
  if ($cands.Count -gt 0) {
    # 按文件最后修改时间取最新的一份（原来按路径字符串长度排，多个候选时会选错）
    $best = $cands |
      ForEach-Object { Get-Item -LiteralPath $_ -ErrorAction SilentlyContinue } |
      Where-Object { $_ } |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
    if ($best) { return $best.FullName }
    return [string]$cands[0]
  }
  return $null
}

function Save-Pointer($exe) {
  try {
    if (-not (Test-Path -LiteralPath $runtime)) { New-Item -ItemType Directory -Force -Path $runtime | Out-Null }
    @{ exe = $exe } | ConvertTo-Json -Compress | Set-Content -LiteralPath $pointerFile -Encoding UTF8
  } catch {}
}

function Stop-Player {
  Get-Process -Name '短剧播放器' -ErrorAction SilentlyContinue | ForEach-Object {
    try { taskkill /PID $_.Id /T /F | Out-Null } catch {}
  }
  Start-Sleep -Milliseconds 800
}

function Start-Player($exe) {
  # 当前进程带上环境变量，子进程会继承；同时写进用户级，之后从别的入口启动也生效
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$port"
  try { [Environment]::SetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', "--remote-debugging-port=$port", 'User') } catch {}
  # 必须像用户双击那样拉起（explorer 外壳）：直接 Start-Process / spawn 的子进程会随父进程结束
  # 被 WebView2 连带回收（ProcessFailed），9223 跟着掉线，见 CHANGELOG 第三十五节 0.1
  Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$exe`"" | Out-Null
}

Write-Host '=================================================='
Write-Host '  短剧播放器（带调试端口 9223）'
Write-Host '=================================================='
Write-Host ''

if (-not $Force -and (Test-DebugPort)) {
  Write-Host "[OK] 调试端口 $port 已在线，播放器已经在跑了，不用重复启动。"
  Write-Host '     直接看播放器窗口就行。'
  Start-Sleep -Seconds 2
  exit 0
}

$exe = Find-PlayerExe
if (-not $exe) {
  Write-Host '[错误] 没找到 短剧播放器.exe。'
  Write-Host '       请把它放到桌面（或其子文件夹）后重试，'
  Write-Host '       或手工在 runtime\drama-player.json 写入 {"exe":"完整路径"}。'
  Write-Host ''
  Read-Host '按回车退出'
  exit 1
}
Save-Pointer $exe
Write-Host "播放器路径：$exe"

$running = Get-Process -Name '短剧播放器' -ErrorAction SilentlyContinue
if ($running) {
  Write-Host ''
  Write-Host '[提示] 检测到播放器正在运行，但没有开调试端口（9223）。'
  Write-Host '       需要关闭当前播放器再重新启动，采集端才能连上。'
  if (-not $Restart) {
    $ans = Read-Host '       现在重启吗？输入 y 回车确认，其他键取消'
    if ($ans -notmatch '^[yY]$') {
      Write-Host '已取消。你可以自己关掉播放器后再双击本脚本。'
      Start-Sleep -Seconds 2
      exit 0
    }
  }
  Stop-Player
}

Write-Host ''
Write-Host '正在启动播放器（带调试端口）……'
Start-Player $exe

$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-DebugPort) { $ok = $true; break }
}
Write-Host ''
if ($ok) {
  Write-Host "[OK] 已启动，调试端口 $port 在线。"
  Write-Host '     现在可以双击 控制中心.bat，在「弹幕来源」里选「短剧播放器」了。'
} else {
  Write-Host '[警告] 播放器已启动，但调试端口 9223 没起来。'
  Write-Host '       确认没有别的程序占用 9223，或重启一次播放器再试。'
}
Start-Sleep -Seconds 2
exit 0
