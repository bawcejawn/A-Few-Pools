@echo off
rem Verified update: installs ONE specific commit, only if its SHA-256 matches the value you paste in.
rem Usage: update-bot.bat <40-character commit id> <64-character sha256>
rem Never touches bot.key, config.json, *.key files, data or backups. Stop the bot first.
cd /d "%~dp0"
node src\update.js %1 %2
pause
