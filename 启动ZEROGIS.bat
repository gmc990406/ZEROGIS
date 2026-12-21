@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-and-run.ps1" %*
if errorlevel 1 (
    echo.
    echo [ZEROGIS] 启动或初始化失败，请查看上方报错信息。
    pause
)
