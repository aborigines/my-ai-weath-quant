#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BUCKET="${R2_BUCKET:-quant-rotation-data}"
DB_PATH="${DB_PATH:-$SCRIPT_DIR/data/quant.sqlite}"
DO_SEED="${DO_SEED:-0}"
DO_SYNC="${DO_SYNC:-1}"
DO_UPLOAD="${DO_UPLOAD:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bucket) BUCKET="$2"; shift 2 ;;
    --db) DB_PATH="$2"; shift 2 ;;
    --seed) DO_SEED=1; shift ;;
    --no-sync) DO_SYNC=0; shift ;;
    --upload) DO_UPLOAD=1; shift ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

ARGS=("$SCRIPT_DIR/scripts/sync_sqlite.py" "--db" "$DB_PATH" "--vacuum")
if [[ "$DO_SEED" == "1" || ! -f "$DB_PATH" ]]; then
  ARGS+=("--seed-dir" "$SCRIPT_DIR/data")
fi
if [[ "$DO_SYNC" == "1" ]]; then
  ARGS+=("--sync")
fi
if [[ "$DO_UPLOAD" == "1" ]]; then
  ARGS+=("--upload-r2" "$BUCKET")
fi

python3 "${ARGS[@]}"
