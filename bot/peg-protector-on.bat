@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
rem Peg protector ON (the default): vUSDT and vUSDC count 1:1 only while they stay within the band (default 10%).
rem Takes effect at once for the next trade. No restart needed.
cd /d "%~dp0"
if exist data\PEG-PROTECTOR-OFF del data\PEG-PROTECTOR-OFF
if exist data\PEG-PROTECTOR-ON del data\PEG-PROTECTOR-ON
echo Peg protector is ON. vUSDT/vUSDC count 1:1 only while they are within the band.
pause
