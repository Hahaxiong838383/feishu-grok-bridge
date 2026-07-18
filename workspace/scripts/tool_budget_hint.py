#!/usr/bin/env python3
"""Print soft tool-budget hints for agent tasks (cost-aware, advisory only)."""
from __future__ import annotations

import argparse

BUDGETS = {
    "simple": {"max_tools": 15, "max_same_fail": 2, "memory": "NoOp"},
    "normal": {"max_tools": 40, "max_same_fail": 3, "memory": "PlanInject+浅检索"},
    "heavy": {"max_tools": 80, "max_same_fail": 3, "memory": "Retrieve+可 Consolidate"},
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "tier",
        nargs="?",
        default="normal",
        choices=list(BUDGETS),
        help="task budget tier",
    )
    ap.add_argument("--used", type=int, default=0, help="tools already used this task")
    args = ap.parse_args()
    b = BUDGETS[args.tier]
    left = max(0, b["max_tools"] - args.used)
    status = "OK"
    if args.used >= b["max_tools"]:
        status = "EXCEEDED — stop expanding; summarize + ask user"
    elif args.used >= int(b["max_tools"] * 0.8):
        status = "WARN — near budget; prefer verify/handoff over new probes"
    print(f"tier={args.tier} used={args.used} max={b['max_tools']} left={left}")
    print(f"same_fail_circuit={b['max_same_fail']}")
    print(f"memory_policy={b['memory']}")
    print(f"status={status}")
    return 2 if status.startswith("EXCEEDED") else 0


if __name__ == "__main__":
    raise SystemExit(main())
