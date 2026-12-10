# AGENTS.md

Spec-driven, AI-coded cross-asset momentum-rotation dashboard. One app: `rebalance/` (Wealth Rebalance SPA).
No root package manager, no CI, no test runner — the Python gates below are the verification. Do not invent
commands that are not in these scripts/manifests.

## Repo map
- `rebalance/config/markets.json` — single source of truth (markets/assets/fees/FX). The mirror
  `rebalance/cloudflare/public/config/markets.json` must stay byte-identical (gate-enforced).
- `rebalance/engine-wasm/` — crate `rebalance-quant-wasm`: `src/engine-daily.rs` (TH funds/US ETFs),
  `src/engine-crypto.rs` (4H spot), `src/common.rs`; raw-buffer ABI `runDaily`/`runCrypto`.
  The built artifact `rebalance/cloudflare/public/quant-wasm.wasm` **is committed** — rebuild and commit
  it with every engine change, or the SPA keeps running the old engine.
- `rebalance/prep-data/` — `sync-data.ps1|sh` (rebuilds `data/quant.sqlite` + `data/signals/`, then copies
  both into `cloudflare/public/data/`; `scripts/build-static.py` bundles the site into `dist/`).
- `rebalance/cloudflare/public/` — **static** ESM SPA (no worker, no API): `data/quant.sqlite` and
  `data/signals/latest.json` are committed files fetched relatively (no bundler, no npm deps; CDN
  scripts carry SRI `integrity`). Deploy target = `dist/` from `scripts/build-static.py`.
  The Cloudflare Worker files (`src/index.js`, `wrangler.toml`, `package.json`) are kept as an
  optional deploy surface serving the same `public/` folder.
- Docs: `rebalance/SPEC.md` (invariants), `rebalance/CHANGELOG.md` (one row per phase),
  `rebalance/PLAN-backlog.md` (status table), `rebalance/PLAN-*.md` (drafts),
  `.agents/skills/rebalance-quant/SKILL.md` (runbook).

## Gates (run in this order, from repo root, before any commit)
```powershell
cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
cd rebalance; .\engine-wasm\build-wasm.ps1; cd ..   # also copies quant-wasm.wasm into cloudflare/public
python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py   # must end: ALL SQLITE -> WASM MARKET CHECKS PASSED!
python rebalance\prep-data\scripts\check-ui-i18n.py           # must end: ALL UI & I18N CHECKS PASSED
python rebalance\prep-data\scripts\build-static.py            # must end: STATIC SITE READY
```
- Data build: `cd rebalance; .\prep-data\sync-data.ps1` (`-Fresh` re-download, `-NoNet` cache only) —
  it rebuilds the DB + signal snapshots and copies them into `cloudflare/public/data/`.
- Dev server: serve the static folder at `http://127.0.0.1:8787/` —
  `python -m http.server 8787 --directory rebalance/cloudflare/public` (no worker/wrangler any more).
- `verify-sqlite-to-wasm.py` needs Node on PATH (`BLOCKED: node not found`);
  `check-ui-i18n.py` only WARNs and silently skips its JS syntax check when node is missing — fix PATH
  rather than accepting that pass (fnm installs are auto-detected).
- PowerShell can abort `build-wasm.ps1` / make `cargo` look red: both write progress to stderr and the
  script runs with `$ErrorActionPreference='Stop'`, so a `NativeCommandError` kills the build *before*
  the wasm is copied (silent staleness). Check `$LASTEXITCODE`, and if it aborts run it as
  `Start-Process powershell -NoNewWindow -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','.\engine-wasm\build-wasm.ps1'`.

## Gate traps (hard failures, not warnings)
- Adding or removing an interactive widget needs three edits: the markup, the `@media (pointer: coarse)`
  block in `public/index.html` (`min-height: 2.5rem`), and `required_targets` in `check-ui-i18n.py`.
- Every UI string lives in both `en.json` and `th.json` with identical key sets; removing copy means
  removing the key from both (key count changes every phase — never hardcode it).
- The parity runner sends one fixed query per market (capital/top_k/rebal_days/trigger/buffer/cash) in
  Calendar **and** Signal — DCA, deposits and fee overrides are **not** covered, so behavior changes there
  need their own assertion.

## Engine behavior that surprises
- DCA is **month-level**, not per rebalance: injected when the calendar month changes and **skipped in the
  anchor month**; crypto additionally spreads the monthly DCA across current positions when the bar is not
  a rebalance bar.
- `deposits` (`"YYYY-MM:amount"` CSV) already flows end-to-end (engine → `depositsToQueryString` →
  `main.js`) but has no UI.
- `scores` omits assets without enough history, so the Momentum table can legitimately list fewer rows than
  the selected basket.
- Recommendation amounts are last-bar equity × weight, not initial capital × weight.
- Engine JSON is **not byte-deterministic** across rebuilds: equal-weight `targets[]` / benchmark order
  follows HashMap iteration and the crypto benchmark sums floats in that order. Never use a full-JSON hash
  as a no-regression oracle — compare printed KPIs or per-field tolerances.

## Frontend rules (gate- and review-enforced)
- DaisyUI v5 defaults/tokens only, custom CSS layout-only, Flowbite inline outline SVG icons, Apache ECharts
  themed from `--color-*` at render time, no inline `onclick`, no hardcoded colors (Tailwind palette classes
  count as hardcoded).
- Mobile-first: no horizontal page overflow, coarse-pointer targets ≥40px, text ≥12px (badge glyphs exempt),
  nothing hover-only, `grid-cols-2` pairs with no orphan cells, `.mono-num` on every figure.
- Per-market simulation settings persist in `localStorage['rq_sim_v3']` (the legacy `rq_v2_sim` cookie is
  migrated once on boot, then deleted; the cookie is read/written again only when `localStorage` throws).
  Theme/lang/FX/currency/mode and the analysis-panel fold state stay in `rq2_*` cookies. Share links carry a fixed key subset
  (`SETTINGS_KEYS` in `share.js`) in `#s=<base64url>`, applied at boot through `sanitizeSettings`; extend
  that subset when adding a persisted setting. The URL always mirrors the active setup (the payload also
  carries `cur`): mutations push one debounced history entry, `popstate` re-applies it, boot normalises
  with `replaceState` — go through `persistSim()` in `main.js`, never `saveSim()` directly.
- Renaming an asset `id` needs both `markets.json` copies plus a legacy alias in `sanitizeSettings()`
  (`state.js`), otherwise saved baskets silently drop the asset.
- Trigger mode: Calendar opens Advanced and Signal folds it, only on an actual switch (`modeChanged`).

## Conventions
- `kebab-case` for new files, directories and Rust sources (`engine-daily.rs`, mapped in `lib.rs` via
  `#[path]`); `snake_case` only for Rust/Python identifiers.
- Thai copy: `GEMINI.md` is auto-loaded (`opencode.jsonc` → `instructions`) — use `ค่าธรรมเนียม`, never `ฟี`.
- UTF-8 without BOM, LF endings (`.editorconfig` + `.gitattributes`; `*.wasm`/`*.sqlite` are binary).
- Shell is PowerShell on Windows: `head`/`tail` do not exist (use `Select-Object -First/-Last`); Thai text
  renders as `?` in tool output and printing Thai from Python raises `UnicodeEncodeError` on cp1252 —
  inspect it with `python -X utf8` and `ascii()`.

## Definition of done
`SPEC.md` + a `CHANGELOG.md` phase row + the `PLAN-backlog.md` status row + `SKILL.md` when commands/gates
change + all gates green + browser check at the static dev server on desktop and mobile; then `spec-reviewer`, which blocks
on missing doc sync.

## Hard limits
- **Publishing is gated**: never enable GitHub Pages, run a deploy, or publish `dist/` without explicit
  approval in the current conversation. Pushing code to `main` is normal; the Pages workflow only runs
  once Pages is enabled (Settings → Pages → Source: GitHub Actions).
- Never commit generated artifacts: `prep-data/data/`, `engine-wasm/target/`, `dist/`, `__pycache__/`,
  `node_modules/` — but **do** commit `cloudflare/public/quant-wasm.wasm` **and**
  `cloudflare/public/data/quant.sqlite` (+ `data/signals/*.json`), which the static site serves.
- Subagents: `orchestrator` (primary) + `data-pipeline` / `engine-rust` / `frontend-ui` / `spec-reviewer`;
  failover chains live in `.opencode/opencode.jsonc` and `.opencode/opencode-fallback.jsonc` (keep both in
  sync); run one subagent at a time.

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