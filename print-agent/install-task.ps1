<#
  Registers the print agent as a Windows scheduled task that starts at boot and
  restarts if it stops. Run once in an elevated PowerShell on the print server:

    powershell -ExecutionPolicy Bypass -File install-task.ps1 -User "DOMAIN\printsvc"

  The account must be able to print to the Entrust printer (install the printer
  for that user, or use a machine-wide printer). You will be asked for its password.
#>
param(
  [Parameter(Mandatory = $true)][string]$User,
  [string]$TaskName = 'Paradigm ID Card Print Agent'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $here 'config.json'))) { throw "config.json missing in $here" }

$cred = Get-Credential -UserName $User -Message 'Account that runs the print agent'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' `
  -Argument "/c `"`"$node`" `"$here\agent.mjs`" >> `"$here\agent.log`" 2>&1`"" -WorkingDirectory $here
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "Installed and started '$TaskName'. Log: $here\agent.log"
