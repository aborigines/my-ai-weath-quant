#!/usr/bin/env python3
"""Rebalance Quant v2 - UI & i18n gate (SPEC section 8, gate 4).

Verifies, with Python stdlib only:
- JS syntax for public/js/*.js and wasm-bridge.js (via Node.js when available)
- en.json / th.json parse and 1:1 key parity
- every i18n key referenced by config/markets.json and Rust engine tokens exists in both locales
- config/markets.json and cloudflare/public/config/markets.json are byte-identical
- LF endings, no BOM, no mojibake (U+FFFD / common corrupted sequences)
- zero inline onclick= in public/, sql.js SRI integrity present
- zero dead DaisyUI v4 *-bordered classes in public/ and the JS Worker
- zero Thai characters in Rust sources (engine-wasm/src) and the JS Worker
- no leverage/liquidation fields in the spot-only crypto engine
"""

import json
import pathlib
import re
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "cloudflare" / "public"
THAI = re.compile(r"[\u0e00-\u0e7f]")
MOJIBAKE = ["à¸¿", "â†’", "Ã—", "\ufffd"]
failures = []


def check(label, ok, detail=""):
    print(("PASS" if ok else "FAIL"), "|", label, detail if detail else "")
    if not ok:
        failures.append(label)


def find_node():
    node = shutil.which("node")
    if node:
        return node
    appdata = pathlib.Path.home() / "AppData" / "Roaming" / "fnm" / "node-versions"
    matches = sorted(appdata.glob("*/installation/node.exe")) if appdata.exists() else []
    return str(matches[-1]) if matches else None


def main():
    # JS syntax
    node = find_node()
    js_files = sorted(PUBLIC.glob("js/*.js")) + [PUBLIC / "wasm-bridge.js"]
    if node:
        tmp = ROOT / "_check_tmp.mjs"
        all_ok = True
        for js in js_files:
            shutil.copy(js, tmp)
            res = subprocess.run([node, "--check", str(tmp)], capture_output=True, text=True)
            if res.returncode != 0:
                all_ok = False
                print("  JS syntax failed:", js.name, (res.stderr.strip().splitlines() or [""])[0][:160])
        tmp.unlink(missing_ok=True)
        check(f"JS syntax ({len(js_files)} modules via {pathlib.Path(node).name})", all_ok)
    else:
        print("WARN | node not found - JS syntax check skipped (install Node.js or fnm)")

    # JSON parse + parity
    en = json.loads((PUBLIC / "i18n" / "en.json").read_text(encoding="utf-8"))
    th = json.loads((PUBLIC / "i18n" / "th.json").read_text(encoding="utf-8"))
    check(f"i18n key parity en={len(en)} th={len(th)}", set(en) == set(th))

    # Config mirror parity: the shipped public copy must equal the source of truth
    root_cfg = ROOT / "config" / "markets.json"
    pub_cfg = PUBLIC / "config" / "markets.json"
    cfg_ok = root_cfg.exists() and pub_cfg.exists() and root_cfg.read_bytes() == pub_cfg.read_bytes()
    cfg_detail = ""
    if not cfg_ok:
        missing = [p.relative_to(ROOT).as_posix() for p in (root_cfg, pub_cfg) if not p.exists()]
        cfg_detail = (f"missing={missing}" if missing
                      else f"{root_cfg.relative_to(ROOT).as_posix()} != {pub_cfg.relative_to(ROOT).as_posix()}")
    check("markets.json mirror byte-identical", cfg_ok, cfg_detail)

    # Key coverage: config *_key values + dynamic region keys + Rust i18n("...") keys
    cfg = json.loads(root_cfg.read_text(encoding="utf-8"))
    need = {"region.th", "region.us", "region.global"}

    def walk(obj):
        if isinstance(obj, dict):
            for k, v in obj.items():
                if k.endswith("_key") and isinstance(v, str):
                    need.add(v)
                walk(v)
        elif isinstance(obj, list):
            for item in obj:
                walk(item)

    walk(cfg)
    for rs in (ROOT / "engine-wasm" / "src").rglob("*.rs"):
        need |= set(re.findall(r'"(eng\.[a-zA-Z0-9_.]+)"', rs.read_text(encoding="utf-8")))
    missing_en = sorted(k for k in need if k not in en)
    missing_th = sorted(k for k in need if k not in th)
    check("i18n key coverage (config + engine)", not missing_en and not missing_th,
          f"missing_en={missing_en} missing_th={missing_th}" if (missing_en or missing_th) else f"{len(need)} keys")

    # Text hygiene: BOM / CRLF / mojibake / onclick across public text files
    bad = []
    for p in sorted(PUBLIC.rglob("*")):
        # Phase 102 ships data/quant.sqlite inside public/ - binary files must not
        # be decoded by the text-hygiene scan.
        if p.is_dir() or p.suffix in {".wasm", ".sqlite", ".sqlite3", ".db", ".png", ".jpg", ".ico"}:
            continue
        raw = p.read_bytes()
        if raw.startswith(b"\xef\xbb\xbf"):
            bad.append(f"{p.relative_to(PUBLIC)}:BOM")
        if b"\r\n" in raw:
            bad.append(f"{p.relative_to(PUBLIC)}:CRLF")
        text = raw.decode("utf-8", errors="replace")
        for pat in MOJIBAKE:
            if pat in text:
                bad.append(f"{p.relative_to(PUBLIC)}:{pat!r}")
        if "onclick=" in text:
            bad.append(f"{p.relative_to(PUBLIC)}:onclick")
    check("encoding hygiene + zero onclick", not bad, "; ".join(bad[:8]))

    # Zero hardcoded colors: DaisyUI default tokens/utilities only
    pat_hex = re.compile(r"#[0-9a-fA-F]{3,8}\b")
    pat_fn = re.compile(r"\b(?:rgb|rgba|hsl|hsla)\(\s*-?[\d.]")  # numeric color literals only (dynamic token conversion is allowed)
    pat_cls = re.compile(
        r"\b(?:text|bg|border|ring)-(?:white|black)\b"
        r"|\b(?:bg|text|border|ring)-(?:blue|red|green|amber|gray|grey|slate|zinc|neutral|stone|orange|yellow|lime|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b"
    )
    color_bad = []
    scan_files = [f for f in PUBLIC.rglob("*") if f.is_file() and f.suffix in {".js", ".html"} and f.suffix != ".wasm"]
    for f in sorted(scan_files):
        text = f.read_text(encoding="utf-8")
        for pat in (pat_hex, pat_fn, pat_cls):
            if pat.search(text):
                color_bad.append(f"{f.relative_to(ROOT)}:{pat.pattern[:24]}")
    check("zero hardcoded colors (DaisyUI defaults only)", not color_bad, "; ".join(color_bad[:6]))

    # Zero dead DaisyUI v4 *-bordered classes (v5 inputs ship their border by default)
    pat_bordered = re.compile(r"\b(?:input|select|textarea|file-input)-bordered\b")
    bordered_bad = [f.relative_to(ROOT).as_posix() for f in sorted(scan_files)
                    if pat_bordered.search(f.read_text(encoding="utf-8"))]
    check("zero dead v4 *-bordered classes (DaisyUI v5)", not bordered_bad, "; ".join(bordered_bad[:6]))

    # SRI hash on the sql.js script tag
    index_html = (PUBLIC / "index.html").read_text(encoding="utf-8")
    check("sql-wasm.js SRI integrity", 'integrity="sha384-' in index_html and "sql-wasm.js" in index_html)
    check("echarts SRI integrity (Apache ECharts via CDN)", 'integrity="sha384-' in index_html and "echarts.min.js" in index_html)

    # Coarse-pointer tap targets: every interactive widget family that is not
    # already >= 2.5rem tall must appear in a min-height rule of the
    # @media (pointer: coarse) block. Selectors are matched exactly (comments
    # stripped, selector list split) so `.tab` cannot be satisfied by `.table`.
    coarse_match = re.search(r"@media\s*\(pointer:\s*coarse\)\s*\{(?P<body>.*?)\n\s{4}\}", index_html, re.S)
    coarse_body = coarse_match.group("body") if coarse_match else ""
    coarse_nc = re.sub(r"/\*.*?\*/", "", coarse_body, flags=re.S)
    minheight_sels: set[str] = set()
    for rule in re.finditer(r"(?P<sel>[^{}]+)\{(?P<decl>[^{}]*)\}", coarse_nc):
        if re.search(r"min-height\s*:\s*2\.5rem", rule.group("decl")):
            for sel in rule.group("sel").split(","):
                sel = " ".join(sel.split())
                if sel:
                    minheight_sels.add(sel)
    required_targets = [
        ".btn-sm", ".select-sm", ".input-sm",
        "[data-basket-chip]", "[data-chip-move]", "[data-info-topic]", "[data-dca-info]",
        ".tab", "summary", "#rq-sort-score", "#rq-sort-basket",
        "#rq-sweep-metric-cagr", "#rq-sweep-metric-maxdd", "[data-scenario-load]",
        "[data-scenario-del]", "[data-alert-dismiss]",
    ]
    missing_targets = [sel for sel in required_targets if sel not in minheight_sels]
    coarse_ok = bool(coarse_match) and not missing_targets
    coarse_detail = "" if coarse_ok else (
        f"missing min-height: {', '.join(missing_targets)}" if coarse_match else "no @media (pointer: coarse) block"
    )
    check("coarse-pointer tap targets (>=40px) cover all widgets", coarse_ok, coarse_detail)

    # No Thai in Rust sources
    thai_hits = []
    worker_js = ROOT / "cloudflare" / "src" / "index.js"
    if worker_js.exists():
        for i, line in enumerate(worker_js.read_text(encoding="utf-8").splitlines()):
            if THAI.search(line):
                thai_hits.append(f"cloudflare/src/index.js:{i + 1}")
    for rs in (ROOT / "engine-wasm" / "src").rglob("*.rs"):
        for i, line in enumerate(rs.read_text(encoding="utf-8").splitlines()):
            if THAI.search(line):
                thai_hits.append(f"{rs.relative_to(ROOT)}:{i + 1}")
    check("zero Thai in Rust", not thai_hits, "; ".join(thai_hits[:5]))

    # Spot-only crypto engine: no margin/leverage vocabulary
    crypto_src = (ROOT / "engine-wasm" / "src" / "engine-crypto.rs").read_text(encoding="utf-8").lower()
    forbidden = [w for w in ["leverage", "borrow_apr", "total_interest", "liq_count", "liq_dates", "low_maps"] if w in crypto_src]
    check("crypto engine spot-only (no margin fields)", not forbidden, f"found={forbidden}" if forbidden else "")

    if failures:
        print(f"UI & I18N CHECKS FAILED ({len(failures)})")
        return 1
    print("ALL UI & I18N CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
