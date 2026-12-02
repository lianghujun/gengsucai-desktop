Add-Type -AssemblyName System.Drawing
$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'

$rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 56
$d = $r * 2
$path.AddArc(0, 0, $d, $d, 180, 90)
$path.AddArc($size - $d, 0, $d, $d, 270, 90)
$path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
$path.AddArc(0, $size - $d, $d, $d, 90, 90)
$path.CloseFigure()

$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(118, 91, 255), [System.Drawing.Color]::FromArgb(60, 39, 199), 45)
$g.FillPath($grad, $path)

$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 255))
$g.FillEllipse($white, 60, 66, 136, 104)
$tail = @(
  (New-Object System.Drawing.Point 96, 156),
  (New-Object System.Drawing.Point 112, 198),
  (New-Object System.Drawing.Point 146, 160)
)
$g.FillPolygon($white, $tail)

$dark = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(56, 42, 157))
$g.FillRectangle($dark, 92, 100, 26, 26)
$g.FillRectangle($dark, 138, 100, 26, 26)

$pink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 107, 138))
$g.FillRectangle($pink, 102, 142, 52, 12)

$g.Dispose()
$out = Join-Path $PSScriptRoot 'icon.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output $out