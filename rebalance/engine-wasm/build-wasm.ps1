$ErrorActionPreference = "Stop"
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}

Push-Location $PSScriptRoot
try {
    rustup target add wasm32-unknown-unknown | Out-Null
    cargo build --lib --target wasm32-unknown-unknown --release
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $wasmSrc = Join-Path $PSScriptRoot "target\wasm32-unknown-unknown\release\rebalance_quant_wasm.wasm"
    $wasmDst = Join-Path $PSScriptRoot "..\cloudflare\public\quant-wasm.wasm"
    New-Item -ItemType Directory -Force -Path (Split-Path $wasmDst) | Out-Null
    Copy-Item -Force $wasmSrc $wasmDst

    $sizeKb = [math]::Round((Get-Item $wasmDst).Length / 1024.0, 2)
    Write-Host "WASM ready: $wasmDst ($sizeKb KB)"
} finally {
    Pop-Location
}
