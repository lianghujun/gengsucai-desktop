param([string]$Installer = 'dist\GengShipin-0.1.0-setup.exe')

$targets = @()
if (Test-Path $Installer) { $targets += (Resolve-Path $Installer).Path }
$appDir = 'dist\win-unpacked'
if (Test-Path $appDir) {
  $exe = Get-ChildItem -Path $appDir -Filter '*.exe' | Where-Object { $_.Name -ne 'elevate.exe' } | Select-Object -First 1
  if ($exe) { $targets += $exe.FullName }
}

if (-not $targets.Count) { Write-Output 'No artifacts found'; exit 1 }

foreach ($p in $targets) {
  $sig = Get-AuthenticodeSignature $p
  Write-Output ('FILE=' + $p)
  Write-Output ('STATUS=' + $sig.Status)
  if ($sig.SignerCertificate) {
    Write-Output ('SUBJECT=' + $sig.SignerCertificate.Subject)
    Write-Output ('THUMBPRINT=' + $sig.SignerCertificate.Thumbprint)
  } else {
    Write-Output 'SUBJECT=(none)'
  }
  Write-Output '---'
}