@echo off
REM Removes the auto-start task and stops the running print agent.
REM Right-click > "Run as administrator".
set "TASK=Paradigm ID Card Print Agent"
schtasks /end /tn "%TASK%" >nul 2>&1
schtasks /delete /tn "%TASK%" /f
REM stop the agent loop and node started by the task
wmic process where "CommandLine like '%%run-agent.bat%%'" call terminate >nul 2>&1
wmic process where "CommandLine like '%%agent.mjs%%'" call terminate >nul 2>&1
echo Auto-start removed.
pause
