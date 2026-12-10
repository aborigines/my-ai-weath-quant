# Wealth Rebalance

[![Spec-Driven](https://img.shields.io/badge/workflow-Spec--Driven-blue)](rebalance/SPEC.md)
[![AI-Coded](https://img.shields.io/badge/built%20with-AI--Coded-purple)](AGENTS.md)
[![Spot Only](https://img.shields.io/badge/mode-100%25%20Spot%20%7C%20Dashboard%20Only-green)](rebalance/SPEC.md)
[![License](https://img.shields.io/badge/license-Apache%202.0-lightgrey)](LICENSE)

> **Repo:** `wealth-rebalance-dashboard` · **Spec-driven, AI-coded** multi-market Dual Momentum Rebalance Dashboard (Manual Execution — 100% Spot-Only).

Covers **Thai Mutual Funds**, **US ETFs**, and **Crypto 4H** in one unified offline-first web app powered by **Cloudflare Workers (JavaScript) + R2 (`quant.sqlite`) + Rust WebAssembly (`rebalance-quant-wasm`) + SQLite WASM (`sql.js`) + Tailwind v4 / DaisyUI v5 + Apache ECharts**.

---

## Architecture

```text
rebalance/config/markets.json (Single Source of Truth)
        │
        ├──▶ prep-data/sync-sqlite.py  ──▶ quant.sqlite (R2, schema v2)
        ├──▶ engine-wasm/ (Rust WASM)  ──▶ quant-wasm.wasm (Daily + Crypto 4H Spot)
        ├──▶ cloudflare/src/index.js   ──▶ /api/db (R2+ETag) · /api/live · /api/signal · Auth · ASSETS
        └──▶ cloudflare/public/        ──▶ Vanilla ESM + DaisyUI v5 + ECharts + EN/TH i18n
```

---

## Project Structure

| Path | Role | Docs |
|---|---|---|
| `rebalance/` | **Wealth Rebalance** Web Dashboard — config-driven multi-market SPA (`Rebalance` + `SQLite Search`), Offline-First (IndexedDB) + on-demand `/api/live`, `Signal-Driven` & `Calendar` rebalance modes, plus the browser-side feature pack: drawdown/risk KPIs, Excel export, share links, target allocation card, per-month DCA plan, signal alerts (local baseline + manual-sync server snapshots), parameter sweep, scenario compare — settings & feature state browser-local (`localStorage` `rq_sim_v3`, Phase 100.0; theme/lang/FX prefs in `rq2_*` cookies) | [README](rebalance/README.md) · [SPEC](rebalance/SPEC.md) · [CHANGELOG](rebalance/CHANGELOG.md) |
| `.agents/skills/` | Agent skill runbook (`rebalance-quant`) | [rebalance-quant](.agents/skills/rebalance-quant/SKILL.md) |
| `.opencode/agents/` | Multi-agent roles (`orchestrator`, `data-pipeline`, `engine-rust`, `frontend-ui`, `spec-reviewer`) for OpenCode | [orchestrator](.opencode/agents/orchestrator.md) |
| `.opencode/*.jsonc` | OpenCode model config: per-agent `fallback_models` chains (`opencode.jsonc`) + project-level failover pool on 429/quota exhaustion (`opencode-fallback.jsonc`, plan models first then free pool) | [opencode.jsonc](.opencode/opencode.jsonc) · [opencode-fallback.jsonc](.opencode/opencode-fallback.jsonc) |
| `AGENTS.md` / `GEMINI.md` | Agent ground rules, verification gates, and Thai financial terminology rules | [AGENTS.md](AGENTS.md) · [GEMINI.md](GEMINI.md) |

---

## Quickstart (Windows PowerShell)

```powershell
cd rebalance

# 1) Sync Yahoo/Binance bars + official fund NAV into local quant.sqlite (add -Fresh to re-download, -NoNet for cache-only)
#    Also recomputes local signal snapshots (prep-data/data/signals/) on every sync
.\prep-data\sync-r2.ps1

# 2) Build the Rust WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3) Run verification gates (Node.js required for WASM parity & JS checks)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4) Local dev server at http://127.0.0.1:8787/ (first time: seed local R2)
cd cloudflare
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
npx wrangler r2 object put quant-rotation-data/signals/latest.json --file ..\prep-data\data\signals\latest.json --local
npx wrangler dev

# Deploy worker + static assets to Cloudflare (GATED — explicit user approval required)
npx wrangler deploy
```
*(Optional private mode: set a `QUANT_PASS` / `AUTH_SECRET` secret — `/api/*` and static assets then require the `quant_auth` HMAC cookie in `rebalance/cloudflare/src/index.js`.)*

---

## Spec-Driven & AI-Coded Workflow

This repository is engineered to be developed and maintained directly with AI coding agents:
1. **[rebalance/SPEC.md](rebalance/SPEC.md)** — Compact, agent-first source of truth with top-level `MUST / MUST NOT` invariants mapped 1:1 to agent domains.
2. **[AGENTS.md](AGENTS.md) & [.agents/skills/](.agents/skills/rebalance-quant/SKILL.md)** — Repository commands, UI/UX ground rules (DaisyUI-first, Apache ECharts, Flowbite SVG, mobile-first), and strict verification gates.
3. **Script-Enforced Quality Gates** — `cargo check --target wasm32-unknown-unknown`, `cargo test`, `node --check`, `verify-sqlite-to-wasm.py`, and `check-ui-i18n.py` guarantee parity, engine fixtures, zero hardcoded colors, SRI integrity, and 1:1 EN/TH localization before every commit.

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
