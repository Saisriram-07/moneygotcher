@echo off
REM Start Money Gotcher server in a Windows-friendly way using a PowerShell process with ExecutionPolicy Bypass
SETLOCAL
cd /d "%~dp0"
echo Starting Money Gotcher server (node server.js)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -NoNewWindow node -ArgumentList 'server.js'"
ENDLOCAL
