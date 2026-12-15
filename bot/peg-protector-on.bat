@echo off
rem Peg protector ON: vUSDT and vUSDC count 1:1 only while they stay within the band (default 10%).
rem Takes effect at once for the next trade. No restart needed.
cd /d "%~dp0"
if not exist data mkdir data
echo peg protector turned on %date% %time% > data\PEG-PROTECTOR-ON
echo Peg protector is ON. vUSDT/vUSDC count 1:1 only while they are within the band.
pause
