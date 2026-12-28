@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem Take some tokens out of the bot to your own wallet (the key never leaves this folder).
rem   withdraw-bot.bat <token> <amount|all> <your wallet address>      e.g.  withdraw-bot.bat UP 100 1AbC...
rem   add --dry at the end to only show what it would send
rem Token: KOIN, VHP, vETH, vUSDT, vUSDC, UP, RLE, DRUGS, KOINDX or MK. Close the bot window first.
rem It asks you to type the first 6 and last 6 characters of the address before it sends.
cd /d "%~dp0"
node src\withdraw.js %*
pause
