@echo off
schtasks /delete /tn "A Few Pools bot" /f >nul 2>&1
schtasks /delete /tn "Koin-chart bot" /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "A Few Pools bot" /f >nul 2>&1
powershell -NoProfile -Command "Remove-Item -ErrorAction SilentlyContinue ([Environment]::GetFolderPath('Startup')+'\A Few Pools bot.lnk')"
echo Autostart removed.
pause
