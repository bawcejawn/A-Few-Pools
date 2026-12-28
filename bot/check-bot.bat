@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem Checks the bot setup on this PC. Add  apply  to fix the settings:  check-bot.bat apply
cd /d "%~dp0"
if /i "%1"=="apply" (node src\check-setup.js --apply) else (node src\check-setup.js)
pause
