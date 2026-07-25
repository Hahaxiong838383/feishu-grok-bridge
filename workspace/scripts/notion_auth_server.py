#!/usr/bin/env python3
"""Local helper page: paste Notion token + parent page, then publish.

Open http://127.0.0.1:8765/ after start. Token is only used to call Notion API;
not logged in full.
"""
from __future__ import annotations

import json
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parents[1]
PUBLISH = ROOT / "scripts" / "notion_publish_md.py"
MD = ROOT / "plans" / "fpga-lnn-camera-expression-intent.md"
PORT = 8765

HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>Notion 授权写入 · FPGA/LNN 分析</title>
<style>
body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;line-height:1.5}
code,input,textarea{font-family:ui-monospace,monospace}
label{display:block;margin-top:1rem;font-weight:600}
input,textarea{width:100%;padding:.5rem;margin-top:.25rem}
button{margin-top:1.25rem;padding:.6rem 1.2rem;font-size:1rem;cursor:pointer}
.box{background:#f6f8fa;border:1px solid #ddd;padding:1rem;border-radius:8px}
a{color:#0b57d0}
.ok{color:#0a7}
.err{color:#b00020}
</style>
</head>
<body>
<h1>写入 Notion：FPGA + LNN + 摄像头分析</h1>
<div class="box">
<ol>
<li>打开 <a href="https://www.notion.so/my-integrations" target="_blank">Notion Integrations</a> → <b>New integration</b>（Internal）。</li>
<li>复制 <b>Internal Integration Secret</b>（ntn_ / secret_ 开头）。</li>
<li>在 Notion 里打开你要挂载的<strong>父页面</strong> → Share → Invite → 勾选该 Integration → 权限可编辑。</li>
<li>复制父页面链接，粘到下面。</li>
</ol>
<p>也可用 <a href="https://www.notion.so/profile/integrations" target="_blank">Personal Access Token (PAT)</a>（若你工作区已启用）。</p>
</div>
<form method="POST" action="/publish">
<label>NOTION_TOKEN（不会在页面回显完整 token）</label>
<input name="token" type="password" required placeholder="ntn_... 或 secret_..." autocomplete="off"/>
<label>父页面 URL 或 Page ID</label>
<input name="parent" type="text" required placeholder="https://www.notion.so/...."/>
<label>页面标题（可选）</label>
<input name="title" type="text" value="FPGA + LNN + 摄像头：实时表情与意图预测"/>
<button type="submit">授权并发布到 Notion</button>
</form>
<p style="color:#666;margin-top:2rem">本地脚本：<code>notion_publish_md.py</code> · 源文档已备好。</p>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self):
        if self.path in ("/", "/index.html"):
            body = HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def do_POST(self):
        if self.path != "/publish":
            self.send_error(404)
            return
        n = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(n).decode("utf-8")
        form = parse_qs(raw)
        token = (form.get("token") or [""])[0].strip()
        parent = (form.get("parent") or [""])[0].strip()
        title = (form.get("title") or ["FPGA + LNN + 摄像头：实时表情与意图预测"])[0].strip()
        if not token or not parent:
            self._html(400, "<p class='err'>token / parent 不能为空</p>")
            return
        cmd = [
            sys.executable,
            str(PUBLISH),
            "--md",
            str(MD),
            "--token",
            token,
            "--parent",
            parent,
            "--title",
            title,
        ]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0:
            err = (p.stderr or p.stdout or "unknown error")[:2000]
            # redact token if echoed
            err = err.replace(token, token[:6] + "…")
            self._html(500, f"<p class='err'>发布失败</p><pre>{err}</pre><p><a href='/'>返回重试</a></p>")
            return
        try:
            data = json.loads(p.stdout.strip().splitlines()[-1])
        except Exception:
            data = {"raw": p.stdout}
        url = data.get("url", "")
        self._html(
            200,
            f"<p class='ok'><b>已写入 Notion</b></p>"
            f"<p><a href='{url}' target='_blank'>{url}</a></p>"
            f"<pre>{json.dumps(data, ensure_ascii=False, indent=2)}</pre>"
            f"<p><a href='/'>再发一篇</a></p>",
        )

    def _html(self, code: int, inner: str):
        body = f"<!DOCTYPE html><html><meta charset=utf-8><body>{inner}</body></html>".encode(
            "utf-8"
        )
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    if not MD.is_file():
        raise SystemExit(f"missing {MD}")
    httpd = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"NOTION_AUTH_URL=http://127.0.0.1:{PORT}/")
    print("Open the URL, paste Integration token + parent page, submit.")
    print(f"Markdown source: {MD}")
    httpd.serve_forever()


if __name__ == "__main__":
    main()
