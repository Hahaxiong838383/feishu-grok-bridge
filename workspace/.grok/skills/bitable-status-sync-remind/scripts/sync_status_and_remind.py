#!/usr/bin/env python3
"""Sync bitable 状态 by 起止时间, then Feishu-DM owner about 进展/交付物 updates.

Usage (from any cwd; needs lark-cli + LARK_CLI_NO_PROXY=1 for Feishu direct):

  python3 sync_status_and_remind.py \\
    --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \\
    --table-id tblWV1bopvDT6DTr \\
    --l0 recvcv569SzdwV \\
    --view-url 'https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr&view=vewHHFfTk4' \\
    --remind-user-id ou_6bde3a204c8499a3b6c26677c7c9a070 \\
    [--today 2026-07-20] [--dry-run] [--no-remind] [--include-history]

Rules (status options: 未开始 / 进行中 / 已完成 / 受阻):
  - 已完成 / 受阻: never auto-change
  - no dates: skip
  - today < start → 未开始
  - start ≤ today ≤ end → 进行中
  - today > end and not 已完成 → stay/force 进行中 (标记逾期，不自动完成)
  - only 承接4.x=L0 new tree by default (skip recvcv66* history unless --include-history)

Remind when status is/will-be 进行中 (or overdue) and 进展 empty or 交付物 empty.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import date, datetime
from typing import Any

ENV = {**os.environ, "LARK_CLI_NO_PROXY": "1"}

TERMINAL = {"已完成", "受阻"}
HISTORY_PREFIXES = ("recvcv66", "recvpCG")  # legacy A1/A2 under 4.2-4


def run_cli(args: list[str], timeout: int = 60) -> dict[str, Any]:
    out = subprocess.check_output(args, env=ENV, stderr=subprocess.STDOUT, timeout=timeout)
    return json.loads(out)


def parse_day(v: Any) -> date | None:
    if not v:
        return None
    s = str(v).strip()
    if not s:
        return None
    # "2026-07-01 00:00:00" or date-only
    try:
        return datetime.strptime(s[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def status_of(rec: dict) -> str | None:
    st = rec.get("状态")
    if isinstance(st, list):
        return st[0] if st else None
    return st


def desired_status(start: date | None, end: date | None, today: date, current: str | None) -> str | None:
    """Return new status or None if no change / skip."""
    if current in TERMINAL:
        return None
    if not start and not end:
        return None
    # treat missing end as open-ended if start present
    if start and not end:
        end = date(today.year, 12, 31)
    if end and not start:
        start = end
    assert start and end
    if today < start:
        target = "未开始"
    elif start <= today <= end:
        target = "进行中"
    else:
        # overdue: keep working until human marks 已完成
        target = "进行中"
    if current == target:
        return None
    return target


def is_history(rid: str) -> bool:
    return rid.startswith(HISTORY_PREFIXES)


def load_tree(base: str, table: str, l0: str, include_history: bool) -> list[dict]:
    rows: list[dict] = []
    # L0
    d = run_cli(
        [
            "lark-cli", "base", "+record-get",
            "--base-token", base, "--table-id", table,
            "--record-id", l0, "--as", "bot", "--format", "json",
            "--field-id", "3.1 公司目标",
            "--field-id", "编码",
            "--field-id", "状态",
            "--field-id", "进展",
            "--field-id", "交付物",
            "--field-id", "预计开始时间*",
            "--field-id", "预计完成时间*",
            "--field-id", "层级分类*",
            "--field-id", "主责人*",
            "--field-id", "任务/目标交付物要求*",
            "--field-id", "关键指标*",
        ]
    )
    fields = d["data"]["fields"]
    rec = dict(zip(fields, d["data"]["data"][0]))
    rec["_id"] = l0
    rows.append(rec)

    filt = json.dumps({"logic": "and", "conditions": [["承接4.x", "==", l0]]}, ensure_ascii=False)
    d = run_cli(
        [
            "lark-cli", "base", "+record-list",
            "--base-token", base, "--table-id", table,
            "--as", "bot", "--limit", "200", "--format", "json",
            "--filter-json", filt,
            "--field-id", "3.1 公司目标",
            "--field-id", "编码",
            "--field-id", "状态",
            "--field-id", "进展",
            "--field-id", "交付物",
            "--field-id", "预计开始时间*",
            "--field-id", "预计完成时间*",
            "--field-id", "层级分类*",
            "--field-id", "主责人*",
            "--field-id", "任务/目标交付物要求*",
            "--field-id", "关键指标*",
        ]
    )
    fields = d["data"]["fields"]
    rids = d["data"].get("record_id_list") or []
    for i, row in enumerate(d["data"]["data"]):
        rec = dict(zip(fields, row))
        rid = rids[i] if i < len(rids) else f"idx{i}"
        rec["_id"] = rid
        if not include_history and is_history(rid):
            continue
        rows.append(rec)
    return rows


def upsert_status(base: str, table: str, rid: str, status: str, dry: bool) -> bool:
    if dry:
        print(f"[dry-run] status {rid} → {status}")
        return True
    payload = json.dumps({"状态": status}, ensure_ascii=False)
    try:
        d = run_cli(
            [
                "lark-cli", "base", "+record-upsert",
                "--base-token", base, "--table-id", table,
                "--record-id", rid, "--as", "bot",
                "--json", payload, "--format", "json",
            ]
        )
        ok = bool(d.get("ok"))
        print(("OK" if ok else "FAIL"), "status", rid, "→", status)
        return ok
    except subprocess.CalledProcessError as e:
        print("ERR", rid, e.output.decode()[:300] if e.output else e)
        return False


def empty_text(v: Any) -> bool:
    if v is None:
        return True
    if isinstance(v, str) and not v.strip():
        return True
    return False


def level_label(rec: dict) -> str:
    lv = rec.get("层级分类*")
    if isinstance(lv, list):
        lv = lv[0] if lv else ""
    return lv or ""


def build_remind_markdown(
    today: date,
    view_url: str,
    l0_title: str,
    changes: list[tuple[str, str, str]],
    need_progress: list[dict],
    overdue: list[dict],
) -> str:
    lines = [
        f"**4.2-4 状态同步 + 进展提醒**（{today.isoformat()}）",
        "",
        f"目标树：{l0_title[:80]}",
        f"[打开任务填写视图]({view_url})",
        "",
    ]
    if changes:
        lines.append(f"**状态自动切换（{len(changes)}）**")
        for rid, old, new in changes[:40]:
            lines.append(f"- `{old or '空'}` → **{new}** · `{rid}`")
        if len(changes) > 40:
            lines.append(f"- …另有 {len(changes)-40} 条")
        lines.append("")
    else:
        lines.append("**状态自动切换**：无需变更")
        lines.append("")

    if overdue:
        lines.append(f"**已过截止日仍未完成（{len(overdue)}）— 请更新进展或标已完成**")
        for r in overdue[:15]:
            t = (r.get("3.1 公司目标") or "")[:60]
            e = str(r.get("预计完成时间*") or "")[:10]
            code = r.get("编码")
            code_s = f"（编码 {code}）" if code not in (None, "") else ""
            # R23：标题/描述在前，编码在后
            lines.append(f"- 截止 {e} · {t}{code_s}")
        lines.append("")

    if need_progress:
        lines.append(f"**请更新「进展」+「交付物」链接（{len(need_progress)}）**")
        lines.append("进行中/本周该做的条目：写清本周进展，并把交付物 URL 填进「交付物」字段。")
        lines.append("对人催办时须「任务描述 + 编码」（R23），禁止只甩编码。")
        lines.append("")
        for r in need_progress[:25]:
            t = (r.get("3.1 公司目标") or "")[:70]
            s = str(r.get("预计开始时间*") or "")[:10]
            e = str(r.get("预计完成时间*") or "")[:10]
            miss = []
            if empty_text(r.get("进展")):
                miss.append("进展空")
            if empty_text(r.get("交付物")):
                miss.append("交付物空")
            st = status_of(r) or "?"
            code = r.get("编码")
            code_s = f"（编码 {code}）" if code not in (None, "") else ""
            lines.append(f"- [{st}] {s}→{e} · {t}{code_s}")
            lines.append(f"  缺：{'、'.join(miss)} · id=`{r['_id']}`")
            # hint deliverables from 任务/目标交付物要求
            req = (r.get("任务/目标交付物要求*") or "").strip()
            if req:
                first = req.split("\n")[0][:80]
                lines.append(f"  期望交付：{first}")
        if len(need_progress) > 25:
            lines.append(f"- …另有 {len(need_progress)-25} 条，见视图")
        lines.append("")
        lines.append("**填写模板（可贴进「进展」·人话）**")
        lines.append("```")
        lines.append(f"{today.isoformat()}：本周完成…；跟谁对齐…；阻塞…；下周…")
        lines.append("交付物：https://…")
        lines.append("```")
        lines.append("要求：同事能看懂；可带编码作索引，勿堆「对齐编码+长标题」机器句。")
    else:
        lines.append("**进展/交付物**：进行中条目均已填写（或当前无进行中任务）")

    return "\n".join(lines)


def send_remind(user_id: str, markdown: str, dry: bool) -> bool:
    if dry:
        print("[dry-run] remind →", user_id)
        print(markdown[:1500])
        return True
    # write temp content to avoid shell escaping issues
    path = "/tmp/bitable_status_remind.md"
    with open(path, "w", encoding="utf-8") as f:
        f.write(markdown)
    try:
        d = run_cli(
            [
                "lark-cli", "im", "+messages-send",
                "--as", "bot",
                "--user-id", user_id,
                "--markdown", markdown,
                "--format", "json",
            ],
            timeout=90,
        )
        ok = bool(d.get("ok"))
        print("remind ok=", ok, "data_keys=", list((d.get("data") or {}).keys())[:8])
        if not ok:
            print(json.dumps(d, ensure_ascii=False)[:500])
        return ok
    except subprocess.CalledProcessError as e:
        print("remind ERR", e.output.decode()[:500] if e.output else e)
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-token", required=True)
    ap.add_argument("--table-id", required=True)
    ap.add_argument("--l0", required=True, help="L0 record_id for 承接4.x filter")
    ap.add_argument("--view-url", required=True)
    ap.add_argument("--remind-user-id", default="", help="open_id for Feishu DM")
    ap.add_argument("--today", default="", help="YYYY-MM-DD override")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-remind", action="store_true")
    ap.add_argument("--include-history", action="store_true")
    args = ap.parse_args()

    today = date.fromisoformat(args.today) if args.today else date.today()
    print("today=", today.isoformat(), "dry=", args.dry_run)

    rows = load_tree(args.base_token, args.table_id, args.l0, args.include_history)
    print("loaded", len(rows))

    changes: list[tuple[str, str, str]] = []
    for r in rows:
        rid = r["_id"]
        cur = status_of(r)
        start = parse_day(r.get("预计开始时间*"))
        end = parse_day(r.get("预计完成时间*"))
        target = desired_status(start, end, today, cur)
        if target:
            if upsert_status(args.base_token, args.table_id, rid, target, args.dry_run):
                changes.append((rid, cur or "", target))
                r["状态"] = [target]
            time.sleep(0.45)

    # After sync: who needs progress?
    need_progress: list[dict] = []
    overdue: list[dict] = []
    for r in rows:
        start = parse_day(r.get("预计开始时间*"))
        end = parse_day(r.get("预计完成时间*"))
        st = status_of(r)
        if st in TERMINAL:
            continue
        if end and today > end:
            overdue.append(r)
        # active window or overdue → need 进展 if empty
        active = False
        if start and end and start <= today <= end:
            active = True
        if end and today > end:
            active = True
        if st == "进行中":
            active = True
        if not active:
            continue
        if empty_text(r.get("进展")) or empty_text(r.get("交付物")):
            need_progress.append(r)

    # sort: L3 tasks first by start
    def sort_key(r: dict):
        return (str(r.get("预计开始时间*") or ""), r.get("3.1 公司目标") or "")

    need_progress.sort(key=sort_key)
    overdue.sort(key=sort_key)

    l0_title = next((x.get("3.1 公司目标") or "" for x in rows if x["_id"] == args.l0), "4.2-4")
    md = build_remind_markdown(today, args.view_url, l0_title, changes, need_progress, overdue)

    report = {
        "today": today.isoformat(),
        "status_changes": len(changes),
        "need_progress": len(need_progress),
        "overdue": len(overdue),
        "changes": [{"id": a, "from": b, "to": c} for a, b, c in changes],
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))

    out_path = "/tmp/bitable_status_sync_report.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("report →", out_path)

    if not args.no_remind and args.remind_user_id:
        ok = send_remind(args.remind_user_id, md, args.dry_run)
        if not ok:
            return 2
    elif not args.remind_user_id:
        print("no --remind-user-id; skip DM")
        print(md[:800])

    return 0


if __name__ == "__main__":
    sys.exit(main())
