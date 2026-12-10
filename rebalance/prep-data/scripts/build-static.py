#!/usr/bin/env python3
"""Copy the SPA into a self-contained static site (Phase 102).

The app has no server any more: `quant.sqlite` and the signal snapshots are
plain files under `public/data/`, so a static host (GitHub Pages, Cloudflare
Pages, Netlify, S3, nginx) can serve the folder as-is.

Usage (from the repository root):
    python rebalance/prep-data/scripts/build-static.py [--out DIR]

`--out` defaults to `rebalance/dist`. The output is git-ignored.
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[2]  # rebalance/
PUBLIC_DIR = APP_ROOT / "cloudflare" / "public"
DEFAULT_OUT = APP_ROOT / "dist"
DB_PATH = PUBLIC_DIR / "data" / "quant.sqlite"


def main() -> int:
    parser = argparse.ArgumentParser(description="Build the static site bundle.")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="output directory")
    args = parser.parse_args()

    out = Path(args.out).resolve()
    if not PUBLIC_DIR.is_dir():
        print(f"BLOCKED: public dir not found: {PUBLIC_DIR}")
        return 1
    if not DB_PATH.is_file():
        print(f"BLOCKED: {DB_PATH} missing - run prep-data/scripts/sync-data.ps1 first")
        return 1

    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(PUBLIC_DIR, out)

    # GitHub Pages runs Jekyll unless this marker exists; the other hosts ignore it.
    (out / ".nojekyll").write_text("", encoding="utf-8")

    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"STATIC SITE READY: {out}")
    print(f"  files: {sum(1 for _ in out.rglob('*') if _.is_file())}  bytes: {total}")
    print(f"  db   : {(out / 'data' / 'quant.sqlite').stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())