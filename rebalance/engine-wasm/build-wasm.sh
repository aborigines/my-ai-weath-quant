#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

cd "$SCRIPT_DIR"
rustup target add wasm32-unknown-unknown >/dev/null
cargo build --lib --target wasm32-unknown-unknown --release

SRC="$SCRIPT_DIR/target/wasm32-unknown-unknown/release/rebalance_quant_wasm.wasm"
DST="$SCRIPT_DIR/../cloudflare/public/quant-wasm.wasm"
mkdir -p "$(dirname "$DST")"
cp "$SRC" "$DST"

echo "WASM ready: $DST ($(du -h "$DST" | cut -f1))"
