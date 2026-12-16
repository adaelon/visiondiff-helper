$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Resolve-Path (Join-Path $here "..")
$outDir = Join-Path $root "public\downloads"
if (-not (Test-Path $outDir)) {
  New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}
$outExe = Join-Path $outDir "VisionDiffHelper.exe"

$cscCandidates = @(
  "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
  throw "Could not find built-in Windows .NET Framework csc.exe"
}

$src = Join-Path $here "VisionDiffHelper.cs"
& $csc /nologo /optimize+ /target:winexe "/out:$outExe" `
  /r:System.dll `
  /r:System.Core.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  /r:System.Management.dll `
  /r:System.Web.Extensions.dll `
  "$src"

if ($LASTEXITCODE -ne 0) {
  throw "csc.exe compilation failed with exit code $LASTEXITCODE"
}

$info = Get-Item $outExe
$kb = [Math]::Round($info.Length / 1024, 1)
$hash = (Get-FileHash $outExe -Algorithm SHA256).Hash
Write-Host "[BUILD OK] $outExe ($kb KB) SHA256=$hash"
