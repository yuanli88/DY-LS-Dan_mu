@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 一键关闭弹幕叠加

echo 正在关闭弹幕叠加的所有服务...
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0danmaku-overlay\tools\close-all.ps1"
echo.
timeout /t 2 >nul
