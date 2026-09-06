"""从 stdin 读 healthz JSON，输出「距最近一次入站消息多少秒」（整数）；没有任何 App 有入站记录输出 none。

2026-09-06 重启机制 Phase 0 第 5 项：部署默认等静默 = 在途为 0（inflight-count.py）**且**最近 N 秒无入站。
只看 apps[*].lastInboundAt（毫秒时间戳）。与 inflight-count.py 一样拆成独立文件，避免 ssh/heredoc 引号问题。
"""
import json
import sys
import time


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        print("unreachable")
        return 0
    apps = data.get("apps") or {}
    latest = 0
    for app in apps.values():
        try:
            latest = max(latest, int((app or {}).get("lastInboundAt") or 0))
        except (TypeError, ValueError):
            pass
    if latest <= 0:
        print("none")
        return 0
    print(max(0, int(time.time() - latest / 1000)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
