#!/usr/bin/env python3
"""Session-end memory defrag scanner for workspace plans/ (MemDefrag external analog).

Default: report-only. Does not delete files.
Usage:
  python3 scripts/session_defrag.py
  python3 scripts/session_defrag.py --plans-dir plans
"""
from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

REC_RE = re.compile(r"\brec[a-zA-Z0-9]{8,}\b")
OU_RE = re.compile(r"\bou_[a-f0-9]{16,}\b")


def main() -> int:
    ap = argparse.ArgumentParser(description="Scan plans for fragmentation signals")
    ap.add_argument(
        "--plans-dir",
        type=Path,
        default=None,
        help="plans directory (default: <workspace>/plans)",
    )
    ap.add_argument(
        "--workspace",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="workspace root",
    )
    args = ap.parse_args()
    plans = args.plans_dir or (args.workspace / "plans")
    if not plans.is_dir():
        print(f"[defrag] no plans dir: {plans}", file=sys.stderr)
        return 1

    files = sorted(p for p in plans.iterdir() if p.suffix == ".md" and p.is_file())
    rec_map: dict[str, list[str]] = defaultdict(list)
    stale_hints: list[str] = []
    sizes: list[tuple[int, str]] = []

    for p in files:
        text = p.read_text(encoding="utf-8", errors="replace")
        sizes.append((len(text), p.name))
        for rec in set(REC_RE.findall(text)):
            rec_map[rec].append(p.name)
        # soft stale signals
        if "待搬" in text and "已搬完" in text:
            stale_hints.append(f"{p.name}: 同时含「待搬」与「已搬完」— 检查进度段是否过期")
        if p.name == "_active-handoff.md" and len(text) > 4000:
            stale_hints.append(f"{p.name}: handoff 过长(>{4000}字)，应压成可重生快照")
        if text.count("TODO") + text.count("待确认") > 8:
            stale_hints.append(f"{p.name}: TODO/待确认 较多，考虑 Consolidate")

    print(f"# session_defrag report  {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}")
    print(f"plans_dir: {plans}")
    print(f"files: {len(files)}")
    print()
    print("## Size (chars)")
    for n, name in sorted(sizes, reverse=True):
        flag = " ⚠ large" if n > 15000 else ""
        print(f"  {n:6d}  {name}{flag}")

    multi = {k: v for k, v in rec_map.items() if len(v) > 1}
    print()
    print(f"## record_id appearing in multiple files: {len(multi)}")
    for rec, names in sorted(multi.items(), key=lambda x: -len(x[1]))[:30]:
        print(f"  {rec}  →  {', '.join(names)}")
    if len(multi) > 30:
        print(f"  … +{len(multi) - 30} more")

    print()
    print("## Stale / consolidate hints")
    if not stale_hints:
        print("  (none)")
    else:
        for h in stale_hints:
            print(f"  - {h}")

    print()
    print("## Recommended actions (manual)")
    print("  1. 权威交接保留一份；重复 rec 以最新 *-bitable.md 为准")
    print("  2. 更新 feishu-migration-conventions.md 进度表，删矛盾「待搬」")
    print("  3. handoff 只用 SESSION_HANDOFF_TEMPLATE，勿贴全文")
    print("  4. 新规则写入 BEHAVIORAL_RULES.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
