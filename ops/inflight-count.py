"""从 stdin 读 healthz JSON，输出在途项总数（单个整数）。

拆成独立文件而不是内嵌 python -c：内嵌写法在 ssh/heredoc 多层引号里
会被吃掉单引号，变成 NameError 后静默输出空串，而调用方只看到"探针失败"
——和"服务真的不可达"无法区分（2026-08-14 实测踩到）。

口径与重启前置检查一致：任何一项非零都算在途。
"""
import json
import sys

FIELDS = (
    ("workConcurrency", "active"),
    ("workConcurrency", "waiting"),
    ("runnerRpc", "inflight"),
    ("runnerRpc", "requested"),
    ("runnerWorker", "active"),
    ("runnerWorker", "children"),
    ("deliveryOutbox", "pending"),
)
TOP_FIELDS = ("activeSessions", "queueDepthTotal")


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        print("unreachable")
        return 0

    total = 0
    for section, key in FIELDS:
        node = data.get(section) or {}
        try:
            total += int(node.get(key) or 0)
        except (TypeError, ValueError):
            pass
    for key in TOP_FIELDS:
        try:
            total += int(data.get(key) or 0)
        except (TypeError, ValueError):
            pass
    print(total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
