#!/usr/bin/env python3
"""H-0048 防复发：ai.kidshub.cn 入口分层探测 + 飞书告警。

跑在川哥本机（用户视角侧）。三层探测对应 SKILL 铁律 25 的分层定位：
  L1 DNS(@223.5.5.5)   -- 网络出口/解析层
  L2 直连 healthz       -- 生产侧（nginx/h-control）与直连链路
  L3 代理(10808) healthz -- 本机 Xray 层（H-0048 的复发形态）

状态机：连续 >=2 轮异常才告警（防抖动）；持续故障每 6h 重提醒；
恢复时通报期间失败轮数。告警通道显式 LARK_CLI_NO_PROXY=1 直连飞书，
不依赖被监控的代理。判成认 code==0 且 data.message_id 非空。

用法：
  h-entry-watch.py                 正常探测（launchd 每 5 分钟）
  h-entry-watch.py --test-alert    直接发一条 [TEST] 告警验链路
  h-entry-watch.py --probe-url U   覆盖 L2/L3 探测 URL（造可控失败；
                                   非默认 URL 时所有通知自动带 [TEST]）
"""
import json
import os
import socket
import subprocess
import sys
import time
from datetime import datetime

LARK_CLI = "/Users/rayman.chen/local/node/bin/lark-cli"
DIG = "/usr/bin/dig"
CURL = "/usr/bin/curl"

DEFAULT_URL = "https://ai.kidshub.cn/healthz"
DNS_HOST = "ai.kidshub.cn"
DNS_SERVER = "223.5.5.5"
PROXY = "http://127.0.0.1:10808"

STATE_DIR = os.path.expanduser("~/.local/state/h-entry-watch")
STATE_FILE = os.path.join(STATE_DIR, "state.json")
OPENID_CACHE = os.path.join(STATE_DIR, "open_id.cache")
PROBE_LOG = os.path.join(STATE_DIR, "probe-log.jsonl")
SUPPRESSED_LOG = os.path.join(STATE_DIR, "suppressed-alerts.jsonl")

# 告警开关（2026-08-07 川哥拍板降级为「只记录不告警」）。
# 原因：本脚本跑在移动办公本上，通勤没网会持续误报——实测 6 天 1361 轮里
# 83 轮异常，其中 76 轮是本机网络且全堆在 09/18/19/20 点；12 次告警只有 1 次
# 是服务端。信噪比 10:1，告警疲劳已经发生。
# 平台可用性告警已移交 RackNerd 的 Uptime Kuma（公网视角、网络稳定、
# 与家里网络无关），本脚本保留三层探测的**诊断**价值：
# L3 绿而 L1/L2 红 → 一眼判定「是本机解析，不是平台」。
# 要临时开回来：H_ENTRY_WATCH_ALERT=1；`--test-alert` 不受此开关限制。
ALERT_ENABLED = os.environ.get("H_ENTRY_WATCH_ALERT", "0") == "1"

FAIL_THRESHOLD = 2          # 连续异常轮数达到该值才告警
REALERT_SECONDS = 6 * 3600  # 持续故障的重提醒间隔


def run(cmd, timeout, env=None):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=timeout, env=env)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return -1, "", "timeout"
    except OSError as e:
        return -2, "", str(e)


def probe_dns():
    rc, out, err = run([DIG, "+short", "+time=3", "+tries=1",
                        "@" + DNS_SERVER, DNS_HOST], timeout=8)
    ips = [l for l in out.splitlines() if l.strip()]
    ok = rc == 0 and bool(ips)
    return ok, (ips[0] if ips else (err or "no answer"))


def probe_http(url, proxy=None):
    cmd = [CURL, "-sS", "-m", "12", "-o", "-",
           "-w", "\n%{http_code}"]
    if proxy:
        cmd += ["-x", proxy]
    else:
        cmd += ["--noproxy", "*"]
    cmd.append(url)
    rc, out, err = run(cmd, timeout=15)
    if rc != 0:
        return False, (err.strip().splitlines()[0] if err.strip() else f"curl rc={rc}")
    body, _, code = out.rpartition("\n")
    # 空壳 200 不算过：healthz 载荷必须真有 ok 标记
    ok = code == "200" and '"ok":true' in body.replace(" ", "")
    return ok, f"HTTP {code}" + ("" if ok else " (payload missing ok:true)")


def classify(dns_ok, direct_ok, proxy_ok):
    if direct_ok and proxy_ok:
        return "OK", "全链路正常"
    if direct_ok and not proxy_ok:
        return "PROXY", "本机代理层（Xray）异常，直连正常 —— H-0048 复发形态"
    if not direct_ok and dns_ok:
        return "ORIGIN", "直连失败但 DNS 正常 —— 生产侧（nginx/h-control）或直连链路异常"
    if not direct_ok and not dns_ok:
        return "NETWORK", "DNS 与直连均失败 —— 本机网络出口/解析层异常"
    return "DNS", "223.5.5.5 不可达但直连仍通 —— 出口漂移前兆，暂不影响访问"


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"status": "OK", "consecFails": 0, "alerted": False,
                "lastAlertAt": 0, "failSince": None}


def save_state(state):
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, STATE_FILE)


def get_open_id():
    try:
        with open(OPENID_CACHE) as f:
            cached = f.read().strip()
        if cached.startswith("ou_"):
            return cached
    except OSError:
        pass
    env = dict(os.environ, LARK_CLI_NO_PROXY="1")
    rc, out, err = run([LARK_CLI, "api", "GET", "/authen/v1/user_info",
                        "--as", "user"], timeout=20, env=env)
    if rc != 0:
        print(f"[entry-watch] user_info failed rc={rc}: {err[:200]}", file=sys.stderr)
        return None
    try:
        d = json.loads(out[out.index("{"):])
        oid = d.get("data", {}).get("open_id")
    except (ValueError, AttributeError):
        oid = None
    if oid:
        os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
        with open(OPENID_CACHE, "w") as f:
            f.write(oid)
        os.chmod(OPENID_CACHE, 0o600)
    return oid


def record_suppressed(text):
    """告警被抑制时留痕。诊断价值不能因为闭嘴而消失。"""
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    with open(SUPPRESSED_LOG, "a") as f:
        f.write(json.dumps({"ts": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                            "host": socket.gethostname(), "text": text},
                           ensure_ascii=False) + "\n")


def send_feishu(text, force=False):
    """返回 message_id 或 None；告警关闭时返回哨兵 "suppressed"（真值）。

    发送失败绝不静默：打 stderr 且由调用方记账。
    返回真值哨兵而不是 None 是有意的——「我们决定不发」与「发失败了」
    对状态机是两回事：前者该照常置 alerted（否则每轮都重试、状态文件永远不收敛），
    后者才该保持未告警等下轮重试。
    """
    if not ALERT_ENABLED and not force:
        record_suppressed(text)
        return "suppressed"
    oid = get_open_id()
    if not oid:
        return None
    env = dict(os.environ, LARK_CLI_NO_PROXY="1")
    body = json.dumps({"receive_id": oid, "msg_type": "text",
                       "content": json.dumps({"text": text}, ensure_ascii=False)},
                      ensure_ascii=False)
    rc, out, err = run([LARK_CLI, "api", "POST", "/im/v1/messages",
                        "--as", "bot",
                        "--params", '{"receive_id_type":"open_id"}',
                        "--data", body], timeout=25, env=env)
    if rc != 0:
        print(f"[entry-watch] send failed rc={rc}: {err[:200]}", file=sys.stderr)
        return None
    try:
        d = json.loads(out[out.index("{"):])
    except ValueError:
        print(f"[entry-watch] send: unparseable response: {out[:200]}", file=sys.stderr)
        return None
    mid = d.get("data", {}).get("message_id")
    if not mid:
        print(f"[entry-watch] send not accepted: {out[:200]}", file=sys.stderr)
        return None
    return mid


def log_probe(entry):
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    with open(PROBE_LOG, "a") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def main():
    args = sys.argv[1:]
    if args and args[0] == "--test-alert":
        # 显式人工测试通道必须绕过抑制开关——否则「测告警」会静默成功，
        # 而静默成功与真的发出去了长得一模一样
        mid = send_feishu("[TEST] h-entry-watch 告警链路验证：这条消息由监控脚本直发（绕代理），"
                          "收到即链路可用。", force=True)
        print(f"test-alert message_id={mid}")
        return 0 if mid else 1

    url = DEFAULT_URL
    if len(args) == 2 and args[0] == "--probe-url":
        url = args[1]
    test_mode = url != DEFAULT_URL
    tag = "[TEST] " if test_mode else ""

    dns_ok, dns_detail = probe_dns()
    direct_ok, direct_detail = probe_http(url)
    proxy_ok, proxy_detail = probe_http(url, proxy=PROXY)
    status, verdict = classify(dns_ok, direct_ok, proxy_ok)

    now = int(time.time())
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    detail = (f"L1 DNS@{DNS_SERVER}: {'ok ' + dns_detail if dns_ok else 'FAIL ' + dns_detail}\n"
              f"L2 直连: {direct_detail}\n"
              f"L3 代理({PROXY}): {proxy_detail}")
    log_probe({"ts": ts, "status": status, "dns": dns_ok,
               "direct": direct_ok, "proxy": proxy_ok, "url": url})

    state = load_state()
    new = dict(state)

    if status == "OK" or status == "DNS":
        # DNS 前兆不告警（不影响访问），只在 jsonl 留痕
        if state.get("alerted"):
            # 恢复通报的 [TEST] 标记沿用告警时的模式，而非本轮 URL
            rtag = "[TEST] " if state.get("testAlert") else ""
            fails = state.get("consecFails", 0)
            mid = send_feishu(f"{rtag}✅ H 入口已恢复（{ts}，{socket.gethostname()}）\n"
                              f"故障期间失败 {fails} 轮，当前：\n{detail}")
            print("recovery suppressed（只记录不告警）"
                  if mid == "suppressed" else f"recovery sent message_id={mid}")
        new.update({"status": status, "consecFails": 0, "alerted": False,
                    "failSince": None, "testAlert": False})
    else:
        fails = state.get("consecFails", 0) + 1
        new.update({"status": status, "consecFails": fails,
                    "failSince": state.get("failSince") or ts})
        should_alert = (fails >= FAIL_THRESHOLD and not state.get("alerted")) or \
                       (state.get("alerted") and now - state.get("lastAlertAt", 0) >= REALERT_SECONDS)
        if should_alert:
            mid = send_feishu(f"{tag}🔴 H 入口异常：{verdict}\n"
                              f"（{ts}，{socket.gethostname()}，连续 {fails} 轮，"
                              f"始于 {new['failSince']}）\n{detail}")
            if mid:
                new.update({"alerted": True, "lastAlertAt": now,
                            "testAlert": test_mode})
                print("alert suppressed（只记录不告警，见 suppressed-alerts.jsonl）"
                      if mid == "suppressed" else f"alert sent message_id={mid}")
            # 发送失败不置 alerted：下一轮重试，stderr 已留痕
        print(f"{status}: {verdict}\n{detail}")

    save_state(new)
    return 0


if __name__ == "__main__":
    sys.exit(main())
