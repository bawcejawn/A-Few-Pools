@echo off
schtasks /delete /tn "A Few Pools bot" /f
schtasks /delete /tn "Koin-chart bot" /f >nul 2>&1
pause
