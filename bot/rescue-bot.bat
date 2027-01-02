@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem EMERGENCY ONLY: moves everything from the bot to a NEW wallet address you control (if bot.key may be stolen).
rem   rescue-bot.bat <new address>           move everything now
rem   rescue-bot.bat <new address> --watch   then keep sending KOIN as mana comes back (Ctrl+C stops)
rem   rescue-bot.bat <new address> --dry     only show what it would send
rem Close the bot window first. It asks you to type the first 6 and last 6 characters of the address before it sends.
cd /d "%~dp0"
node src\rescue.js %*
pause
