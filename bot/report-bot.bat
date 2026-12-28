@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem How the bot has done: loops, profit, VHP, fees, and its wallet right now. Read-only, safe while the bot runs.
rem   report-bot.bat          one report
rem   report-bot.bat watch    refreshes every minute
cd /d "%~dp0"
if /i "%1"=="watch" (node src\report.js --watch) else (node src\report.js)
if /i not "%1"=="watch" pause
