<#
  弹幕覆盖层 —— 32 位 DIB + UpdateLayeredWindow（唯一的渲染方式）

  每帧要做的事就两件：
    一张内存位图清零 → 把 N 张预先渲染好的文字图块贴上去 → 一次 UpdateLayeredWindow

  文字排版、阴影模糊都只在"上屏那一刻"算一次，之后每帧只搬像素。

  原来是跟一版 WPF 的 danmaku.ps1 并列、在控制中心里切换的。那版在 90 条以上
  会掉到 60 帧、单核 87%，已经被这套取代并删掉（见项目记录第十六、十七节）。
#>

param(
  [int]$FontSize = 30,
  [double]$Speed = 180,
  [int]$MaxItems = 0,
  [double]$Opacity = 0.95,
  [int]$Margin = 48,
  [ValidateSet('full', 'half', 'quarter')][string]$Region = 'full',
  [string]$Feed = '',          # 弹幕 feed 路径；空 = 默认 runtime\danmaku.jsonl（抖音直播）。stats/config 取同一目录
  [switch]$Stats,
  [int]$DemoInterval = 900,
  [switch]$Demo
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Feed)) {
  $feed = [IO.Path]::GetFullPath((Join-Path $root 'runtime\danmaku.jsonl'))
} else {
  # 相对路径按项目根解析，绝对路径直接用
  $feed = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($Feed)) { $Feed } else { Join-Path $root $Feed }))
}
# 统计文件 / 配置文件跟 feed 同目录：隔离实例（--runtime runtime/test-xxx）时
# 不覆盖生产实例的 runtime\overlay-stats.json 和 runtime\overlay-config.json
$runtimeDir = Split-Path -Parent $feed
if ([string]::IsNullOrWhiteSpace($runtimeDir)) { $runtimeDir = Join-Path $root 'runtime' }
$statsFile = Join-Path $runtimeDir 'overlay-stats.json'
# 透明度不重启窗口：弹幕窗运行时轮询这个文件，控制中心改一下这里就跟着变
$cfgFile = Join-Path $runtimeDir 'overlay-config.json'


# 渲染器放在 .cs 里单独编译：源码带中文字面量和省略号，走 Add-Type 的字符串通道会被
# 系统代码页搅坏（实测报"常量中有换行符"）。文件形式 + UTF-8 BOM，编译器直接认。
Add-Type -Path (Join-Path $PSScriptRoot 'DibOverlay.cs') -ReferencedAssemblies 'System.Drawing'

[DibOverlay]::Run($FontSize, $Speed, $MaxItems, $Opacity, $Margin, $Region,
  [bool]$Demo, $DemoInterval, [bool]$Stats, $feed, $statsFile, $cfgFile)
