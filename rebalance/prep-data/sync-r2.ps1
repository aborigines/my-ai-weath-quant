param(
    [string]$Bucket = "quant-rotation-data",
    [string]$DbPath = (Join-Path $PSScriptRoot "data\quant.sqlite"),
    [string]$ConfigPath = (Join-Path $PSScriptRoot "..\config\markets.json"),
    [switch]$Fresh,
    [switch]$NoNet,
    [switch]$Upload,
    [switch]$Remote
)

# Rebuild rebalance/prep-data/data/quant.sqlite from config/markets.json and
# optionally upload it to Cloudflare R2 with wrangler.
$ErrorActionPreference = "Stop"

$syncScript = Join-Path $PSScriptRoot "scripts\sync-sqlite.py"
$argsList = @($syncScript, "--config", $ConfigPath, "--out", $DbPath)

if ($Fresh) { $argsList += "--fresh" }
if ($NoNet) { $argsList += "--no-net" }

python @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Phase 96A: always recompute local signal snapshots after a successful sync
# (same quant-wasm.wasm as the SPA; needs Node on PATH, like the parity gate).
# Local computation only — uploads below stay behind the gated -Upload switch.
$signalsScript = Join-Path $PSScriptRoot "scripts\compute-signals.py"
python $signalsScript
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($Upload) {
    $wranglerArgs = @(
        "wrangler", "r2", "object", "put", "$Bucket/quant.sqlite",
        "--file", $DbPath,
        "--content-type", "application/vnd.sqlite3"
    )
    if ($Remote) { $wranglerArgs += "--remote" }
    npx @wranglerArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    # Signal snapshots ride the same gated upload (signals/ prefix only).
    $signalsDir = Join-Path $PSScriptRoot "data\signals"
    Get-ChildItem -Path $signalsDir -Filter "*.json" | ForEach-Object {
        $signalArgs = @(
            "wrangler", "r2", "object", "put", "$Bucket/signals/$($_.Name)",
            "--file", $_.FullName,
            "--content-type", "application/json"
        )
        if ($Remote) { $signalArgs += "--remote" }
        npx @signalArgs
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}
