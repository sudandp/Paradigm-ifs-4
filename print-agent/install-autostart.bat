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

REM Stop an agent that is already running from a command window
taskkill /f /fi "WINDOWTITLE eq Paradigm Print Agent*" >nul 2>&1

schtasks /delete /tn "%TASK%" /f >nul 2>&1
schtasks /create /tn "%TASK%" /tr "\"%~dp0run-agent.bat\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
if errorlevel 1 (
  echo Could not create the scheduled task.
  pause
  exit /b 1
)

schtasks /run /tn "%TASK%"
echo.
echo  Installed. The print agent now starts automatically when the server boots.
echo  Log file: %~dp0agent.log
echo  To check the printer:   node agent.mjs --status
echo  To remove auto-start:   uninstall-autostart.bat (as administrator)
echo.
pause
