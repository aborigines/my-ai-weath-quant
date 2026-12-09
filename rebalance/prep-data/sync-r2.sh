#!/usr/bin/env bash
# Rebuild rebalance/prep-data/data/quant.sqlite from config/markets.json and
# optionally upload it to Cloudflare R2 with wrangler.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BUCKET="${R2_BUCKET:-quant-rotation-data}"
DB_PATH="${DB_PATH:-$SCRIPT_DIR/data/quant.sqlite}"
CONFIG_PATH="${CONFIG_PATH:-$SCRIPT_DIR/../config/markets.json}"
PYTHON="${PYTHON:-python3}"
DO_FRESH=0
DO_NO_NET=0
DO_UPLOAD=0
DO_REMOTE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bucket) BUCKET="$2"; shift 2 ;;
    --db) DB_PATH="$2"; shift 2 ;;
    --config) CONFIG_PATH="$2"; shift 2 ;;
    --fresh) DO_FRESH=1; shift ;;
    --no-net) DO_NO_NET=1; shift ;;
    --upload) DO_UPLOAD=1; shift ;;
    --remote) DO_REMOTE=1; shift ;;
    *) echo "Unknown flag: $1" >&2; exit 1 ;;
  esac
done

ARGS=("$SCRIPT_DIR/scripts/sync-sqlite.py" "--config" "$CONFIG_PATH" "--out" "$DB_PATH")
if [[ "$DO_FRESH" == "1" ]]; then ARGS+=("--fresh"); fi
if [[ "$DO_NO_NET" == "1" ]]; then ARGS+=("--no-net"); fi

"$PYTHON" "${ARGS[@]}"

# Phase 96A: always recompute local signal snapshots after a successful sync
# (same quant-wasm.wasm as the SPA; needs Node on PATH, like the parity gate).
# Local computation only — uploads below stay behind the gated --upload flag.
"$PYTHON" "$SCRIPT_DIR/scripts/compute-signals.py"

if [[ "$DO_UPLOAD" == "1" ]]; then
  UPLOAD_ARGS=(wrangler r2 object put "$BUCKET/quant.sqlite" --file "$DB_PATH" --content-type application/vnd.sqlite3)
  if [[ "$DO_REMOTE" == "1" ]]; then UPLOAD_ARGS+=("--remote"); fi
  npx "${UPLOAD_ARGS[@]}"

  # Signal snapshots ride the same gated upload (signals/ prefix only).
  for SIGNAL_FILE in "$SCRIPT_DIR"/data/signals/*.json; do
    SIGNAL_ARGS=(wrangler r2 object put "$BUCKET/signals/$(basename "$SIGNAL_FILE")" --file "$SIGNAL_FILE" --content-type application/json)
    if [[ "$DO_REMOTE" == "1" ]]; then SIGNAL_ARGS+=("--remote"); fi
    npx "${SIGNAL_ARGS[@]}"
  done
fi
