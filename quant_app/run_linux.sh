#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN="$SCRIPT_DIR/target/release/quant_app"

if [[ ! -x "$BIN" ]]; then
  echo "Building quant_app release binary..."
  (cd "$SCRIPT_DIR" && cargo build --release)
fi

exec "$BIN" --data-dir "$SCRIPT_DIR/data" "$@"
