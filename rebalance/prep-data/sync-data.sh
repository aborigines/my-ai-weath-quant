#!/usr/bin/env bash
# Phase 102: rebuild the SQLite lake + signal snapshots, then copy them into
# cloudflare/public/data so a plain static host can serve the app (no R2).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

DB_PATH="${DB_PATH:-$SCRIPT_DIR/data/quant.sqlite}"
CONFIG_PATH="${CONFIG_PATH:-$SCRIPT_DIR/../config/markets.json}"
PYTHON="${PYTHON:-python3}"
DO_FRESH=0
DO_NO_NET=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --db) DB_PATH="$2"; shift 2 ;;
    --config) CONFIG_PATH="$2"; shift 2 ;;
    --fresh) DO_FRESH=1; shift ;;
    --no-net) DO_NO_NET=1; shift ;;
    *) echo "Unknown flag: $1" >&2; exit 1 ;;
  esac
done

ARGS=("$SCRIPT_DIR/scripts/sync-sqlite.py" "--config" "$CONFIG_PATH" "--out" "$DB_PATH")
if [[ "$DO_FRESH" == "1" ]]; then ARGS+=("--fresh"); fi
if [[ "$DO_NO_NET" == "1" ]]; then ARGS+=("--no-net"); fi

"$PYTHON" "${ARGS[@]}"
"$PYTHON" "$SCRIPT_DIR/scripts/compute-signals.py"

PUBLIC_DATA="$REPO_ROOT/cloudflare/public/data"
mkdir -p "$PUBLIC_DATA/signals"
cp "$DB_PATH" "$PUBLIC_DATA/quant.sqlite"
cp "$SCRIPT_DIR"/data/signals/*.json "$PUBLIC_DATA/signals/"

echo "PUBLISHED: cloudflare/public/data/quant.sqlite + signals/*.json"
echo "Next: python3 prep-data/scripts/build-static.py (or commit and let CI deploy)"