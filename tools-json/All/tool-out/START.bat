@echo off
rem No-AI mode: only the Node server is started (no Ollama).
cd /d "%~dp0"
start /min cmd /c "node server.js"
timeout /t 2 /nobreak >nul
start http://localhost:4000
echo Press Enter to stop...
pause >nul
taskkill /f /im node.exe >nul 2>&1
