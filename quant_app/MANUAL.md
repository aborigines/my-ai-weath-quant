# Quant Rotation Desk User & Operations Manual (`quant_app`)

Complete reference for **Quant Rotation Desk** running on **Cloudflare Workers (`workers-rs`) + Workers Static Assets (`public/`) + Rust WebAssembly (`quant_wasm.wasm`) + Read-Only `quant.sqlite` on R2**.

---

## 1. Architecture Overview (Single Writer / Many Readers)

```text
prep-data/ (Python + Hive CSV) ──▶ quant.sqlite ──▶ Cloudflare R2 (QUANT_R2 bucket)
                                                          │
Browser ◀── Workers Static Assets (public/) ◀── Cloudflare Worker (workers-rs)
  ├── index.html (Tailwind CSS v4 + DaisyUI v5 + lazy-loaded i18n/locales.json, en.json, th.json)
  ├── wasm_bridge.js + quant_wasm.wasm (compiled from engine-wasm/)
  └── sql.js (SQLite WASM + IndexedDB ETag cache via GET /api/db)
```

- **`engine-wasm/`**: Pure Rust strategy engines (`common.rs`, `engine_crypto.rs`, `engine_wealthx.rs`, `engine_etf.rs`, `wasm_api.rs`). No desktop HTTP server or local disk I/O dependencies.
- **`prep-data/`**: Builds and updates `quant.sqlite` (`sync_sqlite.py`, `sync_r2.ps1`, `sync_r2.sh`) and verifies engine parity (`verify_sqlite_to_wasm.py`).
- **`cloudflare/`**: Rust Cloudflare Worker (`src/lib.rs`, `wrangler.toml`) serving `public/` static files via `[assets]` (`run_worker_first = true`), streaming `/api/db` from R2 `QUANT_R2`, and enforcing optional password auth (`QUANT_PASSWORD`).

---

## 2. Top App Bar, Themes, Language & Currency

1. **Strategy Tabs:** `Crypto 6-Coin (4H)`, `WealthX Thai Funds`, `US ETF`, and `SQLite Search`.
2. **View Mode (`All` | `Charts & Scores` | `Yearly & Bench`):** Focuses either overview panels or detailed tables.
3. **Theme Selector (`35` DaisyUI v5 Themes):** Default is `light`. Selection persists for 30 days in cookie **`quant_theme`**.
4. **Language Switcher (`public/i18n/locales.json`):** Defaults to **`en`** (`<html lang="en">`), lazy-loads `./i18n/<lang>.json` on demand (keeping `en.json` as fallback), decodes Rust WASM `[[@@key|k=v]]` i18n tokens directly via `t()`, and persists selection for 30 days in cookie **`quant_lang`**.
5. **Currency Switcher (`USD ($)` | `THB (฿)`) & FX Chip:**
   - Defaults to **`USD`** (30-day cookie **`quant_currency`**), using the live `THB=X` FX rate from SQLite or a custom user override (cookie **`quant_fx`**).
   - Native engine currencies (`Crypto`/`ETF` = `USD`, `WealthX` = `THB`) stay drift-free across toggles; inputs only overwrite native state when edited (`dataset.dirty === '1'`).

---

## 3. Sidebar Controls & Cookie Persistence (`quant_sim_v1`)

All per-tab simulation parameters persist automatically in cookie **`quant_sim_v1`** on change, preset click, basket reorder, or calculation:

### Section 1: Strategy Presets
One-click preset cards per market (e.g., Spot/Margin/BTC+PAXG for Crypto; Top-1/Top-2 USGov/MMF for WealthX; Dual Top-2/Top-1 for ETF). Highlight stays synced with matching `top_k`, basket set, and strategy parameters.

### Section 2: Top-K Basket & Order Mode
- **Select All / Unselect all:** Select every asset in the universe or clear down to `0` assets (`renderEmptyBasketState()` clears stale charts/tables until at least 1 asset is picked).
- **Reorderable Active Pills (`#1`, `#2`, ...):** Drag and drop pills or click `◀` / `▶` to change priority. Reordering recalculates the simulation immediately and updates the `#1` Lead Asset trendline on the Equity Curve.
- **Order Mode (`[data-order-mode]`):**
  - **`Start #1` (`start_first`, default):** Uses basket order (`#1..#k`) for the initial entry, then hands control to Momentum rotation on subsequent rebalances.
  - **`Cycle #1→#2` (`sequence`):** Rotates sequentially through your chosen basket order (`#1 → #2 → ...`) on each scheduled rebalance.
  - **`Momentum` (`momentum`):** Uses pure Momentum scoring from the very first rebalance.

### Section 3: Core Settings & Period / DCA Drawer
- **Core Settings:** `Initial Capital`, `Holdings (Top-K)` (shows `Top-1`, `Top-2`, ... cleanly without forced recommendations), `Leverage` (Crypto) / `Cash Park Fund` (`TLUSGOV` or `TLMMF-A` on WealthX), and `Daily Target`.
- **Period / DCA & Advanced Drawer:** Optional `Start (YYYY-MM)`, `End (YYYY-MM)`, `Monthly DCA`, custom per-month rounds (`Auto`, `Buy Asset`, `Switch Target`), `Rebalance Days` (Crypto), `Buy Fee` / `Sell Fee` & `RMF Mode` (WealthX), plus **Reset Sim**.

---

## 4. Charts, Momentum Scores & Monthly Rotation Timeline

1. **Equity Curve Chart (`#chart-area`):**
   - Plots **Strategy**, **Buy & Hold Benchmark**, optional **Invested Capital** (when DCA/deposits exist), and **`#1 <Lead Asset>`** normalized from the current `#1` basket pick.
2. **Momentum Scores (`#scores-area`):**
   - Shows **only the assets you selected** in Top-K Basket (unselected assets are hidden).
   - Switchable between **By Score** and **By Basket** (`#1`, `#2`, ... rank badges).
3. **Year-by-Year Returns & Benchmark Comparison (`#panel-details`):**
   - Annual return/drawdown breakdown, full benchmark comparison table, and Capital Sizing estimates (`Backtest`, `30% Haircut 250d / 365d`).
4. **Monthly Rotation Timeline (`#monthly-area`):**
   - Filter between **Switches Only** (default) and **All Months** (reverse chronological order).
   - Columns: **Month (`YYYY-MM`)**, **Transfer (`From → To`)** (`Start → Asset`, red `Out →` green `In`, `+`/`-`, or `HOLD`), **Month-End Holdings**, and **MoM Return %** (first month calculated against starting NAV `1.0`).

---

## 5. Cloudflare `workers-rs`, Auth & R2 Operations

### Routes Handled by `cloudflare/src/lib.rs`
| Route | Method | Behavior |
|---|---|---|
| `/_auth/login` | `POST` | Validates `QUANT_PASSWORD` (JSON or form), sets 30-day HMAC-SHA256 `quant_auth` (`HttpOnly; SameSite=Lax`, `; Secure` on HTTPS), redirects to `/` |
| `/_auth/logout` | `POST` | Clears `quant_auth` cookie and redirects to `/` |
| `/api/db` | `GET` / `HEAD` | Streams `quant.sqlite` from R2 binding `QUANT_R2`; strips quotes on `If-None-Match` (`W/` / `"..."`) before passing `etag_does_not_match` to R2 and returns `304` when unchanged |
| `/*` | Any | Proxies authenticated requests to Workers Static Assets (`env.assets("ASSETS").fetch_request(req)`) |

### Local Dev & Production Checklist
1. **Rebuild WASM after changing Rust engines:**
   ```powershell
   .\engine-wasm\build_wasm.ps1
   python .\prep-data\scripts\verify_sqlite_to_wasm.py
   ```
2. **Seed / Update R2 Database:**
   ```powershell
   # Remote R2 upload after refreshing data:
   .\prep-data\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data

   # Local wrangler dev R2 emulator (must be seeded once so /api/db doesn't return 404):
   cd cloudflare
   npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
   ```
3. **Optional Auth Secret:**
   ```powershell
   cd cloudflare
   npx wrangler secret put QUANT_PASSWORD
   npx wrangler deploy
   ```
4. **Database Troubleshooting:**
   - **`GET /api/db 404` in `wrangler dev`:** Local R2 emulator is empty — run `npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local`.
   - **Outdated FX / Prices:** Run `.\prep-data\sync_r2.ps1 -Upload` (or `--local` put for dev) and click **Sync Database (R2)** in the UI to bypass the browser ETag cache.
