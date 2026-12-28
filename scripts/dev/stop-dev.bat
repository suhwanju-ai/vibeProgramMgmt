@echo off
rem Stops the dev database only. Close the backend and frontend windows yourself.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\..\deploy\dev-db.ps1" stop
exit /b %ERRORLEVEL%
