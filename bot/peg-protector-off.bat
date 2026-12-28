@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem Peg protector OFF: vUSDT and vUSDC always count 1:1, however far apart, so the bot keeps looping them back
rem toward 1:1, even if one bridge has failed. Every loop still has to pay. Takes effect at the next pool scan
rem (about a minute). No restart needed. peg-protector-on.bat turns it back on.
cd /d "%~dp0"
if not exist data mkdir data
echo peg protector turned off %date% %time% > data\PEG-PROTECTOR-OFF
echo Peg protector is OFF. vUSDT/vUSDC always count 1:1, however far apart.
pause
