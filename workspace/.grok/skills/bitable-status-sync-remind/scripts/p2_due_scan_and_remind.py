#!/usr/bin/env python3
"""P2 任务表 · 按主责人扫描到期/逾期，私信 + 写入 Agent 收件箱。

与多维表原生「记录到期提醒」互补：原生只推给人，不进 Grok 会话；
本脚本每日扫表，保证人+Agent 都能看到同一清单。

Usage:
  export LARK_CLI_NO_PROXY=1
  python3 p2_due_scan_and_remind.py \\
    [--horizon-days 2] [--overdue-max-days 60] \\
    [--remind-user-id ou_...] [--inbox PATH] \\
    [--dry-run] [--no-remind] [--today YYYY-MM-DD]
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

ENV = {**os.environ, "LARK_CLI_NO_PROXY": "1"}

DEFAULT_BASE = "UVtzbzTSta1eiMs0Fytcd4BIn7e"
DEFAULT_TABLE = "tblWV1bopvDT6DTr"
DEFAULT_OWNER = "ou_6bde3a204c8499a3b6c26677c7c9a070"
DEFAULT_VIEW = (
    "https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe"
    "?table=tblWV1bopvDT6DTr&view=vewPOJbBHY"
)
DEFAULT_INBOX = str(
    Path.home()
    / "feishu-grok-bridge/workspace/leader/inbox/P2_DUE_LATEST.md"
)
TERMINAL = {"已完成", "受阻"}


def run_cli(args: list[str], timeout: int = 90) -> dict[str, Any]:
    out = subprocess.check_output(args, env=ENV, stderr=subprocess.STDOUT, timeout=timeout)
    return json.loads(out)


def parse_day(v: Any) -> date | None:
    if not v:
        return None
    try:
        return datetime.strptime(str(v).strip()[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def status_of(rec: dict) -> str | None:
    st = rec.get("状态")
    if isinstance(st, list):
        return st[0] if st else None
    return st


def empty_text(v: Any) -> bool:
    if v is None:
        return True
    if isinstance(v, str) and not v.strip():
        return True
    return False


def load_owner_dated(
    base: str, table: str, owner_ou: str
) -> list[dict[str, Any]]:
    """Paginate all non-empty 预计完成时间* rows whose 主责人 contains owner_ou."""
    filt = json.dumps(
        {
            "logic": "and",
            "conditions": [
                ["主责人*", "contains", owner_ou],
                ["预计完成时间*", "isNotEmpty", True],
            ],
        },
        ensure_ascii=False,
    )
    rows: list[dict[str, Any]] = []
    offset = 0
    while True:
        d = run_cli(
            [
                "lark-cli",
                "base",
                "+record-list",
                "--as",
                "bot",
                "--base-token",
                base,
                "--table-id",
                table,
                "--filter-json",
                filt,
                "--limit",
                "200",
                "--offset",
                str(offset),
                "--format",
                "json",
                "--field-id",
                "3.1 公司目标",
                "--field-id",
                "编码",
                "--field-id",
                "状态",
                "--field-id",
                "进展",
                "--field-id",
                "交付物",
                "--field-id",
                "预计开始时间*",
                "--field-id",
                "预计完成时间*",
                "--field-id",
                "主责人*",
                "--field-id",
                "层级分类*",
                "--field-id",
                "任务/目标交付物要求*",
            ],
            timeout=120,
        )
        if not d.get("ok"):
            raise RuntimeError(json.dumps(d, ensure_ascii=False)[:800])
        fields = d["data"]["fields"]
        rids = d["data"].get("record_id_list") or []
        batch = d["data"]["data"]
        for i, row in enumerate(batch):
            rec = dict(zip(fields, row))
            rec["_id"] = rids[i] if i < len(rids) else f"off{offset}+{i}"
            rows.append(rec)
        if not d["data"].get("has_more") or not batch:
            break
        offset += len(batch)
    return rows


def classify(
    rows: list[dict[str, Any]],
    today: date,
    horizon_days: int,
    overdue_max_days: int,
) -> tuple[list[dict], list[dict], list[dict]]:
    """Return (overdue, due_today, upcoming) with _days_left / _end set."""
    overdue: list[dict] = []
    due_today: list[dict] = []
    upcoming: list[dict] = []
    for r in rows:
        st = status_of(r)
        if st in TERMINAL:
            continue
        end = parse_day(r.get("预计完成时间*"))
        if not end:
            continue
        days = (end - today).days
        r = dict(r)
        r["_end"] = end
        r["_days_left"] = days
        r["_start"] = parse_day(r.get("预计开始时间*"))
        if days < 0:
            if overdue_max_days >= 0 and (-days) > overdue_max_days:
                continue  # too old; avoid noise
            overdue.append(r)
        elif days == 0:
            due_today.append(r)
        elif days <= horizon_days:
            upcoming.append(r)
    key = lambda x: (x["_days_left"], str(x.get("编码") or ""), x.get("3.1 公司目标") or "")
    overdue.sort(key=key)
    due_today.sort(key=key)
    upcoming.sort(key=key)
    return overdue, due_today, upcoming


def miss_label(r: dict) -> str:
    miss = []
    if empty_text(r.get("进展")):
        miss.append("进展空")
    if empty_text(r.get("交付物")):
        miss.append("交付物空")
    return "、".join(miss) if miss else "进展/交付物已有"


def line_item(r: dict) -> str:
    code = r.get("编码") or "?"
    title = (r.get("3.1 公司目标") or "")[:72]
    end = r["_end"].isoformat()
    days = r["_days_left"]
    if days < 0:
        tag = f"逾期{abs(days)}天"
    elif days == 0:
        tag = "今日到期"
    else:
        tag = f"{days}天后到期"
    st = status_of(r) or "?"
    return (
        f"- **[{tag}]** {title or '（无标题）'}（编码 `{code}`）· {end} · [{st}]\n"
        f"  {miss_label(r)} · id=`{r['_id']}`"
    )


def build_markdown(
    today: date,
    view_url: str,
    owner_label: str,
    overdue: list[dict],
    due_today: list[dict],
    upcoming: list[dict],
    scanned: int,
) -> str:
    lines = [
        f"**P2 任务到期扫描**（{today.isoformat()}）",
        "",
        f"主责：{owner_label} · 已扫有完成日记录 **{scanned}** 条",
        f"[打开管理表]({view_url})",
        "",
        f"**今日到期（{len(due_today)}）**",
    ]
    if due_today:
        lines.extend(line_item(r) for r in due_today[:30])
    else:
        lines.append("- （无）")
    lines.append("")
    lines.append(f"**已逾期未完成（{len(overdue)}）**")
    if overdue:
        lines.extend(line_item(r) for r in overdue[:40])
        if len(overdue) > 40:
            lines.append(f"- …另有 {len(overdue)-40} 条")
    else:
        lines.append("- （无）")
    lines.append("")
    lines.append(f"**即将到期（{len(upcoming)}）**")
    if upcoming:
        lines.extend(line_item(r) for r in upcoming[:30])
    else:
        lines.append("- （无）")
    lines.append("")
    lines.append(
        "说明：本清单由 Grok Bot 定时扫 P2 表生成，"
        "与多维表原生「记录到期提醒」并行；Agent 会话可读同目录 inbox。"
    )
    return "\n".join(lines)


def write_inbox(
    path: str,
    today: date,
    md: str,
    overdue: list[dict],
    due_today: list[dict],
    upcoming: list[dict],
) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "today": today.isoformat(),
        "due_today": [
            {
                "code": r.get("编码"),
                "id": r["_id"],
                "end": r["_end"].isoformat(),
                "title": r.get("3.1 公司目标"),
                "status": status_of(r),
                "progress_empty": empty_text(r.get("进展")),
                "deliverable_empty": empty_text(r.get("交付物")),
            }
            for r in due_today
        ],
        "overdue": [
            {
                "code": r.get("编码"),
                "id": r["_id"],
                "end": r["_end"].isoformat(),
                "days_overdue": abs(r["_days_left"]),
                "title": r.get("3.1 公司目标"),
                "status": status_of(r),
            }
            for r in overdue
        ],
        "upcoming": [
            {
                "code": r.get("编码"),
                "id": r["_id"],
                "end": r["_end"].isoformat(),
                "days_left": r["_days_left"],
                "title": r.get("3.1 公司目标"),
                "status": status_of(r),
            }
            for r in upcoming
        ],
    }
    json_path = p.with_suffix(".json")
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    header = (
        f"# P2 到期收件箱（Agent 可读）\n\n"
        f"> 自动生成，勿手改正文；以最新一次扫描为准。\n"
        f"> generated: {payload['generated_at']}\n\n"
    )
    p.write_text(header + md + "\n", encoding="utf-8")
    print("inbox →", p)
    print("json  →", json_path)


def send_remind(user_id: str, markdown: str, dry: bool) -> bool:
    if dry:
        print("[dry-run] remind →", user_id)
        print(markdown[:2000])
        return True
    try:
        d = run_cli(
            [
                "lark-cli",
                "im",
                "+messages-send",
                "--as",
                "bot",
                "--user-id",
                user_id,
                "--markdown",
                markdown,
                "--format",
                "json",
            ],
            timeout=90,
        )
        ok = bool(d.get("ok"))
        print("remind ok=", ok)
        if not ok:
            print(json.dumps(d, ensure_ascii=False)[:600])
        return ok
    except subprocess.CalledProcessError as e:
        print("remind ERR", e.output.decode()[:500] if e.output else e)
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description="P2 due scan → DM + agent inbox")
    ap.add_argument("--base-token", default=DEFAULT_BASE)
    ap.add_argument("--table-id", default=DEFAULT_TABLE)
    ap.add_argument("--owner-ou", default=DEFAULT_OWNER)
    ap.add_argument("--owner-label", default="陈川Rayman")
    ap.add_argument("--view-url", default=DEFAULT_VIEW)
    ap.add_argument("--remind-user-id", default=DEFAULT_OWNER)
    ap.add_argument("--inbox", default=DEFAULT_INBOX)
    ap.add_argument("--horizon-days", type=int, default=2, help="upcoming window (days)")
    ap.add_argument(
        "--overdue-max-days",
        type=int,
        default=45,
        help="ignore overdue older than N days (-1=keep all)",
    )
    ap.add_argument("--today", default="", help="YYYY-MM-DD override")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-remind", action="store_true")
    ap.add_argument(
        "--quiet-if-empty",
        action="store_true",
        help="skip Feishu DM when no due/overdue/upcoming",
    )
    args = ap.parse_args()

    today = date.fromisoformat(args.today) if args.today else date.today()
    print(
        "today=",
        today.isoformat(),
        "horizon=",
        args.horizon_days,
        "dry=",
        args.dry_run,
    )

    rows = load_owner_dated(args.base_token, args.table_id, args.owner_ou)
    print("loaded", len(rows))
    overdue, due_today, upcoming = classify(
        rows, today, args.horizon_days, args.overdue_max_days
    )
    md = build_markdown(
        today,
        args.view_url,
        args.owner_label,
        overdue,
        due_today,
        upcoming,
        len(rows),
    )
    write_inbox(args.inbox, today, md, overdue, due_today, upcoming)

    report = {
        "today": today.isoformat(),
        "scanned": len(rows),
        "due_today": len(due_today),
        "overdue": len(overdue),
        "upcoming": len(upcoming),
        "due_today_codes": [r.get("编码") for r in due_today],
        "overdue_codes": [r.get("编码") for r in overdue],
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    Path("/tmp/p2_due_scan_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    total_alert = len(overdue) + len(due_today) + len(upcoming)
    if args.no_remind:
        return 0
    if args.quiet_if_empty and total_alert == 0:
        print("quiet: no alerts, skip DM")
        return 0
    if not args.remind_user_id:
        print("no remind-user-id")
        return 0
    ok = send_remind(args.remind_user_id, md, args.dry_run)
    return 0 if ok else 2


if __name__ == "__main__":
    sys.exit(main())
