@echo off
rem Type check and build the web UI into frontend\dist.
setlocal
cd /d "%~dp0..\..\frontend" || exit /b 1
if not exist node_modules (
  call npm ci || goto :fail
)
call npm run typecheck || goto :fail
call npm run build || goto :fail
echo Build complete: frontend\dist
exit /b 0
:fail
echo Build failed.
pause
exit /b 1
