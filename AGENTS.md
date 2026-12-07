# AGENTS.md

## Repo map (read these before guessing)
- Cross-asset momentum-rotation monorepo (no root package manager). Top-level modules: `crypto_quant/`, `etf_quant/`, `wealthx_quant/` (Python/DuckDB CLIs + per-module `MANUAL.md`/`data/`) and `quant_app/` (production app).
- `quant_app/` layout: `engine-wasm/` (Rust WASM engine, `quant_wasm` crate) -> `prep-data/` (market sync + `quant.sqlite` builder + parity checks) -> `cloudflare/` (`workers-rs` worker in `src/lib.rs`, static SPA in `public/`, wrangler config). See `quant_app/README.md`, `quant_app/MANUAL.md`, and `quant_app/SPEC.md` for the authoritative flow and product spec.
- Agent skill runbooks live in `.agents/skills/*/SKILL.md`; `GEMINI.md` contains mandatory Thai terminology rules (apply to any Thai copy/UI/docs).

## Commands (run from repo root unless noted)
- Python CLIs (stdlib + `duckdb` only; install once: `python -m pip install duckdb`). Always run from repo root; use `--fresh` when you need live data (otherwise scripts read cached local Hive CSVs under each module's `data/`).
  - `python crypto_quant/rotation_signal.py --fresh --capital 1000`
  - `python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV`
  - `python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2`
  - Data inspection: `python <module>/duckdb_store.py --info` (or module-specific SQL flags per manual).
- `quant_app` WASM engine: `.\engine-wasm\build_wasm.ps1` (Windows) / `./engine-wasm/build_wasm.sh` (bash). Builds `wasm32-unknown-unknown --release` and copies `quant_wasm.wasm` to `cloudflare/public/quant_wasm.wasm`.
- Data/parity (after WASM build): `.\prep-data\sync_r2.ps1 -Seed` (syncs/builds `prep-data/data/quant.sqlite`; add `-Upload -Bucket quant-rotation-data` to push R2). Verify: `python .\prep-data\scripts\verify_sqlite_to_wasm.py` (must end with `ALL SQLITE -> WASM PARITY CHECKS PASSED!`).
- Cloudflare worker (from `quant_app/cloudflare`): `npx wrangler dev` (local; first time seed local R2: `npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local`). Deploy: `npx wrangler deploy`. `wrangler.toml` build runs `cargo install -q worker-build && worker-build --release`.
- Rust check (when changing worker): `cd quant_app/cloudflare && cargo check --target wasm32-unknown-unknown`.

## Project-specific gotchas
- Generated/cached artifacts are gitignored and should not be committed: `*/data/`, `quant_app/prep-data/data/`, `*.sqlite*`, Rust `target/`/`cloudflare/build/`, `__pycache__/`, `.wrangler/`, `node_modules/`. Tracked exceptions: `quant_app/engine-wasm/Cargo.lock`, `quant_app/cloudflare/Cargo.lock`, `quant_app/cloudflare/public/quant_wasm.wasm`.
- `quant_app` behavior is parity-sensitive across Python engines/manual expectations, Rust WASM engines (`engine-wasm/src/engine_{crypto,wealthx,etf}.rs` + `common.rs`), and the Cloudflare SPA/worker. For engine/strategy changes, rebuild WASM and run `verify_sqlite_to_wasm.py`; keep default `order_mode`/Momentum behavior backward-compatible unless intentionally changing verified outputs.
- Frontend (`cloudflare/public/index.html`, `wasm_bridge.js`, `i18n/*.json`): no inline `onclick`; keep `sql-wasm.js` SRI `integrity` intact; keep locale JSON keys 1:1 (`en`/`th`); Rust engines emit i18n tokens (`[[@@key|...]]`) decoded in JS - don't hardcode Thai in Rust.
- Worker/R2/Live (`cloudflare/src/lib.rs`): strip `W/` and quotes from `If-None-Match` before R2 conditional gets (Wrangler R2 rejects quoted ETags); stream R2 bodies via `Response::from_stream(...)`; `GET /api/live` fetches Binance/Yahoo quotes (`Cache-Control: no-store`) while UI defaults to `Offline` mode; assets served via `ASSETS` binding with `run_worker_first = true`.
- `.gitattributes` enforces LF (`eol=lf`) for text; keep shell scripts LF. On Windows, the agent shell is PowerShell; prefer the `.ps1` scripts over `.sh`.

## Conventions / existing instructions
- **Naming (`kebab-case`):** For all new/`rebalance` work, use **`kebab-case` (`-`)** instead of `snake_case` (`_`) for **all** files, Cargo package names, and directories — including scripts (`.ps1`, `.sh`, `.py`), JS/web/WASM assets, and Rust source files (`engine-daily.rs`, `engine-crypto.rs`, `wasm-api.rs`, etc., mapped in `lib.rs` via `#[path = "..."]`). Keep `snake_case` only inside Rust for module/symbol identifiers (`pub mod engine_daily;`) or importable Python package names.
- Follow `GEMINI.md`: in Thai text/UI/docs use `ค่าธรรมเนียม` (never transliterate English "fee" as `ฟี...`); prefer natural Thai financial terms.
- **UI Styling — DaisyUI First (Always):** For every UI task, use DaisyUI's default components, classes, and theme tokens (`--color-*`, `bg-base-*`, `text-primary-content`, `table-pin-rows`, badges, etc.) first and as-is. Custom CSS is layout-only (sizes, spacing, scroll areas, sticky positioning, chart geometry) and must never override DaisyUI colors or component styles. No hardcoded hex/`rgb()`/palette colors anywhere in `rebalance/cloudflare/` — enforced by `rebalance/prep-data/scripts/check-ui-i18n.py`. If DaisyUI has a class or token for it, use that before writing any custom CSS.
- **Encoding & Multi-Language Text (`UTF-8`):** Keep all source/docs/UI/JSON/HTML files as **UTF-8 (no BOM, LF)** to support all languages (Thai, CJK, emoji, 20+ locales), and pass explicit UTF-8 encoding in Windows PowerShell/Python to prevent mojibake (`à¸¿`, `â†’`, `Ã—`). Use `Intl` formatters for locale-aware numbers/dates and verify Thai/symbol characters render correctly before finishing.
- **OpenCode Multi-Agent (`.opencode/agents/`):** `orchestrator` (`mode: primary`) + specialized subagents (`data-pipeline`, `engine-rust`, `frontend-ui`, read-only `spec-reviewer`). When running OpenCode on `rebalance/`, auto-delegate subtasks by domain (max 1–2 concurrent subagents on free tiers) and finish with `spec-reviewer`.
- No CI workflows or test runner config detected; verification is script-based (parity scripts above). Don't invent commands not present in scripts/manifests.
