@echo off
rem No-AI mode: only installs the Node packages (no Ollama).
cd /d "%~dp0"
if not exist .env if exist .env.example copy .env.example .env >nul
call npm install
echo SETUP DONE - Run START.bat to launch
pause
