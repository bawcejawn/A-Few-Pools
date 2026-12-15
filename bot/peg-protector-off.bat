@echo off
rem Peg protector OFF (the default): vUSDT and vUSDC always count 1:1, however far apart, so the bot keeps
rem looping them back toward 1:1. Every loop still has to pay. Takes effect at the next pool scan (about a minute). No restart needed.
cd /d "%~dp0"
if exist data\PEG-PROTECTOR-ON del data\PEG-PROTECTOR-ON
echo Peg protector is OFF. vUSDT/vUSDC always count 1:1.
pause
