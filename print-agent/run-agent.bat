@echo off
REM Runs the ID card print agent and restarts it if it ever stops.
REM Started automatically at boot by install-autostart.bat (Windows Task Scheduler).
cd /d "%~dp0"

set "NODE=node"
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"

:loop
REM keep the log small: start a new file after ~5 MB
if exist agent.log for %%A in (agent.log) do if %%~zA GTR 5000000 move /y agent.log agent.old.log >nul

echo %date% %time% Starting print agent >> agent.log
"%NODE%" agent.mjs >> agent.log 2>&1
echo %date% %time% Agent stopped (exit %errorlevel%), restarting in 15 s >> agent.log
timeout /t 15 /nobreak >nul
goto loop
