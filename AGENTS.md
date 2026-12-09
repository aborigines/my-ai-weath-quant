# AGENTS.md

## Repo map (read these before guessing)
- Spec-driven, AI-coded cross-asset momentum-rotation repo (`wealth-rebalance-dashboard`, no root package manager). Primary app: `rebalance/` (**Wealth Rebalance** production web dashboard).
- `rebalance/` layout: `config/markets.json` (single source of truth) -> `engine-wasm/` (Rust WASM engines, `rebalance-quant-wasm` crate) -> `prep-data/` (market sync + `quant.sqlite` builder + parity checks) -> `cloudflare/` (dependency-free JavaScript worker in `src/index.js`, static SPA in `public/`). See `rebalance/README.md` and `rebalance/SPEC.md` for the authoritative flow and product spec.
- Agent skill runbooks live in `.agents/skills/*/SKILL.md`; `GEMINI.md` contains mandatory Thai terminology rules (apply to any Thai copy/UI/docs).

## Commands (run from repo root unless noted)
- `rebalance` WASM engine (from `rebalance/`): `.\engine-wasm\build-wasm.ps1` (Windows) / `./engine-wasm/build-wasm.sh` (bash). Builds `wasm32-unknown-unknown --release` and copies `quant-wasm.wasm` to `cloudflare/public/quant-wasm.wasm`.
- Data/parity (from `rebalance/`): `.\prep-data\sync-r2.ps1` (syncs/builds `prep-data/data/quant.sqlite`; add `-Upload -Bucket quant-rotation-data` to push R2). Verify: `python .\prep-data\scripts\verify-sqlite-to-wasm.py` (SQLite -> WASM parity for every market in both Calendar and Signal modes) and `python .\prep-data\scripts\check-ui-i18n.py` (must end with `ALL UI & I18N CHECKS PASSED`).
- Cloudflare worker (from `rebalance/cloudflare`): `npx wrangler dev` (local; first time seed local R2: `npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local`). Deploy: `npx wrangler deploy` (gated — see **Production Is Gated** below).
- Rust check (when changing WASM engines): `cd rebalance/engine-wasm && cargo check --target wasm32-unknown-unknown`.

## Project-specific gotchas
- Generated/cached artifacts are gitignored and should not be committed: `rebalance/prep-data/data/`, `*.sqlite*`, Rust `target/`, `__pycache__/`, `.wrangler/`, `node_modules/`.
- `rebalance` behavior is parity-sensitive across the Python data pipeline/manual expectations, Rust WASM engines (`engine-wasm/src/engine-daily.rs` + `engine-crypto.rs` + `common.rs`), `config/markets.json`, and the Cloudflare SPA/worker. For engine/strategy changes, rebuild WASM and run `verify-sqlite-to-wasm.py` plus `check-ui-i18n.py`; keep default Signal-Driven/Momentum behavior backward-compatible unless intentionally changing verified outputs.
- Frontend (`rebalance/cloudflare/public/index.html`, `js/*.js`, `i18n/*.json`): no inline `onclick`; keep `sql-wasm.js`/`echarts` SRI `integrity` intact; keep locale JSON keys 1:1 (`en`/`th`); Rust engines emit i18n tokens (`[[@@key|...]]`) decoded in JS - don't hardcode Thai in Rust.
- Worker/R2/Live (`rebalance/cloudflare/src/index.js`, dependency-free JavaScript): `/api/db` serves `quant.sqlite` from R2 (stream + ETag), `/api/live?market=<id>` fetches config-driven Binance/Yahoo quotes (`Cache-Control: no-store`) while UI defaults to `Offline` mode; optional `QUANT_PASS`/`AUTH_SECRET` HMAC cookie auth guards `/api/*` and static assets.
- `.gitattributes` enforces LF (`eol=lf`) for text; keep shell scripts LF. On Windows, the agent shell is PowerShell; prefer the `.ps1` scripts over `.sh`.

## Conventions / existing instructions
- **Naming (`kebab-case`):** For all new/`rebalance` work, use **`kebab-case` (`-`)** instead of `snake_case` (`_`) for **all** files, Cargo package names, and directories — including scripts (`.ps1`, `.sh`, `.py`), JS/web/WASM assets, and Rust source files (`engine-daily.rs`, `engine-crypto.rs`, `wasm-api.rs`, etc., mapped in `lib.rs` via `#[path = "..."]`). Keep `snake_case` only inside Rust for module/symbol identifiers (`pub mod engine_daily;`) or importable Python package names.
- Follow `GEMINI.md`: in Thai text/UI/docs use `ค่าธรรมเนียม` (never transliterate English "fee" as `ฟี...`); prefer natural Thai financial terms.
- **UI Styling — DaisyUI First (Always):** For every UI task, use DaisyUI v5's default components, classes, and theme tokens (`--color-*`, `bg-base-*`, `text-primary-content`, `table-pin-rows`, badges, etc.) first and as-is. Custom CSS is layout-only (sizes, spacing, scroll areas, sticky positioning, chart geometry) and must never override DaisyUI colors or component styles. No hardcoded hex/`rgb()`/palette colors anywhere in `rebalance/cloudflare/` — enforced by `rebalance/prep-data/scripts/check-ui-i18n.py`. In DaisyUI v5, `input`/`select`/`textarea` ship their border by default (never use dead v4 `*-bordered` classes; use `<label class="input">` wrapper for labeled/icon inputs). If DaisyUI has a class or token for it, use that before writing any custom CSS.
- **Icons — Flowbite Icons (SVG):** All UI icons must be inline SVG copies from Flowbite Icons (outline set, `currentColor`, stroke-width 2, round caps/joins) — never text glyphs or hand-drawn paths. Keep `aria-hidden="true"` on decorative icons and `aria-label` on icon-only buttons.
- **Charts — Apache ECharts:** All charts must use Apache ECharts (CDN with SRI `integrity="sha384-..."`), themed from DaisyUI tokens read at render time (`--color-*` via `getComputedStyle`; convert `oklch` to `rgba` via canvas pixel read for gradients). No hand-rolled SVG/canvas chart code.
- **Responsive / Mobile Web & Layout Proportions (Always):** Mobile-first layout — below `lg` stack controls above results full-width; no fixed pixel columns squeeze content. No horizontal page overflow at any width (375px to widescreen): wide content scrolls inside its own card/container, never the page. Touch targets at least 40px on coarse pointers (`@media (pointer: coarse)`), while keeping desktop inline info buttons proportional (`size-3.5` in `w-5 h-5 min-h-5 rounded-full`, never `w-10 h-10` beside labels). Zero orphan grid cells (`grid-cols-2` for pairs; single selects full-width below). Keep basket chips as compact single-line `rounded-full` pills (`title` tooltip for roles), combine Regime + Target Allocations into a cohesive Decision Hero Card (`border-l-4` Bull/Bear accent), and apply `.mono-num` (`tabular-nums`) to all financial figures. Nothing hover-only — every action must work by tap/click. Verify each UI change at a mobile width and on desktop before finishing.
- **Trigger Mode ↔ Advanced (`rebalance`):** Selecting `Calendar` auto-opens the Advanced `<details>` and selecting `Signal-Driven` folds it — only on an actual mode switch (guard with a `modeChanged` check in `controls.js`); re-tapping the active mode must not fight a manually toggled Advanced section. Initial render derives open state from the saved trigger mode.
- **Asset-id Renames (`markets.json`):** When renaming an asset `id` in `rebalance`, update both identical copies (`rebalance/config/markets.json` + `rebalance/cloudflare/public/config/markets.json`) together, and add a legacy alias in `sanitizeSettings()` (`state.js`) so cookie-saved baskets migrate instead of silently dropping the asset. Keep `data_symbol`/fees unchanged unless the rename is meant to change them.
- **Local Verification Server:** The user's dev server runs at `http://127.0.0.1:8787/` — verify UI changes there (hard-reload to bypass module cache); do not start ad-hoc python/static test servers unless 8787 is unreachable.
- **Production Is Gated (default: local-only):** Never run `npx wrangler deploy`, `sync-r2.ps1 -Upload`, or any production R2 write (`wrangler r2 object put` without `--local`) unless the user explicitly approves that deploy/upload in the current conversation. Default verification and data work stay on `wrangler dev --local` + the local R2 seed; a plan listing production prerequisites is not approval to perform them.
- **Encoding & Multi-Language Text (`UTF-8`):** Keep all source/docs/UI/JSON/HTML files as **UTF-8 (no BOM, LF)** to support all languages (Thai, CJK, emoji, 20+ locales), and pass explicit UTF-8 encoding in Windows PowerShell/Python to prevent mojibake (`à¸¿`, `â†’`, `Ã—`). Use `Intl` formatters for locale-aware numbers/dates and verify Thai/symbol characters render correctly before finishing.
- **OpenCode Multi-Agent (`.opencode/agents/`):** `orchestrator` (`mode: primary`) + specialized subagents (`data-pipeline`, `engine-rust`, `frontend-ui`, read-only `spec-reviewer`). Auto-delegate subtasks by domain (max 1 concurrent subagent — keep delegations sequential), sync affected docs (`rebalance/CHANGELOG.md`, `rebalance/SPEC.md`, `.agents/skills/rebalance-quant/SKILL.md`, `rebalance/README.md`, root `README.md`), and finish with `spec-reviewer` (which blocks on missing doc sync). Model failover: per-agent `fallback_models` chains live in `.opencode/opencode.jsonc`; `.opencode/opencode-fallback.jsonc` is the project-level pool (plan models first, then free models) used on 429/quota exhaustion — keep both in sync when changing agent models.
- No CI workflows or test runner config detected; verification is script-based (parity scripts above). Don't invent commands not present in scripts/manifests.

<!-- BEGIN opencode-rag -->
## Code Navigation

OpenCodeRAG indexes this workspace.

- First move, every task: `search_semantic` goes IN the first tool batch - an orientation call may share that batch, it never precedes it.
- Re-search when the working area changes: one search per area, not one per task.
- Authoritative elsewhere? When another system owns the current copy (source control, an MCP server, a database, an API), fetch it there first - `search_semantic` covers the local mirror and cross-cutting questions.
- A weak result is a lead, not an answer: read the printed relevance, then verify with `read` before concluding.

Tools: `search_semantic` finds code by meaning - use it before grep; `get_file_skeleton` before reading a file; `find_usages` before editing a symbol; `describe_image` for images, never raw bytes; `recall_quirks` / `add_quirk` / `update_quirk` / `delete_quirk` for experiential memory. Signatures live in the tool schema, not here.

A search that returns nothing useful usually means the workspace is not indexed: run `opencode-rag index` (or `opencode-rag status` to check).

Quirks: call `add_quirk` after resolving a failed build/test/type-check, an undocumented constraint, or a gotcha that cost more than one attempt; `update_quirk`/`delete_quirk` instead of storing a contradicting duplicate.

### Long-running commands
- Any `shell` call expected to take more than 30s MUST set `background: true` (returns immediately; the session is notified on completion) or set an explicit `timeout` (ms).
- Default foreground timeout: 120000ms. Never run builds/tests/indexes in the foreground beyond 30s; if a call is already running, press Ctrl+B to background it (OpenCode: `session.background`).
- OpenCodeRAG measures foreground shell duration and records a quirk when a call exceeds the threshold, so repeated foreground runs become visible.

The full protocol (decision tree, proactive triggers, anti-patterns) is injected into the system prompt by the plugin - `openCode.injectSystemPrompt`. Do not restate it here.
<!-- END opencode-rag -->
