$ErrorActionPreference = "Stop"
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}
$exe = Join-Path $PSScriptRoot "target\release\quant_app.exe"
if (-not (Test-Path $exe)) {
    Write-Host "Building quant_app release binary..."
    Push-Location $PSScriptRoot
    cargo build --release
    Pop-Location
}
& $exe --data-dir (Join-Path $PSScriptRoot "data") @args
