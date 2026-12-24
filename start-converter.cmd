@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запуск AVCHD Deck (MTS / M2TS -> MP4) на http://127.0.0.1:3456 ...
start "" "http://127.0.0.1:3456"
call npx.cmd tsx server/index.ts
