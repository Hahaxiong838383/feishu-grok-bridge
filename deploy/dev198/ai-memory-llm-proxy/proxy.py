#!/usr/bin/env python3
"""OpenAI-compatible LLM proxy with primary → fallback for ai-memory.

Listens: http://127.0.0.1:PORT/v1/chat/completions
Primary: local Studio Ollama (fast/free)
Fallback: Volcengine Ark cloud API
"""
from __future__ import annotations

import json
import logging
import os
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("PROXY_HOST", "127.0.0.1")
PORT = int(os.environ.get("PROXY_PORT", "18241"))

PRIMARY_BASE = os.environ.get(
    "PRIMARY_LLM_BASE_URL", "http://10.9.1.155:11436/v1"
).rstrip("/")
PRIMARY_MODEL = os.environ.get("PRIMARY_LLM_MODEL", "qwen2.5:3b")
PRIMARY_KEY = os.environ.get("PRIMARY_LLM_API_KEY", "ollama")
PRIMARY_TIMEOUT = float(os.environ.get("PRIMARY_LLM_TIMEOUT", "12"))
# Ollama 在模型未驻留内存时，第一个请求会边加载边响应，偶发 503。一次重试就能救回来，
# 而没有重试时它会白白把流量推给云端 fallback（慢 10 倍且花钱）。
PRIMARY_RETRY = int(os.environ.get("PRIMARY_LLM_RETRY", "1"))

FALLBACK_BASE = os.environ.get(
    "FALLBACK_LLM_BASE_URL",
    "https://ark.cn-beijing.volces.com/api/coding/v3",
).rstrip("/")
FALLBACK_MODEL = os.environ.get("FALLBACK_LLM_MODEL", "deepseek-v4-flash")
FALLBACK_KEY = os.environ.get("FALLBACK_LLM_API_KEY", "")
FALLBACK_TIMEOUT = float(os.environ.get("FALLBACK_LLM_TIMEOUT", "18"))

# ⚠️ 超时预算必须放得进调用方的耐心里（2026-08-01）。
# 调用方 bridge 的 memory-capture 用 AbortSignal.timeout(45s)。旧配置是
# PRIMARY 25s + FALLBACK 60s = 最坏 85s：primary 耗满 25 秒后才轮到 fallback，
# 而 bridge 45 秒就掐断了 —— 留给 fallback 的真实窗口只有 20 秒，不到它自己
# 预算的三分之一。即便云端本来答得上来，调用方也等不到。
# 现在：PRIMARY 12s ×(1+1 重试) + FALLBACK 18s = 最坏 42s < 45s，留 3s 余量。
# 改这三个数中的任何一个，都要重新算这道不等式。
_WORST_CASE = PRIMARY_TIMEOUT * (1 + PRIMARY_RETRY) + FALLBACK_TIMEOUT
CALLER_BUDGET = float(os.environ.get("CALLER_TIMEOUT_BUDGET", "45"))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    stream=sys.stderr,
)
log = logging.getLogger("llm-proxy")


def post_chat(base: str, api_key: str, body: dict, timeout: float) -> tuple[int, bytes, str]:
    url = f"{base}/chat/completions"
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(), ""
    except urllib.error.HTTPError as e:
        err = e.read() if e.fp else b""
        return e.code, err, str(e)
    except Exception as e:  # noqa: BLE001
        return 0, b"", str(e)


def post_chat_retry(
    base: str, api_key: str, body: dict, timeout: float, retries: int, label: str
) -> tuple[int, bytes, str]:
    """带重试的 post_chat。

    只重试「可能是暂时性」的失败：5xx 与连接层错误（code=0）。
    4xx 不重试 —— 请求本身不合法，重发多少次都是同样的答案，只会白等一个超时。

    存在的理由（2026-08-01）：Ollama 在模型未驻留内存时首个请求常返 503，
    而此前一次失败就直接转云端 fallback。日志显示 7-31 有 60 次 503，
    每一次都把本该 0.2 秒的本地推理换成了 2.4 秒的云端调用。
    """
    code, data, err = 0, b"", ""
    for attempt in range(retries + 1):
        code, data, err = post_chat(base, api_key, body, timeout)
        if 200 <= code < 300 and data and _has_content(data):
            if attempt:
                log.info("%s ok after retry #%s status=%s", label, attempt, code)
            return code, data, err
        if 400 <= code < 500:
            return code, data, err  # 客户端错误，重试无意义
        if attempt < retries:
            log.info("%s retry %s/%s (status=%s err=%s empty=%s)",
                     label, attempt + 1, retries, code, err[:80],
                     bool(200 <= code < 300 and data and not _has_content(data)))
    return code, data, err


def _has_content(data: bytes) -> bool:
    """应答里 message.content 是否非空。

    Ollama 会返回信封完整但 content 为空、0 token 的空壳 200（2026-08-02 真机：
    Studio 雷电转发半断时连续出现）。空壳透传出去，下游把它当「LLM 判定无内容」
    ——对 memory-capture 是漏记，对 conflict-detect 是 JSON 解析失败——而
    fallback 永远不触发。解析失败（非 JSON）时返回 True 交给上层原样透传，
    本函数只负责识别「格式良好的空壳」。
    """
    try:
        msg = json.loads(data.decode("utf-8"))["choices"][0]["message"]
        content = msg.get("content") or msg.get("reasoning_content") or ""
        return bool(str(content).strip())
    except Exception:
        return True


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        log.info("%s - %s", self.address_string(), fmt % args)

    def _send(self, code: int, body: bytes, content_type: str = "application/json") -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path in ("/health", "/v1/health", "/"):
            body = json.dumps(
                {
                    "ok": True,
                    "primary": PRIMARY_BASE,
                    "primary_model": PRIMARY_MODEL,
                    "fallback": FALLBACK_BASE,
                    "fallback_model": FALLBACK_MODEL,
                }
            ).encode()
            self._send(200, body)
            return
        self._send(404, b'{"error":"not found"}')

    def do_POST(self) -> None:  # noqa: N802
        if self.path not in ("/v1/chat/completions", "/chat/completions"):
            self._send(404, b'{"error":"not found"}')
            return
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            req_body = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self._send(400, b'{"error":"invalid json"}')
            return

        # Force primary model (ignore client model name for consistency)
        primary_body = dict(req_body)
        primary_body["model"] = PRIMARY_MODEL
        # drop stream for simplicity
        primary_body.pop("stream", None)

        code, data, err = post_chat_retry(
            PRIMARY_BASE, PRIMARY_KEY, primary_body, PRIMARY_TIMEOUT, PRIMARY_RETRY, "primary"
        )
        # 「HTTP 200 且 body 非空」不等于「答了」：2026-08-02 真机——Studio 雷电
        # 转发半断时 Ollama 返回信封完整、content 为空、0 token 的空壳应答，
        # 这里按 ok 透传，下游把空当「LLM 判定无内容」，fallback 形同虚设。
        # 判定改为 content 非空才算 primary ok；空壳走 fallback（火山方舟）。
        if 200 <= code < 300 and data and _has_content(data):
            log.info("primary ok model=%s status=%s", PRIMARY_MODEL, code)
            self._send(code, data)
            return

        log.warning(
            "primary failed status=%s err=%s body=%s → fallback",
            code,
            err[:200] if err else "",
            data[:200] if data else b"",
        )

        if not FALLBACK_KEY:
            self._send(
                502,
                json.dumps(
                    {
                        "error": {
                            "message": f"primary failed ({code} {err}) and no FALLBACK_LLM_API_KEY",
                            "type": "proxy_error",
                        }
                    }
                ).encode(),
            )
            return

        fb_body = dict(req_body)
        fb_body["model"] = FALLBACK_MODEL
        fb_body.pop("stream", None)
        # Volcengine DeepSeek-V4：关掉 thinking，避免 content 为空只剩 reasoning_content
        # （ai-memory 只读 message.content）
        if "thinking" not in fb_body:
            fb_body["thinking"] = {"type": "disabled"}
        code2, data2, err2 = post_chat(
            FALLBACK_BASE, FALLBACK_KEY, fb_body, FALLBACK_TIMEOUT
        )
        if 200 <= code2 < 300 and data2:
            # 兜底：若 content 仍空而有 reasoning_content，抬升到 content
            try:
                parsed = json.loads(data2.decode("utf-8"))
                choice = (parsed.get("choices") or [{}])[0]
                msg = choice.get("message") or {}
                if not (msg.get("content") or "").strip():
                    rc = (
                        msg.get("reasoning_content")
                        or msg.get("reasoning")
                        or ""
                    ).strip()
                    if rc:
                        msg["content"] = rc
                        choice["message"] = msg
                        parsed["choices"][0] = choice
                        data2 = json.dumps(parsed, ensure_ascii=False).encode(
                            "utf-8"
                        )
                        log.info("fallback: promoted reasoning_content → content")
            except Exception as e:  # noqa: BLE001
                log.warning("fallback normalize skip: %s", e)
            log.info("fallback ok model=%s status=%s", FALLBACK_MODEL, code2)
            self._send(code2, data2)
            return

        log.error("fallback failed status=%s err=%s", code2, err2)
        self._send(
            502 if code2 == 0 else code2,
            data2
            or json.dumps(
                {
                    "error": {
                        "message": f"primary+fallback failed: {code}/{err} then {code2}/{err2}",
                        "type": "proxy_error",
                    }
                }
            ).encode(),
        )


def main() -> None:
    if not FALLBACK_KEY:
        log.warning("FALLBACK_LLM_API_KEY empty — fallback disabled")
    # 超时预算自检：最坏总耗时必须放得进调用方的耐心，否则 fallback 形同虚设
    # ——它会在自己还没答完的时候被调用方掐断。只告警不退出：这是记忆捕获这类
    # 增益链路，配置不合理不该让整个服务起不来。
    if _WORST_CASE >= CALLER_BUDGET:
        log.warning(
            "timeout budget over: worst-case %.0fs = primary %.0fs x(1+%d retry) + fallback %.0fs "
            ">= caller budget %.0fs — fallback 可能来不及作答就被调用方掐断",
            _WORST_CASE, PRIMARY_TIMEOUT, PRIMARY_RETRY, FALLBACK_TIMEOUT, CALLER_BUDGET,
        )
    else:
        log.info(
            "timeout budget ok: worst-case %.0fs < caller %.0fs", _WORST_CASE, CALLER_BUDGET
        )
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    log.info(
        "listening http://%s:%s  primary=%s (%s)  fallback=%s (%s)",
        HOST,
        PORT,
        PRIMARY_BASE,
        PRIMARY_MODEL,
        FALLBACK_BASE,
        FALLBACK_MODEL,
    )
    httpd.serve_forever()


if __name__ == "__main__":
    main()
