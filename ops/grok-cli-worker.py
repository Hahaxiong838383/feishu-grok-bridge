"""Site-local Grok release manager. A single flock covers scheduled and admin work."""
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request


HOME = Path.home()
ENTRY = Path(os.environ.get("GROK_BIN") or HOME / ".grok/bin/grok")
SANDBOX_ENTRY = Path(os.environ.get("SANDBOX_GROK_BIN") or HOME / ".grok/bin/grok")
ROOT = HOME / ".local/share/h-grok-cli"
VERSION = re.compile(r"[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}")
FINAL = {"done", "failed", "unchanged"}


def save(file, data):
    temp = file.with_suffix(".tmp")
    with temp.open("w") as stream:
        json.dump(data, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, file)


def load(file):
    try:
        return json.loads(file.read_text())
    except FileNotFoundError:
        return {}


def version(text):
    if not isinstance(text, str) or not VERSION.fullmatch(text):
        raise ValueError("invalid stable version")
    return text


def execute(args):
    result = subprocess.run(args, env={"PATH": "/usr/bin:/bin", "HOME": str(HOME)},
                            capture_output=True, timeout=200, text=True)
    if result.returncode:
        raise RuntimeError(f"CLI command exited {result.returncode}")
    return result.stdout


def isolated(binary, args, network=False):
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        stage = Path(directory)
        command = ["bwrap", "--die-with-parent", "--unshare-all"]
        if network:
            command += ["--share-net", "--ro-bind", "/etc", "/etc", "--ro-bind-try", "/run/systemd/resolve", "/run/systemd/resolve"]
        command += ["--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
                    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
                    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
                    "--bind", directory, "/home/agent", "--chdir", "/home/agent",
                    "--setenv", "HOME", "/home/agent", "--setenv", "GROK_HOME", "/home/agent/.grok",
                    "--setenv", "TMPDIR", "/home/agent", "--ro-bind", str(binary.resolve(strict=True)), "/opt/grok/grok"]
        if network:
            for key in ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"]:
                command += ["--setenv", key, "http://127.0.0.1:10808"]
        output = execute([*command, "/opt/grok/grok", *args])
        if args[:2] == ["update", "--version"]:
            file = (stage / ".grok/bin/grok").resolve(strict=True)
            if not file.is_relative_to(stage) or inspect(file, sandbox=True) != version(args[2]):
                raise ValueError("staged binary version mismatch")
            remember(file, args[2])
        return output


def inspect(binary, sandbox=False):
    args = ["--version", "--no-auto-update"]
    output = isolated(binary, args) if sandbox else execute([str(binary), *args])
    match = re.search(r"^grok (\S+)", output, re.M)
    return version(match.group(1) if match else None)


def remember(binary, release):
    target = ROOT / ("grok-" + version(release))
    if not target.exists():
        temp = target.with_suffix(".stage")
        shutil.copy2(binary, temp)
        os.replace(temp, target)
    if inspect(target, sandbox=True) != release:
        raise ValueError("saved release version mismatch")
    return target


def fingerprint(file):
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1048576), b""):
            digest.update(chunk)
    return digest.hexdigest()


def exchange(link, target):
    if not link.is_symlink():
        raise ValueError("expected a managed symlink")
    temp = link.with_name(link.name + ".h-stage")
    temp.unlink(missing_ok=True)
    temp.symlink_to(target)
    os.replace(temp, link)


def idle():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open("http://127.0.0.1:18765/healthz", timeout=5) as response:
        data = json.load(response)
    if data["ok"] is not True or data["runnerWorker"]["connected"] is not True:
        raise ValueError("execution site health unavailable")
    counts = [data[key] for key in ["activeSessions", "liveGrokSessions", "queueDepthTotal"]]
    for section, keys in {"runnerWorker": ["pending", "active", "children", "leases"],
                          "runnerRpc": ["running", "inflight", "requested"], "workConcurrency": ["active", "waiting"],
                          "followUps": ["pending", "applied"], "deliveryOutbox": ["pending", "retrying"]}.items():
        counts.extend(data[section][key] for key in keys)
    if any(type(value) is not int or value < 0 for value in counts):
        raise ValueError("incomplete execution counters")
    return not any(counts)


def control(report):
    endpoint = os.environ["H_CONTROL_URL"].rstrip("/")
    if not endpoint.startswith("https://"):
        raise ValueError("control URL requires HTTPS")
    request = urllib.request.Request(endpoint + "/internal/grok-cli/dev198",
        data=json.dumps(report).encode(), headers={"Content-Type": "application/json",
        "Authorization": "Bearer " + os.environ["H_CONTROL_TOKEN"]})
    class RefuseRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None

    with urllib.request.build_opener(RefuseRedirect).open(request, timeout=10) as response:
        return json.load(response)["job"]


def run(mode):
    statefile = ROOT / "state.json"
    state = load(statefile)
    current = inspect(ENTRY)
    report = {"current": current, "sandbox": inspect(SANDBOX_ENTRY, sandbox=True),
              "latest": state.get("latest"), "previous": state.get("previous"),
              "checkedAt": state.get("checkedAt"), "nightly": state.get("nightly")}
    intent = state.get("intent")
    if intent:
        observed = ENTRY.resolve(strict=True)
        if (observed == Path(intent["target"]) and current == report["sandbox"] == intent["version"]
                and fingerprint(observed) == intent["candidateSha"]):
            state.update(previous=intent["previous"], pinned=intent["pinned"])
            outcome = {"phase": "done", "reason": "已恢复切换回执"}
        elif current == report["sandbox"] == intent["previous"] and fingerprint(observed) == intent["beforeSha"]:
            outcome = {"phase": "failed", "reason": "切换中断，原版本在用"}
        else:
            raise RuntimeError("unfinished activation: unexpected live binary")
        report["previous"] = state.get("previous")
        state["last"] = {"id": intent["id"], **outcome}
        if intent["mode"] == "poll":
            state["ack"] = state["last"]
        state.pop("intent")
        save(statefile, state)
    if mode == "poll":
        pending = state.get("ack")
        job = control(report)
        if pending:
            if job and job["id"] == pending["id"] and job["phase"] not in FINAL:
                job = control({**report, **pending})
            state.pop("ack")
            save(statefile, state)
        if not job or job["phase"] in FINAL:
            return
    else:
        job = {"id": "nightly-" + datetime.date.today().isoformat(), "action": "auto",
               "expected": current, "created": time.time() * 1000}

    def progress(phase):
        if mode == "poll":
            control({**report, "id": job["id"], "phase": phase})

    def finish(phase, reason=""):
        result = {"id": job["id"], "phase": phase, "reason": reason}
        state["last"] = result
        if mode == "poll":
            state["ack"] = result
        else:
            state["nightly"] = phase
        save(statefile, state)
        print(json.dumps(result), flush=True)

    try:
        if time.time() * 1000 - job["created"] > 1800000:
            raise ValueError("request expired")
        if current != job["expected"] or current != report["sandbox"]:
            raise ValueError("current release changed")
        action = job["action"]
        if action in ["auto", "check"]:
            progress("checking")
            data = json.loads(isolated(ENTRY, ["update", "--check", "--json"], network=True))
            if data.get("error") or data["currentVersion"] != current:
                raise ValueError("upstream check failed")
            target = version(data["latestVersion"])
            state["latest"] = report["latest"] = target
            state["checkedAt"] = report["checkedAt"] = int(time.time() * 1000)
            if action == "check" or state.get("pinned"):
                finish("done", "已检查上游版本")
                return
        else:
            target = version(job["target"])
        if ENTRY != SANDBOX_ENTRY:
            raise ValueError("owner and sandbox use different entry paths")
        if target == current:
            if action == "install":
                state["pinned"] = False
            finish("unchanged")
            return
        if action == "rollback" and target != state.get("previous"):
            raise ValueError("rollback point changed")
        candidate = ROOT / ("grok-" + target)
        if not candidate.exists():
            if action == "rollback":
                raise ValueError("rollback binary missing")
            progress("downloading")
            isolated(ENTRY, ["update", "--version", target], network=True)
        progress("verifying")
        if inspect(candidate, sandbox=True) != target:
            raise ValueError("candidate sandbox version mismatch")
        backup = remember(ENTRY.resolve(strict=True), current)
        before_sha = fingerprint(backup)
        if before_sha != fingerprint(ENTRY.resolve(strict=True)):
            raise ValueError("rollback copy differs from running release")
        if not idle():
            if mode == "auto":
                finish("waiting", "等待空闲，下一次定时检查重试")
            progress("waiting")
            print("waiting for idle", flush=True)
            return
        progress("switching")
        state["intent"] = {"id": job["id"], "version": target, "target": str(candidate),
                           "previous": current, "pinned": action == "rollback", "mode": mode,
                           "beforeSha": before_sha, "candidateSha": fingerprint(candidate),
                           "backup": str(backup), "time": time.time()}
        if fingerprint(ENTRY.resolve(strict=True)) != before_sha:
            raise ValueError("concurrent release change")
        if not idle():
            state.pop("intent")
            if mode == "auto":
                finish("waiting", "等待空闲，下一次定时检查重试")
            progress("waiting")
            return
        save(ROOT / ("activation-" + str(time.time_ns()) + ".json"), state["intent"])
        save(statefile, state)
        alias = ENTRY.with_name("agent")
        if alias.is_symlink() and alias.resolve() == ENTRY.resolve():
            exchange(alias, ENTRY.name)
        exchange(ENTRY, candidate)
        try:
            if inspect(ENTRY) != target or inspect(ENTRY, sandbox=True) != target:
                raise ValueError("activation readback mismatch")
        except Exception:
            if ENTRY.resolve() == candidate:
                exchange(ENTRY, backup)
                if inspect(ENTRY, sandbox=True) != current:
                    raise ValueError("rollback readback failed")
            raise
        state.pop("intent")
        state.update(previous=current, pinned=action == "rollback")
        finish("done")
    except Exception as error:
        intent = state.get("intent")
        if intent and intent["id"] == job["id"] and inspect(ENTRY) == intent["previous"]:
            state.pop("intent")
        finish("failed", str(error)[:140])
        raise


if __name__ == "__main__":
    os.umask(0o077)
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode, = sys.argv[1:]
    if mode not in ["poll", "auto"]:
        sys.exit("expected poll or auto")
    with (ROOT / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX if mode == "auto" else fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("release operation in progress; poll deferred")
            sys.exit(0)
        run(mode)
