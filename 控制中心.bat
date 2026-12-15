@echo off
setlocal
cd /d "%~dp0danmaku-overlay"
title 弹幕控制中心

rem 用官方 Node（已入系统 PATH）；兜底补 WorkBuddy 自带的
set "PATH=C:\Users\001\nodejs;%PATH%"
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do if exist "%%~D\node.exe" set "PATH=%%~D;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 找不到 node 命令。先确认 Node.js 装好了。
  pause
  exit /b 1
)

if not exist "app\server.js" goto nofiles
if not exist "app\control.html" goto nofiles

rem 已经在跑就不重复起服务，直接开控制网页
netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if not errorlevel 1 goto openui

rem 后台启动控制端，日志写到 runtime\server.log。
rem 交给 start-bg.vbs 起：它用 ShellExecute 的 SW_HIDE 给 node 一个「有控制台、但窗口
rem 不可见」的环境，本窗口才能立刻关掉。两个都不能用的方式：
rem   start /B      —— 和本窗口共用控制台，node 活着窗口就关不掉（关了会杀掉 node）
rem   完全没有控制台 —— 弹幕窗的 powershell 会以代码 5 静默退出（见 CHANGELOG 第二十节）
if not exist "runtime" mkdir "runtime"
set "HIDDEN=0"
if exist "%~dp0start-bg.vbs" (
  wscript //nologo "%~dp0start-bg.vbs" "%CD%"
  if not errorlevel 1 set "HIDDEN=1"
)
if "%HIDDEN%"=="1" goto waitloop
rem 没有隐藏启动器（VBS 丢了、wscript 被拦），直接退回共用本窗口的老办法
start "dyget-server" /B cmd /c "node app\server.js --ui > runtime\server.log 2>&1"
goto waitloop

rem 等控制端起来（最多约 15 秒），轮询端口
rem tries 不预设：set /a 对未定义的变量按 0 算，第一轮就是 1
:waitloop
set /a tries+=1
netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if not errorlevel 1 goto openui
if %tries% geq 30 goto retry
ping -n 1 127.0.0.1 >nul
goto waitloop

:retry
rem 隐藏启动没成（node 还是没起来），退回共用控制台的老办法：
rem 功能优先，代价是本窗口会一直留着
if "%HIDDEN%"=="1" if not defined RETRIED (
  echo [提示] 隐藏启动没成功，改用共用本窗口的方式重试一次。
  set "RETRIED=1"
  set "HIDDEN=0"
  set /a tries=0
  start "dyget-server" /B cmd /c "node app\server.js --ui > runtime\server.log 2>&1"
  goto waitloop
)

:failed
echo [错误] 控制端没起来，看日志：runtime\server.log
pause
exit /b 1

:openui
rem 优先 Edge app 模式开独立小窗；独立配置目录，不跟抓弹幕的浏览器混
rem URL 带 ?auto=1：control.html 加载后自动调一次 /api/open-browser，
rem 顺手把抖音也打开（等效于点一下面板里的「打开抖音」），少一步操作
set "EDGE="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined EDGE if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if defined EDGE (
  rem 用户数据目录必须给绝对路径：给相对路径时 Edge 解析不出来，会弹
  rem "无法读取和写入其数据目录"，或者干脆忽略这个开关挂到已有会话上。
  rem 先用 %~dp0 拼出绝对路径并建好目录（上一版写的是 ..\ui-profile）。
  rem 注意别在这里用 set 变量 —— 括号块是整块先展开，%UIDIR% 会拿到空值
  if not exist "%~dp0ui-profile" mkdir "%~dp0ui-profile"
  start "" "%EDGE%" --app=http://127.0.0.1:8787/?auto=1 --user-data-dir="%~dp0ui-profile" --no-first-run --no-default-browser-check
) else (
  start "" "http://127.0.0.1:8787/?auto=1"
)

rem bat 到此结束，窗口关闭；Node 在后台继续跑
exit /b 0

:nofiles
echo [错误] 缺文件：app\server.js 或 app\control.html 不在本目录下。
echo        确认 danmaku-overlay\app 文件夹存在。
echo.
pause
exit /b 1
