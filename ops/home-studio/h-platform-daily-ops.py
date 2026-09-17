#!/usr/bin/env python3
"""home-studio 上的 H 平台每日只读巡检。

真源在 bridge 仓 ops/home-studio/（2026-09-11 起，此前只存在于 home-studio ~/.local，
「接线不随 git 走」）。安装：ops/home-studio/install.sh。

2026-09-11 起每个问题带 details（Bot 名 / 年龄 / 类别 / 明细），并按「新旧」「租户侧 / 平台侧」分级：
  - app_errors：额度窗口、授权类 = warning（租户侧）；其它类且 24 h 内 = critical
  - rpc_orphaned：24 h 内的新孤儿 = critical；更老的 = warning（bridge 会过期回收）
  - tenant_parity_lag：只统计待办（跟随失效 / 空壳 / 附件 / 托管块）；个性化增量走 info（不影响状态）
  - control_release_drift：带 releaseId / sourceCommit，提示用 attest check 核对
永远不写生产：只读 healthz、只跑只读审计脚本、只写本机 state 文件。租户 openId 不落地。
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import pathlib
import ssl
import subprocess
import sys
import tempfile
import urllib.request


STATE_DIR = pathlib.Path.home() / ".local/state/h-platform-daily-ops"
LATEST = STATE_DIR / "latest.json"
HISTORY = STATE_DIR / "history.jsonl"
CONTROL_URL = "https://ai.kidshub.cn/healthz"
SSH_HOST = "dev198"
FRESH_MS = 24 * 60 * 60 * 1000
TENANT_SIDE_ERROR_CLASSES = ("quota_window", "auth")

REMOTE_SCRIPT = r'''#!/usr/bin/env bash
set -u
export PATH=/home/chuan/.local/node/bin:$PATH
cd /home/chuan/feishu-grok-bridge || exit 20

export HOPS_BRIDGE="$(systemctl --user is-active feishu-grok-bridge 2>/dev/null || true)"
export HOPS_RUNNER="$(systemctl --user is-active feishu-grok-runner-worker 2>/dev/null || true)"
export HOPS_XRAY="$(systemctl --user is-active xray 2>/dev/null || true)"
export HOPS_PARITY_TIMER="$(systemctl --user is-active h-tenant-parity.timer 2>/dev/null || true)"
export HOPS_SQLITE_TIMER="$(systemctl --user is-active feishu-grok-sqlite-maintenance.timer 2>/dev/null || true)"
export HOPS_NIGHTLY_TIMER="$(systemctl --user is-active feishu-grok-worker-nightly.timer 2>/dev/null || true)"
export HOPS_REFRESH_RESULT="$(systemctl --user show grok-xai-refresh.service -p Result --value 2>/dev/null || true)"
export HOPS_REFRESH_STATUS="$(systemctl --user show grok-xai-refresh.service -p ExecMainStatus --value 2>/dev/null || true)"
export HOPS_DISK_USED="$(df -P /srv/h-platform | awk 'NR==2 {gsub(/%/,"",$5); print $5}')"
export HOPS_JOURNAL_ERRORS="$(journalctl --user -u feishu-grok-bridge -u feishu-grok-runner-worker --since '24 hours ago' -p err --no-pager 2>/dev/null | grep -v '^-- No entries --$' | wc -l)"
export HOPS_FAILED_UNITS="$(systemctl --user --failed --no-legend 2>/dev/null | awk '{print $1}' | grep -E '^(feishu|grok|h-|ai-memory|xray|ollama)' | paste -sd, - || true)"

t_health="$(mktemp)"
t_parity="$(mktemp)"
t_memory="$(mktemp)"
trap 'rm -f "$t_health" "$t_parity" "$t_memory"' EXIT

python3 - <<'PY' >"$t_health"
import glob, json, os, re, time, urllib.request
with urllib.request.urlopen("http://127.0.0.1:18765/healthz", timeout=15) as response:
    data = json.load(response)
apps = data.get("apps") or {}
values = list(apps.values())
now_ms = time.time() * 1000

def iso(ms):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(ms) / 1000)) if ms else None
    except Exception:
        return None

names = {}
try:
    raw = json.load(open("/srv/h-platform/users.json", encoding="utf-8"))
    ulist = raw if isinstance(raw, list) else (raw.get("users") or list(raw.values()))
    for u in ulist:
        if isinstance(u, dict) and u.get("uid"):
            names[str(u["uid"])] = str(u.get("botName") or u.get("name") or "")
except Exception:
    pass

def classify(message):
    m = str(message or "").lower()
    if "usage limit" in m or "supergrok" in m or "quota" in m or "额度" in m or " 402" in m or "429" in m:
        return "quota_window"
    if "unauthorized" in m or "401" in m or "403" in m or "授权" in m or "invalid token" in m or "not logged" in m:
        return "auth"
    if "placement lease" in m:
        return "placement"
    if "delivery pending" in m:
        return "delivery_retry"
    if "timeout" in m or "超时" in m:
        return "timeout"
    return "other"

error_apps = []
for app in values:
    if not app.get("lastError"):
        continue
    message = re.sub(r"https?://\S+", "[url]", str(app.get("lastError")))
    error_apps.append({
        "uid": app.get("uid"),
        "kind": app.get("kind"),
        "engine": app.get("engine"),
        "botName": names.get(str(app.get("uid"))) or ("Owner Bot" if app.get("kind") == "owner" else None),
        "class": classify(message),
        "lastError": message[:160],
        "lastErrorAt": app.get("lastErrorAt"),
        "lastInboundAt": iso(app.get("lastInboundAt")),
        "lastOutboundOkAt": iso(app.get("lastOutboundOkAt")),
        "connected": app.get("connected") is True,
    })

rpc = data.get("runnerRpc") or {}
orphans = rpc.get("orphans")
orphan_source = "healthz"
if not isinstance(orphans, list):
    # 旧版 bridge 没有明细：回放 durable 文件（只读）
    orphan_source = "file-replay"
    orphans = []
    for f in sorted(glob.glob("workspace/.runner-rpc/*.v1.jsonl")):
        reqs = {}
        for line in open(f, encoding="utf-8", errors="ignore"):
            line = line.strip()
            if not line:
                continue
            try:
                e = json.loads(line)
            except Exception:
                continue
            rid = e.get("requestId"); t = e.get("type"); ts = e.get("ts")
            if t == "rpc_requested":
                rec = e.get("record") or {}
                reqs[rid] = {"requestId": str(rid)[:32], "taskId": str(rec.get("taskId") or "")[:32], "method": rec.get("method"), "requestedAt": ts, "ackedAt": None, "status": "requested"}
            elif rid in reqs:
                r = reqs[rid]
                if t == "rpc_acked":
                    r["status"] = "running"; r["ackedAt"] = ts
                elif t in ("rpc_result", "rpc_error", "rpc_cancelled"):
                    r["status"] = "done"
        for r in reqs.values():
            if r["status"] == "running":
                since = r["ackedAt"] or r["requestedAt"]
                try:
                    since_ms = time.mktime(time.strptime(since[:19], "%Y-%m-%dT%H:%M:%S")) * 1000 - time.timezone * 1000
                except Exception:
                    since_ms = now_ms
                r["ageMs"] = max(0, now_ms - since_ms)
                r["uid"] = None
                orphans.append(r)
if orphan_source == "file-replay":
    # 文件回放分不清「活着的在途」和「孤儿」（都是 running 无终态）；只有 bridge 知道 inflight。
    # 用 healthz 的计数校正：live = running - orphaned，活的一定是最新的那几条，按年龄升序丢掉 live 条。
    # 2026-09-11 首跑实测：不校正会把两条正在跑的任务报成「新孤儿」。
    try:
        live = max(0, int(rpc.get("running") or 0) - int(rpc.get("orphaned") or 0))
    except Exception:
        live = 0
    orphans = sorted(orphans, key=lambda o: (o.get("ageMs") or 0))[live:]
    if not int(rpc.get("orphaned") or 0):
        orphans = []
for o in orphans:
    try:
        o["ageH"] = round(float(o.get("ageMs") or 0) / 3600000, 1)
    except Exception:
        o["ageH"] = None
orphans = sorted(orphans, key=lambda o: -(o.get("ageMs") or 0))[:10]

print(json.dumps({
    "ok": data.get("ok") is True,
    "apps": len(apps),
    "connected": sum(app.get("connected") is True for app in values),
    "errors": len(error_apps),
    "errorApps": error_apps,
    "contracts": sorted({str(app.get("behaviorContractVersion")) for app in values}),
    "topContract": data.get("behaviorContractVersion"),
    "outboxPending": int((data.get("deliveryOutbox") or {}).get("pending") or 0),
    "outboxRetrying": int((data.get("deliveryOutbox") or {}).get("retrying") or 0),
    "queueDepth": int(data.get("queueDepthTotal") or 0),
    "runnerConnected": (data.get("runnerWorker") or {}).get("connected") is True,
    "runnerApps": int((data.get("runnerWorker") or {}).get("apps") or 0),
    "rpcOrphaned": int(rpc.get("orphaned") or 0),
    "rpcOrphans": orphans,
    "rpcOrphanSource": orphan_source,
    "rpcExpiry": rpc.get("expiry"),
    "orphanRecovery": data.get("orphanRecovery"),
    "egress": data.get("egress"),
    "sandboxSelfTest": data.get("sandboxSelfTest"),
    "lastRestart": {k: (data.get("lastRestart") or {}).get(k) for k in ("bootAt", "gapMs", "connectWindowMs")},
    "workerRestart": {k: (data.get("workerRestart") or {}).get(k) for k in ("deployedCommit", "pending")},
    "durableEnabled": (data.get("durableStore") or {}).get("enabled") is True,
    "deployCommit": str((data.get("deploy") or {}).get("commit") or "")[:12],
    "deployDirty": (data.get("deploy") or {}).get("dirty"),
}, separators=(",", ":"), ensure_ascii=False))
PY
health_rc=$?

set -a
. ./.env
set +a
export NODE_NO_WARNINGS=1
set +e
node ops/tenant-parity-audit.mjs --json >"$t_parity" 2>/dev/null
parity_rc=$?
node ops/memory-health-audit.mjs --json >"$t_memory" 2>/dev/null
memory_rc=$?
set -e

python3 - "$t_health" "$t_parity" "$t_memory" "$health_rc" "$parity_rc" "$memory_rc" <<'PY'
import json, os, sys

health_path, parity_path, memory_path, health_rc, parity_rc, memory_rc = sys.argv[1:]

def load(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:
        return None

health = load(health_path)
parity = load(parity_path)
memory = load(memory_path)
platform_lag = None
user_lag = None
user_notes = None
parity_users = None
parity_detail = []
if isinstance(parity, dict):
    platform_lag = len(parity.get("platformLags") or [])
    users = parity.get("users") or []
    parity_users = len(users)
    user_lag = sum(bool(user.get("lags")) for user in users)
    user_notes = sum(bool(user.get("notes")) for user in users)
    for user in users:
        if user.get("lags") or user.get("notes"):
            parity_detail.append({
                "uid": user.get("uid"),
                "bot": user.get("bot"),
                "lags": list(user.get("lags") or [])[:8],
                "notes": list(user.get("notes") or [])[:8],
            })

result = {
    "host": "chuan-HP",
    "services": {
        "bridge": os.environ.get("HOPS_BRIDGE", ""),
        "runner": os.environ.get("HOPS_RUNNER", ""),
        "xray": os.environ.get("HOPS_XRAY", ""),
    },
    "timers": {
        "tenantParity": os.environ.get("HOPS_PARITY_TIMER", ""),
        "sqliteMaintenance": os.environ.get("HOPS_SQLITE_TIMER", ""),
        "workerNightly": os.environ.get("HOPS_NIGHTLY_TIMER", ""),
    },
    "refresh": {
        "result": os.environ.get("HOPS_REFRESH_RESULT", ""),
        "status": os.environ.get("HOPS_REFRESH_STATUS", ""),
    },
    "diskUsedPercent": int(os.environ.get("HOPS_DISK_USED") or 0),
    "journalErrorLines24h": int(os.environ.get("HOPS_JOURNAL_ERRORS") or 0),
    "failedPlatformUnits": [x for x in os.environ.get("HOPS_FAILED_UNITS", "").split(",") if x],
    "healthRc": int(health_rc),
    "health": health,
    "tenantParity": {
        "rc": int(parity_rc),
        "users": parity_users,
        "userLag": user_lag,
        "userNotes": user_notes,
        "platformLag": platform_lag,
        "platformLags": list((parity or {}).get("platformLags") or [])[:8] if isinstance(parity, dict) else [],
        "detail": parity_detail,
    },
    "memory": {
        "rc": int(memory_rc),
        "total": memory.get("total") if isinstance(memory, dict) else None,
        "checked": memory.get("checked") if isinstance(memory, dict) else None,
        "bad": memory.get("bad") if isinstance(memory, dict) else None,
    },
}
print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
PY
'''


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def parse_time(value: object) -> dt.datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def age_ms(value: object, now: dt.datetime | None = None) -> int | None:
    stamp = parse_time(value)
    if stamp is None:
        return None
    return int(((now or utc_now()) - stamp).total_seconds() * 1000)


def fetch_control() -> dict:
    request = urllib.request.Request(CONTROL_URL, headers={"User-Agent": "home-studio-h-ops/2"})
    context = ssl.create_default_context()
    with urllib.request.urlopen(request, timeout=20, context=context) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}")
        return json.load(response)


def fetch_execution() -> dict:
    command = [
        "ssh",
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=2",
        SSH_HOST,
        "bash", "-s",
    ]
    completed = subprocess.run(
        command,
        input=REMOTE_SCRIPT,
        text=True,
        capture_output=True,
        timeout=180,
        check=False,
    )
    if completed.returncode != 0:
        tail = completed.stderr.strip().splitlines()[-1:] or [f"exit {completed.returncode}"]
        raise RuntimeError(tail[0][:240])
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    if not lines:
        raise RuntimeError("远端没有返回巡检结果")
    return json.loads(lines[-1])


def add_issue(issues: list[dict], level: str, code: str, message: str, details: object = None) -> None:
    item = {"level": level, "code": code, "message": message}
    if details is not None:
        item["details"] = details
    issues.append(item)


def evaluate(control: dict | None, execution: dict | None, errors: list[str], now: dt.datetime | None = None) -> list[dict]:
    now = now or utc_now()
    issues: list[dict] = []
    for message in errors:
        add_issue(issues, "critical", "probe_error", message)

    if control is not None:
        if control.get("ok") is not True:
            add_issue(issues, "critical", "control_not_ok", "控制面 healthz 未通过")
        token = control.get("tokenManager") or {}
        sweep = token.get("lastSweep") or {}
        if int(sweep.get("errors") or 0) or int(sweep.get("revoked") or 0):
            add_issue(issues, "critical", "token_sweep", "订阅凭据 sweep 存在错误或撤销", sweep)
        last_sweep = parse_time(token.get("lastSweepAt"))
        if last_sweep is None or now - last_sweep > dt.timedelta(minutes=35):
            add_issue(issues, "critical", "token_sweep_stale", "控制面 token sweep 超过 35 分钟未更新")
        tunnel = control.get("tunnel") or {}
        if tunnel.get("ok") is not True or tunnel.get("down") is True:
            add_issue(issues, "critical", "control_tunnel", "控制面到执行面的隧道异常")
        release = control.get("release") or {}
        release_state = release.get("state")
        release_mismatches = int(release.get("mismatchCount") or 0)
        if release_state not in (None, "trusted", "in_sync") or release_mismatches:
            add_issue(
                issues,
                "warning",
                "control_release_drift",
                f"控制面发布态 {release_state}，差异 {release_mismatches} 项；清单 {release.get('releaseId') or '?'}（源 {str(release.get('sourceCommit') or '')[:12]}）。"
                "代码升级后未重新 attest 时就是这个形态：用 ops/attest-current-h-control-release.sh check 逐文件核对，勿自动补签",
                {
                    "state": release_state,
                    "mismatchCount": release_mismatches,
                    "releaseId": release.get("releaseId"),
                    "sourceCommit": release.get("sourceCommit"),
                    "controlVersion": control.get("version"),
                },
            )

    if execution is not None:
        services = execution.get("services") or {}
        for name in ("bridge", "runner", "xray"):
            if services.get(name) != "active":
                add_issue(issues, "critical", f"service_{name}", f"dev198 {name}={services.get(name) or 'unknown'}")
        timers = execution.get("timers") or {}
        for name, value in timers.items():
            if value != "active":
                add_issue(issues, "warning", f"timer_{name}", f"dev198 定时器 {name}={value or 'unknown'}")

        health = execution.get("health")
        if not isinstance(health, dict) or execution.get("healthRc") != 0:
            add_issue(issues, "critical", "execution_health", "dev198 healthz 读取失败")
        else:
            apps = int(health.get("apps") or 0)
            connected = int(health.get("connected") or 0)
            if health.get("ok") is not True or apps == 0 or connected != apps:
                add_issue(issues, "critical", "apps_disconnected", f"Bot 在线 {connected}/{apps}")

            error_apps = [a for a in (health.get("errorApps") or []) if isinstance(a, dict)]
            if not error_apps and int(health.get("errors") or 0):
                add_issue(issues, "critical", "app_errors", f"{health.get('errors')} 个 Bot 有 lastError（探针无明细）")
            for app in error_apps:
                klass = str(app.get("class") or "other")
                err_age = age_ms(app.get("lastErrorAt"), now)
                fresh = err_age is not None and err_age < FRESH_MS
                tenant_side = klass in TENANT_SIDE_ERROR_CLASSES
                level = "warning" if tenant_side or (err_age is not None and not fresh) else "critical"
                age_text = f"{round(err_age / 3600000, 1)} h 前" if err_age is not None else "时间未知（bridge 未上报 lastErrorAt）"
                add_issue(
                    issues,
                    level,
                    "app_errors",
                    f"Bot「{app.get('botName') or app.get('uid') or '?'}」lastError 类别={klass}，最近错误 {age_text}，"
                    f"最近成功送达 {app.get('lastOutboundOkAt') or '无'}，最近入站 {app.get('lastInboundAt') or '无'}"
                    + ("；租户自身额度/授权问题，不是平台故障" if tenant_side else ""),
                    app,
                )

            contracts = health.get("contracts") or []
            if len(contracts) != 1 or str(health.get("topContract")) != str(contracts[0] if contracts else ""):
                add_issue(issues, "critical", "contract_split", "Bot 行为契约不唯一或顶层不一致")
            if int(health.get("outboxPending") or 0) or int(health.get("outboxRetrying") or 0):
                add_issue(issues, "critical", "outbox_pending", "Delivery Outbox 有待送达或重试项")
            if health.get("runnerConnected") is not True or int(health.get("runnerApps") or 0) != apps:
                add_issue(issues, "critical", "runner_worker", "Runner Worker 未连接或 App 数不一致")

            # 2026-09-11 事故：模型调用全挂 3 小时，而 apps 一直 18/18 connected——
            # 飞书流量在 NO_PROXY 白名单里不走代理。这一项就是补上那个盲区：
            # bridge 自己对生产代理发 CONNECT，探不通即 critical。
            # 2026-09-17：沙箱自检。连接绿证明不了引擎能被拉起来——
            # 那次 grok 更新删旧版本，18/18 connected 而所有沙箱任务挂了七天。
            st = health.get("sandboxSelfTest")
            if isinstance(st, dict):
                if st.get("ok") is False:
                    add_issue(
                        issues, "critical", "sandbox_selftest_failed",
                        f"沙箱自检失败（引擎拉不起来）：{str(st.get('lastError'))[:120]}；"
                        f"最近一次成功 {st.get('lastOkAt')}，连续失败 {st.get('consecutiveFails')} 次，触发原因 {st.get('lastReason')}",
                        details={k: st.get(k) for k in ("lastError", "lastOkAt", "lastAt", "lastReason", "lastBin", "consecutiveFails", "checks")},
                    )
                elif st.get("ok") is None:
                    add_issue(
                        issues, "info", "sandbox_selftest_pending",
                        f"沙箱自检尚未跑过（触发点：每天 {st.get('nightlyHour')} 点 + 引擎更新后）",
                        details={k: st.get(k) for k in ("nightlyHour", "knownBin", "checks")},
                    )
            elif isinstance(health, dict) and "sandboxSelfTest" not in health:
                add_issue(issues, "info", "sandbox_selftest_missing", "bridge 未上报沙箱自检（旧版本）")

            egress = health.get("egress")
            if isinstance(egress, dict) and egress.get("enabled"):
                if egress.get("ok") is False:
                    add_issue(
                        issues, "critical", "egress_down",
                        f"出口链路探测失败（模型调用发不出去）：目标 {egress.get('target')} 经 {egress.get('proxy')}，"
                        f"连续失败 {egress.get('consecutiveFails')} 次，自 {egress.get('downSince')} 起；最后错误：{str(egress.get('lastError'))[:120]}",
                        details={k: egress.get(k) for k in ("target", "proxy", "consecutiveFails", "downSince", "lastOkAt", "lastError", "gate")},
                    )
                elif egress.get("gate") is False:
                    add_issue(
                        issues, "info", "egress_gate_off",
                        "出口探针在观测模式（H_EGRESS_GATE=0）：探不通也不会拦任务",
                        details={k: egress.get(k) for k in ("target", "proxy", "ok", "lastOkAt")},
                    )
            elif isinstance(health, dict) and "egress" not in health:
                add_issue(issues, "info", "egress_probe_missing", "bridge 未上报出口探针（旧版本或未配代理）")

            orphans = [o for o in (health.get("rpcOrphans") or []) if isinstance(o, dict)]
            orphan_count = int(health.get("rpcOrphaned") or 0)
            if orphan_count or orphans:
                fresh_orphans = [o for o in orphans if (o.get("ageMs") or 0) < FRESH_MS]
                stale_orphans = [o for o in orphans if (o.get("ageMs") or 0) >= FRESH_MS]
                def brief(o):
                    return f"{o.get('botName') or o.get('uid') or '?'} {o.get('method') or '?'} {o.get('taskId') or ''} {o.get('ageH')}h"
                if fresh_orphans or (orphan_count and not orphans):
                    add_issue(
                        issues, "critical", "rpc_orphaned",
                        f"RPC 新孤儿 {len(fresh_orphans) if orphans else orphan_count} 条（24 h 内，需要看是谁、为什么没终态）："
                        + "；".join(brief(o) for o in fresh_orphans[:3]),
                        {"fresh": fresh_orphans[:10], "source": health.get("rpcOrphanSource")},
                    )
                if stale_orphans:
                    add_issue(
                        issues, "warning", "rpc_orphaned_stale",
                        f"RPC 旧孤儿 {len(stale_orphans)} 条（>24 h，bridge 过期回收会补 rpc_error 收口；若下次仍在，说明回收没跑）："
                        + "；".join(brief(o) for o in stale_orphans[:3]),
                        {"stale": stale_orphans[:10], "expiry": health.get("rpcExpiry"), "source": health.get("rpcOrphanSource")},
                    )
            recovery = health.get("orphanRecovery") or {}
            if isinstance(recovery, dict) and int(recovery.get("total") or 0):
                add_issue(
                    issues, "info", "orphan_recovery_pending",
                    f"控制面「孤儿恢复」待处置 {recovery.get('total')} 项（compute {recovery.get('compute')} / rpc {recovery.get('rpc')} / followUp {recovery.get('followUp')}），最近上报 {recovery.get('lastReportAt')}，最近操作 {recovery.get('lastOpAt') or '从未'}",
                    recovery,
                )
            if health.get("durableEnabled") is not True:
                add_issue(issues, "critical", "durable_store", "durable store 未启用")
            if health.get("deployDirty") is True:
                add_issue(issues, "warning", "execution_deploy_dirty", "dev198 部署清单标记 dirty")
            pending = (health.get("workerRestart") or {}).get("pending")
            if pending:
                add_issue(issues, "info", "worker_restart_pending", "worker 有待夜间 03:30 生效的变更（pending 标记在）", pending)

        parity = execution.get("tenantParity") or {}
        if parity.get("rc") == 2 or parity.get("userLag") is None:
            add_issue(issues, "critical", "tenant_audit_failed", "租户对等巡检自身失败")
        else:
            if int(parity.get("userLag") or 0) or int(parity.get("platformLag") or 0):
                add_issue(
                    issues,
                    "warning",
                    "tenant_parity_lag",
                    f"租户对等待办：用户 {int(parity.get('userLag') or 0)}（跟随失效/空壳/附件/托管块），平台 {int(parity.get('platformLag') or 0)}",
                    {
                        "platformLags": parity.get("platformLags") or [],
                        "users": [u for u in (parity.get("detail") or []) if u.get("lags")],
                    },
                )
            if int(parity.get("userNotes") or 0):
                add_issue(
                    issues,
                    "info",
                    "tenant_parity_notes",
                    f"租户个性化增量 {int(parity.get('userNotes') or 0)} 人（合法 L2，只报告不进待办）",
                    {"users": [u for u in (parity.get("detail") or []) if u.get("notes")]},
                )

        memory = execution.get("memory") or {}
        if memory.get("rc") == 2 or memory.get("bad") is None:
            add_issue(issues, "critical", "memory_audit_failed", "记忆巡检自身失败")
        elif int(memory.get("bad") or 0):
            add_issue(issues, "critical", "memory_bad", f"记忆巡检 {memory.get('bad')}/{memory.get('checked')} 未达标")

        refresh = execution.get("refresh") or {}
        if refresh.get("result") == "exit-code":
            add_issue(issues, "warning", "grok_refresh_failed", f"owner Grok 保活失败，状态 {refresh.get('status')}")
        failed = execution.get("failedPlatformUnits") or []
        for unit in failed:
            if unit != "grok-xai-refresh.service":
                add_issue(issues, "warning", "failed_unit", f"dev198 失败 unit：{unit}")
        if int(execution.get("diskUsedPercent") or 0) >= 85:
            add_issue(issues, "critical", "disk_full", f"dev198 /srv/h-platform 磁盘已用 {execution.get('diskUsedPercent')}%")
        if int(execution.get("journalErrorLines24h") or 0):
            add_issue(issues, "warning", "journal_errors", f"Bridge/Runner 24h 错误日志 {execution.get('journalErrorLines24h')} 行")

    return issues


def status_for(issues: list[dict]) -> str:
    if any(item["level"] == "critical" for item in issues):
        return "CRITICAL"
    if any(item["level"] == "warning" for item in issues):
        return "WARNING"
    return "OK"


def notify(status: str, issues: list[dict]) -> None:
    if status == "OK" or not shutil_which("notify-send"):
        return
    loud = [item for item in issues if item["level"] in ("critical", "warning")]
    headline = "；".join(item["message"][:80] for item in loud[:3])
    if len(loud) > 3:
        headline += f"；另 {len(loud) - 3} 项"
    subprocess.run(
        ["notify-send", "-u", "critical" if status == "CRITICAL" else "normal", f"H 平台每日巡检：{status}", headline],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def shutil_which(command: str) -> str | None:
    for directory in os.environ.get("PATH", "").split(os.pathsep):
        candidate = pathlib.Path(directory) / command
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def write_report(report: dict) -> None:
    STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    payload = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    fd, temp_name = tempfile.mkstemp(prefix="latest.", dir=STATE_DIR, text=True)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, LATEST)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)
    line = json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n"
    descriptor = os.open(HISTORY, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(descriptor, "a", encoding="utf-8") as handle:
        handle.write(line)


def build_report(control: dict | None, execution: dict | None, errors: list[str]) -> dict:
    issues = evaluate(control, execution, errors)
    status = status_for(issues)
    checked_at = utc_now().isoformat().replace("+00:00", "Z")
    fingerprint = hashlib.sha256(
        json.dumps([(item["level"], item["code"]) for item in issues], separators=(",", ":")).encode()
    ).hexdigest()[:16]
    health = (execution or {}).get("health") or {}
    parity = (execution or {}).get("tenantParity") or {}
    return {
        "schemaVersion": 2,
        "checkedAt": checked_at,
        "status": status,
        "fingerprint": fingerprint,
        "issues": issues,
        "summary": {
            "controlVersion": control.get("version") if isinstance(control, dict) else None,
            "controlUsers": control.get("users") if isinstance(control, dict) else None,
            "controlRelease": {k: (control.get("release") or {}).get(k) for k in ("state", "releaseId", "mismatchCount")} if isinstance(control, dict) else None,
            "executionCommit": health.get("deployCommit"),
            "apps": health.get("apps"),
            "connected": health.get("connected"),
            "errorApps": len(health.get("errorApps") or []),
            "rpcOrphaned": health.get("rpcOrphaned"),
            "egressOk": (health.get("egress") or {}).get("ok") if isinstance(health.get("egress"), dict) else None,
            "sandboxSelfTestOk": (health.get("sandboxSelfTest") or {}).get("ok") if isinstance(health.get("sandboxSelfTest"), dict) else None,
            "rpcOrphanSource": health.get("rpcOrphanSource"),
            "parityUserLag": parity.get("userLag"),
            "parityUserNotes": parity.get("userNotes"),
            "memoryChecked": ((execution or {}).get("memory") or {}).get("checked"),
            "memoryBad": ((execution or {}).get("memory") or {}).get("bad"),
        },
    }


def selftest() -> int:
    """不联网的判定自检：拿固定样本喂 evaluate，确认分级规则。"""
    now = dt.datetime(2026, 9, 11, 2, 0, tzinfo=dt.timezone.utc)
    control = {
        "ok": True, "version": "v1.67.0", "users": 18,
        "tokenManager": {"lastSweepAt": "2026-09-11T01:50:00Z", "lastSweep": {"errors": 0, "revoked": 0}},
        "tunnel": {"ok": True, "down": False},
        "release": {"state": "drifted", "mismatchCount": 4, "releaseId": "20260830-153142-h-control-v1.65.0", "sourceCommit": "e2e65fd6364924c0"},
    }
    execution = {
        "services": {"bridge": "active", "runner": "active", "xray": "active"},
        "timers": {"tenantParity": "active", "sqliteMaintenance": "active", "workerNightly": "active"},
        "refresh": {"result": "success", "status": "0"},
        "diskUsedPercent": 14, "journalErrorLines24h": 0, "failedPlatformUnits": [],
        "healthRc": 0,
        "health": {
            "ok": True, "apps": 18, "connected": 18, "errors": 2,
            "errorApps": [
                {"uid": "u-quota", "botName": "甲的助手", "class": "quota_window", "lastErrorAt": "2026-09-10T07:03:39Z", "lastOutboundOkAt": "2026-09-09T06:52:13Z"},
                {"uid": "u-crash", "botName": "乙的助手", "class": "other", "lastErrorAt": "2026-09-11T01:30:00Z", "lastOutboundOkAt": None},
            ],
            "contracts": ["7"], "topContract": "7", "outboxPending": 0, "outboxRetrying": 0,
            "runnerConnected": True, "runnerApps": 18,
            "rpcOrphaned": 2,
            "rpcOrphans": [
                {"requestId": "old", "taskId": "sched-x", "method": "runText", "ageMs": 6 * 86400000, "ageH": 144.0, "botName": "丙"},
                {"requestId": "new", "taskId": "t-new", "method": "runText", "ageMs": 3600000, "ageH": 1.0, "botName": "丁"},
            ],
            "rpcOrphanSource": "healthz",
            "orphanRecovery": {"total": 3, "compute": 1, "rpc": 2, "followUp": 0, "lastReportAt": "2026-09-11T01:58:00Z", "lastOpAt": None},
            "durableEnabled": True, "deployDirty": False, "workerRestart": {"pending": None},
            "egress": {"enabled": True, "gate": True, "ok": True, "target": "up:443", "proxy": "127.0.0.1:10808", "consecutiveFails": 0, "lastOkAt": "2026-09-11T01:59:00Z", "downSince": None, "lastError": None},
            "sandboxSelfTest": {"ok": True, "lastReason": "nightly", "lastOkAt": "2026-09-17T19:20:00Z", "lastAt": "2026-09-17T19:20:00Z", "lastError": None, "consecutiveFails": 0, "checks": 3, "nightlyHour": 3},
        },
        "tenantParity": {"rc": 1, "users": 17, "userLag": 0, "userNotes": 5, "platformLag": 0, "platformLags": [], "detail": [{"uid": "u-1", "bot": "A", "lags": [], "notes": ["x: 个性化"]}]},
        "memory": {"rc": 0, "total": 17, "checked": 17, "bad": 0},
    }
    issues = evaluate(control, execution, [], now=now)
    by_code = {}
    for item in issues:
        by_code.setdefault(item["code"], []).append(item["level"])
    import copy as _copy
    down_exec = _copy.deepcopy(execution)
    down_exec["health"]["egress"] = {"enabled": True, "gate": True, "ok": False, "target": "up:443", "proxy": "127.0.0.1:10808",
                                     "consecutiveFails": 3, "downSince": "2026-09-11T01:40:00Z", "lastOkAt": "2026-09-11T01:30:00Z",
                                     "lastError": "connect timeout after 12000ms"}
    down_codes = {i["code"]: i["level"] for i in evaluate(control, down_exec, [], now=now)}
    sb_exec = _copy.deepcopy(execution)
    sb_exec["health"]["sandboxSelfTest"] = {"ok": False, "lastReason": "engine-updated", "lastError": "bwrap: Can't find source path", "lastOkAt": "2026-09-16T19:20:00Z", "consecutiveFails": 2, "checks": 9, "nightlyHour": 3}
    sandbox_codes = {i["code"]: i["level"] for i in evaluate(control, sb_exec, [], now=now)}
    sb_missing = _copy.deepcopy(execution)
    sb_missing["health"].pop("sandboxSelfTest", None)
    sandbox_missing_codes = {i["code"]: i["level"] for i in evaluate(control, sb_missing, [], now=now)}
    missing_exec = _copy.deepcopy(execution)
    missing_exec["health"].pop("egress", None)
    missing_codes = {i["code"]: i["level"] for i in evaluate(control, missing_exec, [], now=now)}

    checks = [
        ("control_release_drift 为 warning", by_code.get("control_release_drift") == ["warning"]),
        ("额度窗口类 lastError 为 warning、其它类 24h 内为 critical", sorted(by_code.get("app_errors") or []) == ["critical", "warning"]),
        ("新孤儿 critical", by_code.get("rpc_orphaned") == ["critical"]),
        ("旧孤儿 warning", by_code.get("rpc_orphaned_stale") == ["warning"]),
        ("孤儿恢复待处置为 info", by_code.get("orphan_recovery_pending") == ["info"]),
        ("出口健康时不报警（负锚）", "egress_down" not in by_code and "egress_probe_missing" not in by_code),
        ("出口探不通 → critical", down_codes.get("egress_down") == "critical"),
        ("沙箱自检正常时不报警（负锚）", "sandbox_selftest_failed" not in by_code and "sandbox_selftest_missing" not in by_code),
        ("沙箱自检失败 → critical", sandbox_codes.get("sandbox_selftest_failed") == "critical"),
        ("bridge 未上报自检 → info", sandbox_missing_codes.get("sandbox_selftest_missing") == "info"),
        ("bridge 未上报出口字段 → info（兼容旧版本，不误报故障）", missing_codes.get("egress_probe_missing") == "info"),
        ("只有个性化增量时不出 tenant_parity_lag", "tenant_parity_lag" not in by_code and by_code.get("tenant_parity_notes") == ["info"]),
        ("整体状态 CRITICAL（有真 critical）", status_for(issues) == "CRITICAL"),
    ]
    # 负锚：去掉新孤儿与崩溃类错误后，状态必须降到 WARNING（不能恒 CRITICAL）
    execution["health"]["rpcOrphans"] = execution["health"]["rpcOrphans"][:1]
    execution["health"]["errorApps"] = execution["health"]["errorApps"][:1]
    quiet = evaluate(control, execution, [], now=now)
    checks.append(("只剩旧账与租户侧错误时状态为 WARNING", status_for(quiet) == "WARNING"))
    execution["health"]["rpcOrphans"] = []
    execution["health"]["rpcOrphaned"] = 0
    execution["health"]["errorApps"] = []
    execution["health"]["errors"] = 0
    control["release"] = {"state": "in_sync", "mismatchCount": 0}
    clean = evaluate(control, execution, [], now=now)
    checks.append(("全部正常时只剩 info，状态 OK", status_for(clean) == "OK" and all(i["level"] == "info" for i in clean)))
    ok = True
    for label, passed in checks:
        print(f"[{'ok' if passed else 'FAIL'}] {label}")
        ok = ok and passed
    return 0 if ok else 1


def main() -> int:
    if "--selftest" in sys.argv:
        return selftest()
    errors: list[str] = []
    control = None
    execution = None
    try:
        control = fetch_control()
    except Exception as exc:
        errors.append(f"控制面探测失败：{exc}")
    try:
        execution = fetch_execution()
    except Exception as exc:
        errors.append(f"dev198 探测失败：{exc}")

    report = build_report(control, execution, errors)
    status = report["status"]
    issues = report["issues"]
    write_report(report)
    notify(status, issues)

    print(f"H 平台每日巡检：{status}；问题 {len(issues)} 项；报告 {LATEST}")
    for item in issues:
        print(f"[{item['level']}] {item['message']}")
    if "--systemd" in sys.argv and status == "WARNING":
        return 0
    return 2 if status == "CRITICAL" else (1 if status == "WARNING" else 0)


if __name__ == "__main__":
    sys.exit(main())
