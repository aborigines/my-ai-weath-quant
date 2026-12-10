# Wealth Rebalance

[![Spec-Driven](https://img.shields.io/badge/workflow-Spec--Driven-blue)](rebalance/SPEC.md)
[![AI-Coded](https://img.shields.io/badge/built%20with-AI--Coded-purple)](AGENTS.md)
[![Spot Only](https://img.shields.io/badge/mode-100%25%20Spot%20%7C%20Dashboard%20Only-green)](rebalance/SPEC.md)
[![License](https://img.shields.io/badge/license-Apache%202.0-lightgrey)](LICENSE)

> **Repo:** `wealth-rebalance-dashboard` · **Spec-driven, AI-coded** multi-market Dual Momentum Rebalance Dashboard (Manual Execution — 100% Spot-Only).

Covers **Thai Mutual Funds**, **US ETFs**, and **Crypto 4H** in one unified offline-first web app powered by **Rust WebAssembly (`rebalance-quant-wasm`) + SQLite WASM (`sql.js`) + Tailwind v4 / DaisyUI v5 + Apache ECharts** - shipped as a **static site** (GitHub Pages / Cloudflare Pages / any static host) with no server or API.

---

## Architecture

```text
rebalance/config/markets.json (Single Source of Truth)
        │
        ├──▶ prep-data/sync-data.ps1 ─▶ quant.sqlite + signals/*.json ─▶ public/data/ (committed)
        ├──▶ engine-wasm/ (Rust)      ─▶ quant-wasm.wasm (Daily + Crypto 4H Spot)
        └──▶ public/ (static SPA)     ─▶ Vanilla ESM + DaisyUI v5 + ECharts + EN/TH i18n
                                        deploy: build-static.py ─▶ dist/ ─▶ GitHub Pages / Cloudflare Pages
```

---

## Project Structure

| Path | Role | Docs |
|---|---|---|
| `rebalance/` | **Wealth Rebalance** Web Dashboard — config-driven multi-market SPA (`Rebalance` + `SQLite Search`), Offline-First (IndexedDB-cached `quant.sqlite` served as a static file), `Signal-Driven` & `Calendar` rebalance modes, plus the browser-side feature pack: drawdown/risk KPIs, Excel export, share links, per-month DCA plan, signal alerts (local baseline + manual-sync server snapshots), parameter sweep, scenario compare — settings & feature state browser-local (`localStorage` `rq_sim_v3`, Phase 100.0; theme/lang/FX prefs in `rq2_*` cookies) | [README](rebalance/README.md) · [SPEC](rebalance/SPEC.md) · [CHANGELOG](rebalance/CHANGELOG.md) |
| `.agents/skills/` | Agent skill runbook (`rebalance-quant`) | [rebalance-quant](.agents/skills/rebalance-quant/SKILL.md) |
| `.opencode/agents/` | Multi-agent roles (`orchestrator`, `data-pipeline`, `engine-rust`, `frontend-ui`, `spec-reviewer`) for OpenCode | [orchestrator](.opencode/agents/orchestrator.md) |
| `.opencode/*.jsonc` | OpenCode model config: per-agent `fallback_models` chains (`opencode.jsonc`) + project-level failover pool on 429/quota exhaustion (`opencode-fallback.jsonc`, plan models first then free pool) | [opencode.jsonc](.opencode/opencode.jsonc) · [opencode-fallback.jsonc](.opencode/opencode-fallback.jsonc) |
| `AGENTS.md` / `GEMINI.md` | Agent ground rules, verification gates, and Thai financial terminology rules | [AGENTS.md](AGENTS.md) · [GEMINI.md](GEMINI.md) |

---

## Quickstart (Windows PowerShell)

```powershell
cd rebalance

# 1) Rebuild quant.sqlite + signal snapshots and publish them into cloudflare/public/data/
#    (add -Fresh to re-download, -NoNet for cache-only)
.\prep-data\sync-data.ps1

# 2) Build the Rust WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3) Run verification gates (Node.js required for WASM parity & JS checks)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4) Serve the static site (no worker, no API) at http://127.0.0.1:8787/
python -m http.server 8787 --directory cloudflare\public

# 5) Build the deployable folder (adds .nojekyll, ready for GitHub/Cloudflare Pages)
python .\prep-data\scripts\build-static.py
```

---

## Spec-Driven & AI-Coded Workflow

This repository is engineered to be developed and maintained directly with AI coding agents:
1. **[rebalance/SPEC.md](rebalance/SPEC.md)** — Compact, agent-first source of truth with top-level `MUST / MUST NOT` invariants mapped 1:1 to agent domains.
2. **[AGENTS.md](AGENTS.md) & [.agents/skills/](.agents/skills/rebalance-quant/SKILL.md)** — Repository commands, UI/UX ground rules (DaisyUI-first, Apache ECharts, Flowbite SVG, mobile-first), and strict verification gates.
3. **Script-Enforced Quality Gates** — `cargo check --target wasm32-unknown-unknown`, `cargo test`, `verify-sqlite-to-wasm.py`, and `check-ui-i18n.py` (which also runs `node --check` over every module) guarantee parity, engine fixtures, zero hardcoded colors, SRI integrity, and 1:1 EN/TH localization before every commit.

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
