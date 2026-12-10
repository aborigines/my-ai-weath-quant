param(
    [string]$DbPath = (Join-Path $PSScriptRoot "data\quant.sqlite"),
    [string]$ConfigPath = (Join-Path $PSScriptRoot "..\config\markets.json"),
    [switch]$Fresh,
    [switch]$NoNet
)

# Phase 102: the app is a static site now, so "sync" means: rebuild the SQLite
# lake + signal snapshots, then copy them into cloudflare/public/data where the
# browser fetches them (no R2, no worker, no upload step).
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path $PSScriptRoot -Parent
$publicData = Join-Path $repoRoot "cloudflare\public\data"
$publicSignals = Join-Path $publicData "signals"

$syncScript = Join-Path $PSScriptRoot "scripts\sync-sqlite.py"
$argsList = @($syncScript, "--config", $ConfigPath, "--out", $DbPath)

if ($Fresh) { $argsList += "--fresh" }
if ($NoNet) { $argsList += "--no-net" }

python @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Signal snapshots use the same quant-wasm.wasm as the SPA (needs Node on PATH).
$signalsScript = Join-Path $PSScriptRoot "scripts\compute-signals.py"
python $signalsScript
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

New-Item -ItemType Directory -Force -Path $publicSignals | Out-Null
Copy-Item $DbPath (Join-Path $publicData "quant.sqlite") -Force
Copy-Item (Join-Path $PSScriptRoot "data\signals\*.json") $publicSignals -Force

$dbSize = [math]::Round((Get-Item (Join-Path $publicData "quant.sqlite")).Length / 1MB, 2)
Write-Host "PUBLISHED: cloudflare/public/data/quant.sqlite ($dbSize MB) + signals/*.json"
Write-Host "Next: python prep-data/scripts/build-static.py  (or commit and let CI deploy)"