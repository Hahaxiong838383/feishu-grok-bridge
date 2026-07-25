#!/usr/bin/env python3
"""Publish a Markdown file to Notion as a child page.

Auth (pick one):
  export NOTION_TOKEN='secret_...'   # Internal Integration or PAT
  export NOTION_PARENT_PAGE_ID='xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  # or pass --token / --parent / --md

Parent page must be shared with the integration (Share → Invite).

Does not print the full token.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

NOTION_VERSION = "2022-06-28"
API = "https://api.notion.com/v1"


def normalize_page_id(s: str) -> str:
    s = s.strip()
    # URL .../Title-32hex or bare 32hex with dashes
    m = re.search(r"([0-9a-fA-F]{32})", s.replace("-", ""))
    if not m:
        m = re.search(
            r"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})",
            s,
        )
        if m:
            return m.group(1)
        raise SystemExit(f"Cannot parse Notion page id from: {s[:80]}")
    h = m.group(1).lower()
    return f"{h[0:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def api(method: str, path: str, token: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        API + path,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err = e.read().decode("utf-8", errors="replace")
        raise SystemExit(f"Notion API {method} {path} failed {e.code}: {err[:800]}") from e


def rich(text: str, bold: bool = False, code: bool = False) -> list:
    if not text:
        return []
    # Notion limit 2000 per rich_text item
    chunks = []
    for i in range(0, len(text), 1900):
        ann = {"bold": bold, "code": code, "italic": False, "strikethrough": False, "underline": False}
        chunks.append(
            {
                "type": "text",
                "text": {"content": text[i : i + 1900]},
                "annotations": ann,
            }
        )
    return chunks


def block_heading(level: int, text: str) -> dict:
    key = {1: "heading_1", 2: "heading_2", 3: "heading_3"}.get(level, "heading_3")
    return {"object": "block", "type": key, key: {"rich_text": rich(text)}}


def block_para(text: str) -> dict:
    return {"object": "block", "type": "paragraph", "paragraph": {"rich_text": rich(text)}}


def block_bullet(text: str) -> dict:
    return {
        "object": "block",
        "type": "bulleted_list_item",
        "bulleted_list_item": {"rich_text": rich(text)},
    }


def block_code(text: str, lang: str = "plain text") -> dict:
    return {
        "object": "block",
        "type": "code",
        "code": {"rich_text": rich(text[:1900]), "language": lang if lang else "plain text"},
    }


def block_quote(text: str) -> dict:
    return {"object": "block", "type": "quote", "quote": {"rich_text": rich(text)}}


def block_divider() -> dict:
    return {"object": "block", "type": "divider", "divider": {}}


def md_to_blocks(md: str) -> list[dict]:
    blocks: list[dict] = []
    lines = md.splitlines()
    i = 0
    in_code = False
    code_buf: list[str] = []
    code_lang = "plain text"

    def flush_code():
        nonlocal code_buf, code_lang
        if code_buf:
            text = "\n".join(code_buf)
            # split long code
            for j in range(0, len(text), 1800):
                blocks.append(block_code(text[j : j + 1800], code_lang))
            code_buf = []

    while i < len(lines):
        line = lines[i]
        if line.startswith("```"):
            if not in_code:
                in_code = True
                code_lang = line[3:].strip() or "plain text"
                # notion language whitelist fallback
                if code_lang not in (
                    "plain text",
                    "python",
                    "javascript",
                    "bash",
                    "json",
                    "yaml",
                    "markdown",
                    "c",
                    "cpp",
                    "verilog",
                    "sql",
                ):
                    code_lang = "plain text"
                code_buf = []
            else:
                in_code = False
                flush_code()
            i += 1
            continue
        if in_code:
            code_buf.append(line)
            i += 1
            continue

        if line.strip() == "---":
            blocks.append(block_divider())
            i += 1
            continue
        if line.startswith("# "):
            blocks.append(block_heading(1, line[2:].strip()))
        elif line.startswith("## "):
            blocks.append(block_heading(2, line[3:].strip()))
        elif line.startswith("### "):
            blocks.append(block_heading(3, line[4:].strip()))
        elif line.startswith("> "):
            blocks.append(block_quote(line[2:].strip()))
        elif line.startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s\-:|]+\|$", lines[i + 1].strip()):
            # table: collect until blank
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                if not re.match(r"^\|[\s\-:|]+\|$", lines[i].strip()):
                    cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                    rows.append(cells)
                i += 1
            # render as bullets (Notion table API is heavier)
            for r in rows:
                blocks.append(block_bullet(" | ".join(r)))
            continue
        elif re.match(r"^[-*] ", line):
            blocks.append(block_bullet(line[2:].strip()))
        elif line.strip() == "":
            pass
        else:
            # merge continued paragraphs lightly
            blocks.append(block_para(line.strip()))
        i += 1

    if in_code:
        flush_code()
    return blocks


def chunked(seq, n):
    for i in range(0, len(seq), n):
        yield seq[i : i + n]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--md",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "plans"
        / "fpga-lnn-camera-expression-intent.md",
    )
    ap.add_argument("--token", default=os.environ.get("NOTION_TOKEN", ""))
    ap.add_argument(
        "--parent",
        default=os.environ.get("NOTION_PARENT_PAGE_ID", ""),
        help="Parent page id or URL (must be shared with integration)",
    )
    ap.add_argument(
        "--title",
        default="FPGA + LNN + 摄像头：实时表情与意图预测",
    )
    args = ap.parse_args()

    if not args.token:
        print("MISSING_TOKEN", file=sys.stderr)
        print(
            "Set NOTION_TOKEN or pass --token (Internal Integration secret / PAT).",
            file=sys.stderr,
        )
        return 2
    if not args.parent:
        print("MISSING_PARENT", file=sys.stderr)
        print("Set NOTION_PARENT_PAGE_ID or pass --parent page URL/id.", file=sys.stderr)
        return 3
    if not args.md.is_file():
        raise SystemExit(f"md not found: {args.md}")

    parent_id = normalize_page_id(args.parent)
    md = args.md.read_text(encoding="utf-8")
    # drop first H1 if same as title
    blocks = md_to_blocks(md)
    if blocks and blocks[0].get("type") == "heading_1":
        blocks = blocks[1:]

    # Notion create allows max 100 children
    first, rest = blocks[:90], blocks[90:]
    page = api(
        "POST",
        "/pages",
        args.token,
        {
            "parent": {"page_id": parent_id},
            "properties": {
                "title": {
                    "title": [{"type": "text", "text": {"content": args.title[:200]}}]
                }
            },
            "children": first,
        },
    )
    page_id = page["id"]
    url = page.get("url", f"https://www.notion.so/{page_id.replace('-', '')}")

    # append remaining in batches of 100
    for batch in chunked(rest, 100):
        api("PATCH", f"/blocks/{page_id}/children", args.token, {"children": batch})

    print(json.dumps({"ok": True, "page_id": page_id, "url": url}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
