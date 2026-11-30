@echo off
rem Update the bot and site files from GitHub. Keeps bot.key, config.json, pool-contract.key, data and backups.
rem Stop the bot first (close its window or stop-bot.bat).
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -Command "$z=\"$env:TEMP\kc.zip\"; $d=\"$env:TEMP\kc\"; Invoke-WebRequest https://github.com/bawcejawn/A-Few-Pools/archive/refs/heads/main.zip -OutFile $z; if (Test-Path $d) { Remove-Item $d -Recurse -Force }; Expand-Archive $z $d -Force; $src=(Get-ChildItem $d -Directory | Select-Object -First 1).FullName; robocopy $src (Get-Location).Path /E /XF bot.key config.json pool-contract.key /XD node_modules data backups /NFL /NDL /NJH /NJS /NP | Out-Null; Remove-Item $z,$d -Recurse -Force; Write-Host Updated."
cd bot
call npm install --no-audit --no-fund
echo Done. Start the bot again with start-bot.bat
pause
