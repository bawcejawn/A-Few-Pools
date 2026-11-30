@echo off
rem Start the bot automatically every time you log in to Windows (after a restart, too).
rem Run this once. To undo: remove-autostart.bat
cd /d "%~dp0"
schtasks /delete /tn "Koin-chart bot" /f >nul 2>&1
schtasks /create /tn "A Few Pools bot" /tr "\"%~dp0start-bot.bat\"" /sc onlogon /rl limited /f >nul 2>&1
if not errorlevel 1 (
  echo Done. The bot will start by itself when you log in.
  goto :end
)
rem Windows didn't allow a scheduled task (needs admin on some PCs): use your Startup folder instead.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\A Few Pools bot.lnk'); $s.TargetPath='%~dp0start-bot.bat'; $s.WorkingDirectory='%~dp0'; $s.WindowStyle=7; $s.Save()"
if errorlevel 1 (
  echo Could not set it up. Right-click PowerShell, choose Run as administrator, then run install-autostart.bat again.
) else (
  echo Done. The bot will start by itself when you log in ^(shortcut added to your Startup folder^).
)
:end
pause
