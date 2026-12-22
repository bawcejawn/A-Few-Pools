@echo off
setlocal & set "NoDefaultCurrentDirectoryInExePath=1"
schtasks /delete /tn "A Few Pools bot" /f >nul 2>&1
schtasks /delete /tn "Koin-chart bot" /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "A Few Pools bot" /f >nul 2>&1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "Remove-Item -ErrorAction SilentlyContinue ([Environment]::GetFolderPath('Startup')+'\A Few Pools bot.lnk')"
echo Autostart removed.
pause
