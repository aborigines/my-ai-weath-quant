param(
    [string]$Bucket = "quant-rotation-data",
    [string]$DbPath = (Join-Path $PSScriptRoot "data\quant.sqlite"),
    [switch]$Seed,
    [switch]$NoSync,
    [switch]$Upload
)

$ErrorActionPreference = "Stop"
$script = Join-Path $PSScriptRoot "scripts\sync_sqlite.py"
$argsList = @($script, "--db", $DbPath, "--vacuum")

if ($Seed -or -not (Test-Path $DbPath)) {
    $argsList += @("--seed-dir", (Join-Path $PSScriptRoot "data"))
}
if (-not $NoSync) {
    $argsList += "--sync"
}
if ($Upload) {
    $argsList += @("--upload-r2", $Bucket)
}

python @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
