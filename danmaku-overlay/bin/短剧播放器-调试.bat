@echo off
setlocal
title Drama Player (debug port 9223)
rem Start the short-drama player with the WebView2 CDP debug port enabled (port 9223).
rem The port lets the danmaku collector attach via CDP. Pure ASCII on purpose:
rem cmd reads .bat files with the OEM code page. Real logic lives in the ps1.
if not exist "%~dp0..\tools\launch-drama-debug.ps1" (
  echo [ERROR] tools\launch-drama-debug.ps1 not found
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\tools\launch-drama-debug.ps1" %*
exit /b %ERRORLEVEL%
