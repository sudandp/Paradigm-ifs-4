<#
  Prints one employee ID card (front + optional back) on the Entrust Sigma DSE
  through the Entrust XPS Card Printer Driver, then waits for the spooler to
  finish the job so errors (ribbon out, card jam, offline) are reported back.

  Called by agent.mjs. Manual test:
    powershell -ExecutionPolicy Bypass -File print-card.ps1 -PrinterName "XPS Card Printer" -Front __TEST__

  Prints "OK ..." on success; writes the error to stderr and exits 1 on failure.
#>
param(
  [Parameter(Mandatory = $true)][string]$PrinterName,
  [Parameter(Mandatory = $true)][string]$Front,
  [string]$Back = '',
  [string]$DocName = 'IDCARD',
  [int]$Copies = 1,
  [int]$Duplex = 1,
  [int]$TimeoutSeconds = 300,
  # Calibration (from config.json): move the image right/down in mm, scale in %
  [double]$OffsetXmm = 0,
  [double]$OffsetYmm = 0,
  [double]$ScalePercent = 100,
  # 1 = turn the back side upside down (if the back prints inverted)
  [int]$RotateBack = 0
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

try {
  $printer = Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue
  if (-not $printer) { throw "Printer '$PrinterName' not found on $env:COMPUTERNAME" }
  if ("$($printer.PrinterStatus)" -match 'Offline|Error|PaperOut|NotAvailable') {
    throw "Printer is $($printer.PrinterStatus)"
  }

  # Pages to print: front, back (one card = 2 pages when duplex)
  $images = New-Object System.Collections.Generic.List[System.Drawing.Image]
  if ($Front -eq '__TEST__') {
    # Calibration card (300 dpi, 1 mm = 11.81 px). The green frame is 3 mm
    # from the card edge; tick marks on each side are 1-5 mm from the edge.
    $W = 638; $H = 1011; $mm = 300 / 25.4
    $bmp = New-Object System.Drawing.Bitmap $W, $H
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $green = New-Object System.Drawing.Pen([System.Drawing.Color]::DarkGreen, 3)
    $thin = New-Object System.Drawing.Pen([System.Drawing.Color]::Black, 2)
    $tiny = New-Object System.Drawing.Font('Segoe UI', 7)
    $g.DrawRectangle($green, [single](3 * $mm), [single](3 * $mm), [single]($W - 6 * $mm), [single]($H - 6 * $mm))
    foreach ($k in 1..5) {
      $d = [single]($k * $mm)
      $g.DrawLine($thin, $d, [single]($H / 2 - 40), $d, [single]($H / 2 + 40))                  # left
      $g.DrawLine($thin, [single]($W - $d), [single]($H / 2 - 40), [single]($W - $d), [single]($H / 2 + 40))  # right
      $g.DrawLine($thin, [single]($W / 2 - 40), $d, [single]($W / 2 + 40), $d)                  # top
      $g.DrawLine($thin, [single]($W / 2 - 40), [single]($H - $d), [single]($W / 2 + 40), [single]($H - $d))  # bottom
    }
    $g.DrawLine($thin, [single]($W / 2 - 30), [single]($H / 2), [single]($W / 2 + 30), [single]($H / 2))
    $g.DrawLine($thin, [single]($W / 2), [single]($H / 2 - 30), [single]($W / 2), [single]($H / 2 + 30))
    $font = New-Object System.Drawing.Font('Segoe UI', 28, [System.Drawing.FontStyle]::Bold)
    $small = New-Object System.Drawing.Font('Segoe UI', 13)
    $g.DrawString('PARADIGM', $font, [System.Drawing.Brushes]::DarkGreen, 90, 200)
    $g.DrawString("Calibration card`nFrame = 3 mm from every edge`nTicks = 1 to 5 mm from edge`nOffset X $OffsetXmm mm  Y $OffsetYmm mm  Scale $ScalePercent %`n$env:COMPUTERNAME  $(Get-Date -Format 'dd-MM-yyyy HH:mm')", $small, [System.Drawing.Brushes]::Black, 90, 640)
    $g.Dispose()
    $images.Add($bmp)

    # Back of the test card: shows which way up the back side prints
    $bk = New-Object System.Drawing.Bitmap $W, $H
    $g = [System.Drawing.Graphics]::FromImage($bk)
    $g.Clear([System.Drawing.Color]::White)
    $g.DrawRectangle($green, [single](3 * $mm), [single](3 * $mm), [single]($W - 6 * $mm), [single]($H - 6 * $mm))
    $g.DrawString('BACK', $font, [System.Drawing.Brushes]::DarkGreen, 90, 120)
    $g.DrawString("TOP of the back side`nshould be here`n(same end as PARADIGM`non the front)", $small, [System.Drawing.Brushes]::Black, 90, 200)
    $g.FillPolygon([System.Drawing.Brushes]::DarkGreen, [System.Drawing.PointF[]]@(
      (New-Object System.Drawing.PointF(319, 420)), (New-Object System.Drawing.PointF(259, 520)), (New-Object System.Drawing.PointF(379, 520))))
    $g.DrawString("Rotate back: $RotateBack", $small, [System.Drawing.Brushes]::Black, 90, 640)
    $g.Dispose()
    $images.Add($bk)
  } else {
    $images.Add([System.Drawing.Image]::FromFile($Front))
    if ($Back) { $images.Add([System.Drawing.Image]::FromFile($Back)) }
  }

  $doc = New-Object System.Drawing.Printing.PrintDocument
  $doc.DocumentName = $DocName
  $doc.PrinterSettings.PrinterName = $PrinterName
  if (-not $doc.PrinterSettings.IsValid) { throw "Printer '$PrinterName' is not valid for printing" }
  $doc.PrinterSettings.Copies = [int16][Math]::Max(1, $Copies)
  $doc.PrinterSettings.Collate = $true
  $canDuplex = $doc.PrinterSettings.CanDuplex
  $twoSided = ($Duplex -eq 1 -and $images.Count -gt 1)
  if ($twoSided) {
    if ($RotateBack -eq 1) { $images[1].RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
    # The Entrust XPS driver takes duplex from its print ticket: set the
    # printer default to two-sided as well as the job setting.
    try { Set-PrintConfiguration -PrinterName $PrinterName -DuplexingMode TwoSidedLongEdge -ErrorAction Stop } catch { }
    # Set even if the driver under-reports CanDuplex
    $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Vertical
  } else {
    $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Simplex
  }
  $cfgMode = try { "$((Get-PrintConfiguration -PrinterName $PrinterName -ErrorAction Stop).DuplexingMode)" } catch { 'unknown' }
  $doc.DefaultPageSettings.Landscape = $false
  $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins 0, 0, 0, 0
  $doc.OriginAtMargins = $false

  # Use the driver's CR80 card size when available
  $cr80 = $doc.PrinterSettings.PaperSizes | Where-Object { $_.PaperName -match 'CR-?80' } | Select-Object -First 1
  if ($cr80) { $doc.DefaultPageSettings.PaperSize = $cr80 }

  $script:page = 0
  $doc.add_PrintPage({
    param($sender, $e)
    $img = $images[$script:page]
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $e.Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $e.Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    # Fill the whole card (edge to edge), compensating for any hard margin,
    # then apply the calibration. Units are 1/100 inch.
    $b = $e.PageBounds
    $hx = $e.PageSettings.HardMarginX
    $hy = $e.PageSettings.HardMarginY
    $w = $b.Width * $ScalePercent / 100
    $h = $b.Height * $ScalePercent / 100
    $x = -$hx + ($b.Width - $w) / 2 + $OffsetXmm / 25.4 * 100
    $y = -$hy + ($b.Height - $h) / 2 + $OffsetYmm / 25.4 * 100
    $script:diag = "page=$($b.Width)x$($b.Height) hardMargin=$hx,$hy paper=$($e.PageSettings.PaperSize.PaperName) pages=$($images.Count) twoSided=$twoSided canDuplex=$canDuplex driverDuplex=$cfgMode"
    $e.Graphics.DrawImage($img, [single]$x, [single]$y, [single]$w, [single]$h)
    $script:page++
    $e.HasMorePages = $script:page -lt $images.Count
  })
  $doc.add_EndPrint({ $script:page = 0 })

  $doc.Print()
  foreach ($i in $images) { $i.Dispose() }

  # Wait for the spooler to hand the job to the printer and finish it
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $seen = $false
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    $job = Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue | Where-Object { $_.DocumentName -eq $DocName } | Select-Object -First 1
    if ($job) {
      $seen = $true
      $st = "$($job.JobStatus)"
      if ($st -match 'Error|Offline|PaperOut|Blocked|UserIntervention|Deleted') {
        $pst = (Get-Printer -Name $PrinterName).PrinterStatus
        throw "Printer reported: $st (printer status: $pst). Check ribbon / cards / hopper on the Entrust printer."
      }
    } else {
      # Job left the queue = printed (or never showed because it spooled instantly)
      $pst = "$((Get-Printer -Name $PrinterName).PrinterStatus)"
      if ($pst -match 'Error|Offline|PaperOut|PaperJam') { throw "Printer status after job: $pst" }
      Write-Output "OK printed on $PrinterName ($env:COMPUTERNAME)$(if (-not $seen) { ' [spooled]' }) | $script:diag"
      exit 0
    }
  }
  throw "Timed out after $TimeoutSeconds s waiting for the printer (job still in queue). Check the printer."
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
