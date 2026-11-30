@echo off
rem Start the bot automatically every time you log in to Windows (after a restart, too).
rem Run this once. To undo: remove-autostart.bat
rem Tries three ways, from most to least capable; the 2nd and 3rd need no admin rights.
cd /d "%~dp0"
schtasks /delete /tn "Koin-chart bot" /f >nul 2>&1
schtasks /create /tn "A Few Pools bot" /tr "\"%~dp0start-bot.bat\"" /sc onlogon /rl limited /f >nul 2>&1
if not errorlevel 1 (
  echo Done. The bot will start by itself when you log in ^(scheduled task^).
  goto :end
)
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "A Few Pools bot" /t REG_SZ /d "cmd /c start \"A Few Pools bot\" /min \"%~dp0start-bot.bat\"" /f >nul 2>&1
if not errorlevel 1 (
  echo Done. The bot will start by itself when you log in ^(your Windows startup list^).
  goto :end
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\A Few Pools bot.lnk'); $s.TargetPath='%~dp0start-bot.bat'; $s.WorkingDirectory='%~dp0'; $s.WindowStyle=7; $s.Save()" >nul 2>&1
if not errorlevel 1 (
  echo Done. The bot will start by itself when you log in ^(Startup folder shortcut^).
  goto :end
)
echo Windows blocked all three ways. Security software may be blocking startup changes.
echo Right-click PowerShell, choose Run as administrator, then run install-autostart.bat again.
:end
pause
