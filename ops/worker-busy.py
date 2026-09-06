"""从 stdin 读 healthz JSON，输出 **worker 侧**在途数（整数）；坏输入输出 unreachable。

与 inflight-count.py 的区别（2026-09-06 Phase 0 第 4b 项）：那个是「整个系统有没有事在做」（bridge drain / 部署闸门用），
这个只回答「重启 worker 会不会杀掉正在跑的东西」：
  runnerWorker.active + runnerWorker.children（worker 心跳报的活子进程）+ max(0, runnerRpc.running − runnerRpc.orphaned)（已 ack 未终态）
派发保持期间排队的请求（status=requested、未 ack）不计入——它们还没到 worker，否则重启闸门会被自己排队的任务卡死。
"""
import json
import sys


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = None
    if not isinstance(data, dict):
        print("unreachable")
        return 0
    worker = data.get("runnerWorker") or {}
    rpc = data.get("runnerRpc") or {}
    total = 0
    for key in ("active", "children"):
        try:
            total += int(worker.get(key) or 0)
        except (TypeError, ValueError):
            pass
    try:
        total += max(0, int(rpc.get("running") or 0) - int(rpc.get("orphaned") or 0))
    except (TypeError, ValueError):
        pass
    print(total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
