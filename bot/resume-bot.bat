@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem Resume trading after stop-bot.bat
cd /d "%~dp0"
if exist STOP del STOP
echo Bot resumed.
pause
