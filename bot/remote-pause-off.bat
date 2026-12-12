@echo off
rem Remote pause OFF: signs the decision with pause.key and stores it on the alerts worker. The bot reads it within minutes.
cd /d "%~dp0"
node src\remote-pause.js off
pause
