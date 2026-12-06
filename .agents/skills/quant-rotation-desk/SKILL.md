---
name: quant-rotation-desk
description: >-
  Runbook, architecture guide, and build/verification workflow for quant_app/
  (Cloudflare workers-rs edge router + Workers Static Assets, Tailwind CSS v4 +
  DaisyUI v5 dashboard with 35 themes and EN/TH i18n, Rust WASM Crypto/WealthX/
  US ETF engines with OrderMode & Monthly Rotation Timeline, and read-only R2
  quant.sqlite data lake). Use when building, styling, modifying, verifying
  parity, or deploying quant_app/.
---

# Quant Rotation Desk (`quant_app`) Skill Guide

Cloudflare Workers (`workers-rs`) + Rust WebAssembly + SQLite WASM application organized into three top-level modules: `engine-wasm/`, `prep-data/`, and `cloudflare/`.

---

## 1. Source & Documentation Map

### `quant_app/engine-wasm/` (Pure Rust → WASM Engine)
- Library root & WASM C-ABI: [lib.rs](../../../quant_app/engine-wasm/src/lib.rs), [wasm_api.rs](../../../quant_app/engine-wasm/src/wasm_api.rs), [Cargo.toml](../../../quant_app/engine-wasm/Cargo.toml)
- Shared math, `OrderMode`, `MonthlySwitchRow` (`collect_held_assets`, `finalize_monthly_switches`, `pick_ordered_targets`, `build_ordered_weights`): [common.rs](../../../quant_app/engine-wasm/src/common.rs)
- Strategy engines: [engine_crypto.rs](../../../quant_app/engine-wasm/src/engine_crypto.rs), [engine_wealthx.rs](../../../quant_app/engine-wasm/src/engine_wealthx.rs), [engine_etf.rs](../../../quant_app/engine-wasm/src/engine_etf.rs)
- WASM build scripts (outputs to `../cloudflare/public/quant_wasm.wasm`): [build_wasm.ps1](../../../quant_app/engine-wasm/build_wasm.ps1), [build_wasm.sh](../../../quant_app/engine-wasm/build_wasm.sh)

### `quant_app/prep-data/` (Data Lake, SQLite & Parity Checks)
- Market fetcher & SQLite builder: [sync_sqlite.py](../../../quant_app/prep-data/scripts/sync_sqlite.py), [sync_r2.ps1](../../../quant_app/prep-data/sync_r2.ps1), [sync_r2.sh](../../../quant_app/prep-data/sync_r2.sh)
- Parity verifiers: [verify_sqlite_to_wasm.py](../../../quant_app/prep-data/scripts/verify_sqlite_to_wasm.py), [verify_wasm.mjs](../../../quant_app/prep-data/scripts/verify_wasm.mjs)
- Local data lake & `quant.sqlite` (gitignored): `quant_app/prep-data/data/`

### `quant_app/cloudflare/` (`workers-rs` + Static Frontend)
- Worker crate & config: [Cargo.toml](../../../quant_app/cloudflare/Cargo.toml), [wrangler.toml](../../../quant_app/cloudflare/wrangler.toml), [src/lib.rs](../../../quant_app/cloudflare/src/lib.rs)
- Frontend SPA & WASM bridge: [index.html](../../../quant_app/cloudflare/public/index.html), [wasm_bridge.js](../../../quant_app/cloudflare/public/wasm_bridge.js), [quant_wasm.wasm](../../../quant_app/cloudflare/public/quant_wasm.wasm)
- External I18N dictionaries (lazy-loaded): [locales.json](../../../quant_app/cloudflare/public/i18n/locales.json), [en.json](../../../quant_app/cloudflare/public/i18n/en.json), [th.json](../../../quant_app/cloudflare/public/i18n/th.json)
- User docs: [README.md](../../../quant_app/README.md), [MANUAL.md](../../../quant_app/MANUAL.md)

---

## 2. Architecture & UI Rules

1. **Tailwind CSS v4 + DaisyUI v5 (`35` Themes):**
   - Uses official DaisyUI themes (default `light`), persisted in 30-day cookie `quant_theme`.
   - Zero inline `onclick=` attributes; preserve the SRI `integrity=` hash on `sql-wasm.js` and Unix `LF` line endings.
2. **EN / TH I18N (`en` Default, Scalable Lazy-Load) + Currency Zero-Drift:**
   - Default language is `'en'` (`<html lang="en">`, `getLangCookie()` fallback `'en'`, cookie `quant_lang`).
   - Load `i18n/locales.json` + `i18n/en.json` upfront and lazy-fetch `i18n/<lang>.json` on demand (`ensureLocaleLoaded`). Keep all locale JSON keys strictly `1:1`.
   - Rust engines (`engine-wasm/`) must never emit hardcoded Thai text; emit `i18n("eng.*", params)` (`[[@@key|k=v]]`) tokens via `common::i18n()`, decoded by `trEngine()` in `index.html`, keeping `PAXG / XAUT` display labels intact.
   - Follow workspace terminology rules in `GEMINI.md`: never write `ฟี` in Thai — always `ค่าธรรมเนียม`.
   - Default currency is `'USD'` (`quant_currency` cookie). Keep native state currencies (`Crypto`/`ETF` = `USD`, `WealthX` = `THB`) drift-free across display toggles.
3. **Cookies & Empty Top-K Basket Handling:**
   - `quant_sim_v1` saves/hydrates `capital`, `top_k`, `target_daily`, `order_mode`, `assets` (including empty `[]` via `sanitizeAssets(tab, arr, true)`), `start_ym`, `end_ym`, `monthly_dca`, `deposits`, plus tab-specific strategy parameters (`rebal_days`, `leverage`, `borrow_apr`, `cash_fund`, `buy_fee`, `sell_fee`, `rmf`).
   - Reordering basket pills (`moveAsset`, `reorderAsset`) and switching `order_mode` (`start_first`, `sequence`, `momentum`) immediately call `runActive(false)`.
   - Unselecting all assets calls `renderEmptyBasketState()`, clearing charts/KPIs/tables so stale results never linger.
   - Momentum Scores (`#scores-area`) displays only assets currently selected in `state[currentTab].assets`, and Top-K dropdown renders `Top-1`, `Top-2`, ... without forced `(Rec)` tags.
4. **Cloudflare `workers-rs` (`worker = "0.9"`) Rules:**
   - `[assets]` in `wrangler.toml` uses `directory = "./public"`, `binding = "ASSETS"`, `run_worker_first = true`.
   - When handling `If-None-Match` on R2 `bucket.get(key).only_if(Conditional { etag_does_not_match })`, strip `W/` and surrounding `"` (`strip_etag_quotes`) — Wrangler R2 throws `TypeError: Conditional ETag should not be wrapped in quotes` otherwise.
   - Stream R2 bodies with `Response::from_stream(body.stream()?)?`.

---

## 3. Build, Verification & Windows Sandbox Notes

1. **WASM Engine Build & Parity:**
   ```powershell
   .\engine-wasm\build_wasm.ps1
   python .\prep-data\scripts\verify_sqlite_to_wasm.py
   ```
   - `verify_sqlite_to_wasm.py` must pass `ALL SQLITE -> WASM PARITY CHECKS PASSED!` (with default `order_mode` omitted/`None` preserving exact historical Momentum outputs).
2. **`workers-rs` Check & Wrangler Dev:**
   ```powershell
   cd cloudflare
   cargo check --target wasm32-unknown-unknown
   # Seed local R2 once before testing /api/db locally:
   npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
   npx wrangler dev
   ```
3. **Windows Agent Environment Notes:**
   - Host proc-macro build scripts (when `Cargo.lock` / feature flags change), `python`, `node`, and `npx` require `BypassSandbox: true` on Windows if MSVC `link.exe` or Node/Python aren't exposed inside the sandbox PATH. Always attempt sandboxed `cargo` commands first when cached.
