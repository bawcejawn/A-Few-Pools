@echo off
rem Verified update: installs ONE specific commit, only if its SHA-256 matches the value you paste in.
rem Usage: update-bot.bat <40-character commit id> <64-character sha256> [--downgrade]
rem It refuses code older than the version installed now, unless --downgrade is added at the end.
rem update-bot.bat --rollback puts back the version from before the last update (kept in data\previous-install; no download, no version checks).
rem Never touches bot.key, config.json, *.key files, data or backups. Stop the bot first.
cd /d "%~dp0"
if /i "%~1"=="--rollback" (node src\update.js --rollback) else if "%~3"=="" (node src\update.js %1 %2) else if /i "%~3"=="--downgrade" (node src\update.js %1 %2 --downgrade) else (node src\update.js %1 %2 unknown-option)
pause
