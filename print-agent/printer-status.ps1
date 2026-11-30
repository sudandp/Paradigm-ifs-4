<#
  Reads the card printer's state from Windows and prints it as one JSON line.
  Used by agent.mjs (every minute and after a failed print).

  Sources:
    Get-Printer          PrinterStatus flags (NoToner, PaperOut, PaperJam, DoorOpen, Offline...)
    Win32_Printer        DetectedErrorState / ExtendedDetectedErrorState
    Get-PrintJob         jobs stuck in Error / Blocked / UserIntervention
  For a card printer: "toner" = ribbon, "paper" = cards.
#>
param([Parameter(Mandatory = $true)][string]$PrinterName)

$ErrorActionPreference = 'SilentlyContinue'
$p = Get-Printer -Name $PrinterName
$escaped = $PrinterName.Replace("'", "''").Replace('\', '\\')
$w = Get-CimInstance -ClassName Win32_Printer -Filter "Name='$escaped'"
$jobs = @(Get-PrintJob -PrinterName $PrinterName | Where-Object { "$($_.JobStatus)" -match 'Error|Blocked|UserIntervention|PaperOut|Offline' } |
  ForEach-Object { "$($_.JobStatus)" })

[pscustomobject]@{
  found       = [bool]$p
  status      = "$($p.PrinterStatus)"
  detected    = [int]$w.DetectedErrorState
  extended    = [int]$w.ExtendedDetectedErrorState
  workOffline = [bool]$w.WorkOffline
  driver      = "$($p.DriverName)"
  port        = "$($p.PortName)"
  jobErrors   = $jobs
} | ConvertTo-Json -Compress
