Add-Type -AssemblyName System.Drawing
$src = Join-Path $PSScriptRoot 'icon.png'
$dst = Join-Path $PSScriptRoot 'icon.ico'
$bmp = [System.Drawing.Bitmap]::FromFile($src)
$h = $bmp.GetHicon()
$icon = [System.Drawing.Icon]::FromHandle($h)
$fs = [System.IO.File]::Create($dst)
$icon.Save($fs)
$fs.Close()
$bmp.Dispose()
Write-Output $dst