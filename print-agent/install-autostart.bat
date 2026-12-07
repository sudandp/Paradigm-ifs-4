@echo off
REM ---------------------------------------------------------------------------
REM  Paradigm ID card print agent - start automatically when the server boots.
REM  Right-click this file > "Run as administrator" (once).
REM
REM  Creates a Windows scheduled task that runs run-agent.bat at startup as the
REM  SYSTEM account (no login needed, survives reboots and log-offs) and starts
REM  it now. run-agent.bat restarts the agent if it ever stops.
REM ---------------------------------------------------------------------------
setlocal
set "TASK=Paradigm ID Card Print Agent"
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Please right-click install-autostart.bat and choose "Run as administrator".
  echo.
  pause
  exit /b 1
)

if not exist "%~dp0config.json" (
  echo config.json is missing in %~dp0
  pause
  exit /b 1
)

REM Stop any existing agent processes before recreating the task
taskkill /f /fi "WINDOWTITLE eq Paradigm Print Agent*" >nul 2>&1
wmic process where "CommandLine like '%%run-agent.bat%%'" call terminate >nul 2>&1
wmic process where "CommandLine like '%%agent.mjs%%'" call terminate >nul 2>&1

schtasks /delete /tn "%TASK%" /f >nul 2>&1

REM Register task with:
REM  - ExecutionTimeLimit = 0 (never auto-kill after 72 hours)
REM  - Startup trigger + 5-minute watchdog trigger (MultipleInstances=IgnoreNew)
REM  - Automatic restart on failure
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$action = New-ScheduledTaskAction -Execute '%~dp0run-agent.bat' -WorkingDirectory '%~dp0';" ^
  "$tBoot = New-ScheduledTaskTrigger -AtStartup;" ^
  "$tWatch = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5);" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1);" ^
  "$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest;" ^
  "Register-ScheduledTask -TaskName '%TASK%' -Action $action -Trigger @($tBoot, $tWatch) -Settings $settings -Principal $principal -Force | Out-Null"
if errorlevel 1 (
  echo Could not create the scheduled task.
  pause
  exit /b 1
)

schtasks /run /tn "%TASK%"
echo.
echo  Installed. The print agent now starts at boot and auto-recovers within 5 minutes if it ever stops.
echo  Log file: %~dp0agent.log
echo  To check the printer:   node agent.mjs --status
echo  To remove auto-start:   uninstall-autostart.bat (as administrator)
echo.
pause
