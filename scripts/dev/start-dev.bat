@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dev.ps1" %*
set CODE=%ERRORLEVEL%
if not "%CODE%"=="0" pause
exit /b %CODE%
