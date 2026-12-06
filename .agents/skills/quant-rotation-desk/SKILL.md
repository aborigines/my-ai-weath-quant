---
name: quant-rotation-desk
description: >-
  Runbook, architecture guide, and build/verification workflow for quant_app/
  (cross-platform Rust Axum desktop/web app for Windows & Linux with Material
  Design 3 UI, USD/THB 30-day cookie currency toggle defaulting to USD, live
  THB=X FX endpoint, Monthly Hive CSV data lake, and Crypto/WealthX/US ETF
  engines). Use when building, modifying, styling, verifying parity, or
  deploying quant_app/.
---

# Quant Rotation Desk (`quant_app`) Skill Guide

Single-binary Rust (`axum` + `tokio` + `reqwest` + `rustls-tls`) cross-platform web/desktop application embedding the Material Design 3 dashboard.

## 1. Source & Documentation Map

- Web server & API router: [main.rs](../../../quant_app/src/main.rs)
- Monthly Hive CSV reader/writer & `latest_daily_close`: [hive_csv.rs](../../../quant_app/src/hive_csv.rs)
- Binance & Yahoo Finance HTTP ingestion: [market_data.rs](../../../quant_app/src/market_data.rs)
- Shared SMA/CAGR/yearly/capital math: [common.rs](../../../quant_app/src/common.rs)
- Engine library crate & WASM C-ABI: [lib.rs](../../../quant_app/src/lib.rs), [wasm_api.rs](../../../quant_app/src/wasm_api.rs)
- Strategy engines: [engine_crypto.rs](../../../quant_app/src/engine_crypto.rs), [engine_wealthx.rs](../../../quant_app/src/engine_wealthx.rs), [engine_etf.rs](../../../quant_app/src/engine_etf.rs)
- Embedded Material Design 3 UI: [index.html](../../../quant_app/static/index.html)
- Cloudflare Pages + R2 + SQLite WASM + Rust WASM bundle: [cloudflare/public/index.html](../../../quant_app/cloudflare/public/index.html), [wasm_bridge.js](../../../quant_app/cloudflare/public/wasm_bridge.js), [db.js](../../../quant_app/cloudflare/functions/api/db.js), [_middleware.js](../../../quant_app/cloudflare/functions/_middleware.js)
- Data syncer & parity scripts: [sync_sqlite.py](../../../quant_app/scripts/sync_sqlite.py), [verify_wasm.mjs](../../../quant_app/scripts/verify_wasm.mjs), [verify_sqlite_to_wasm.py](../../../quant_app/scripts/verify_sqlite_to_wasm.py)
- Launchers & Docs: [run_windows.ps1](../../../quant_app/run_windows.ps1), [run_linux.sh](../../../quant_app/run_linux.sh), [build_wasm.ps1](../../../quant_app/build_wasm.ps1), [sync_r2.ps1](../../../quant_app/sync_r2.ps1), [README.md](../../../quant_app/README.md), [MANUAL.md](../../../quant_app/MANUAL.md)

---

## 2. Architecture & UI Rules

1. **Embedded Single Binary:** `main.rs` embeds `static/index.html` at compile time via `include_str!("../static/index.html")`. Any HTML/CSS/JS edit **requires** `cargo build --release` before testing `quant_app.exe` / `./quant_app`.
2. **Material Design 3 (M3) Theme:**
   - Uses M3 Light Tonal tokens (`--md-bg: #F3F6FC`, `--md-surface: #FFFFFF`, `--md-primary: #0B57D0`, `--md-primary-container: #D3E3FD`, `--md-green: #137333`, `--md-red: #C5221F`, `--md-amber: #B06000`), `Roboto` + `Noto Sans Thai` with system fallbacks, M3 elevations, M3 Top App Bar, M3 Tab Bar with bottom indicator, M3 Segmented Button, Outlined Inputs, and Filled/Tonal Pill Buttons.
   - Keep Material 24×24 icons as inline SVGs so the UI renders properly offline or behind restricted networks.
3. **Global Currency Switcher & 30-Day Cookie:**
   - Default currency is **`USD`** (`getCurrencyCookie()` returns `'USD'` unless `quant_currency` is `'THB'`).
   - Selecting `USD` or `THB` writes `quant_currency=${cur}; expires=...; max-age=2592000; path=/; SameSite=Lax` (**30 days** = `2,592,000` seconds).
   - **Zero-Drift State Rule:** Keep `state.crypto`, `state.wealthx`, `state.etf` stored in each engine's native base currency (`Crypto` = `USD`, `ETF` = `USD`, `WealthX` = `THB`). Only overwrite `s.capital` / `s.target_daily` inside `readControls()` when the `<input>` has `dataset.dirty === '1'`, converting via `inputVal / convFactor(currentTab)`.
   - Scale all visible currency outputs in `renderData(d)` using `convFactor(currentTab)` powered by live `THB=X` (`fxRate`). Build the Action Banner headline dynamically from `d.targets` so native `บ.` or `$` units from backend `action_summary` never clash with the chosen display currency.

---

## 3. HTTP API Reference

| Route | Key Query Params | Behavior |
|---|---|---|
| `GET /` | — | Serves compiled Material Design 3 `index.html` |
| `GET /api/health` | — | Returns OS/arch, Hive partition counts, latest `usd_thb` & `usd_thb_date` from `THB=X` |
| `GET /api/fx` | `fresh` (`false`) | Ensures `THB=X` data and returns `{ usd_thb, date }` |
| `GET /api/crypto` | `capital`, `top_k`, `rebal_days`, `leverage`, `borrow_apr`, `target_daily`, `fresh` | Binance 4H 6-coin rotation + Cross Margin |
| `GET /api/wealthx` | `capital`, `top_k`, `cash_fund` (`TLUSGOV` \| `TLMMF-A`), `buy_fee`, `sell_fee`, `rmf`, `target_daily`, `fresh` | WealthX THB Unhedged rotation (`IVV`, `QQQM`, `VT`, `GLDM`, `SHLD`, `SMH`, `SGOV`, `THB=X`) |
| `GET /api/etf` | `capital`, `top_k` (`2`), `target_daily`, `fresh` | US ETF rotation (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV`) |

---

## 4. Build, Verification & Windows Sandbox Rules

1. **Cargo Location & Sandbox on Windows:**
   - Rust (`rustc`, `cargo`) resides in `$env:USERPROFILE\.cargo\bin`. Prepend it to `$env:PATH` and run Cargo / server commands with `BypassSandbox: true` when building or binding localhost ports on Windows.
2. **Unlock Binary Before Rebuild:**
   - On Windows, a running `quant_app.exe` locks the executable file. Always stop it before rebuilding:
     ```powershell
     Get-Process quant_app -ErrorAction SilentlyContinue | Stop-Process -Force
     cargo build --release
     ```
   - Verify the build finishes with **0 errors, 0 warnings**.
3. **Probe & Clean Shutdown (Same Command):**
   - Start `.\target\release\quant_app.exe --no-browser --port 8787 --data-dir .\data`, probe `/`, `/api/health`, `/api/fx`, `/api/crypto`, `/api/wealthx`, `/api/etf`, and stop the process in a `finally` block so no background probe stays orphaned.
4. **Python↔Rust & WASM Parity:**
   - Any change to `engine_crypto.rs`, `engine_wealthx.rs`, or `engine_etf.rs` must match `crypto_quant/rotation_signal.py`, `wealthx_quant/wealthx_signal.py`, and `etf_quant/etf_rotation.py` to the cent/satang on identical inputs.
5. **Decoupled WebAssembly + Read-Only `quant.sqlite` on R2:**
   - Rebuild WASM with `.\build_wasm.ps1` (`cargo build --lib --target wasm32-unknown-unknown --release` -> `cloudflare/public/quant_wasm.wasm`).
   - Build/sync `quant.sqlite` (`crypto_bars`, `daily_bars`, `sync_meta`) via `python scripts/sync_sqlite.py --seed-dir data --db data/quant.sqlite --vacuum` (or `.\sync_r2.ps1 -Upload`), and verify end-to-end parity with `python scripts/verify_sqlite_to_wasm.py`.
