"""Opt-in real release rehearsal. Requires a disposable HOME and a native Grok entry."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid


def main(worker_file, fixture_home, target):
    home = Path(fixture_home).resolve(strict=True)
    if not (home / ".grok-test-fixture").is_file() or home == Path.home().resolve():
        raise RuntimeError("expected a marked disposable home distinct from current HOME")
    os.environ["HOME"] = str(home)
    spec = importlib.util.spec_from_file_location("worker", worker_file)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    worker.ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    original = worker.inspect(worker.ENTRY)
    assert original != worker.version(target)
    job = {}
    events = []

    def control(report):
        if "id" in report:
            assert report["id"] == job["id"]
            job["phase"] = report["phase"]
            events.append(report["phase"])
        return job.copy()

    def submit(action, expected, selected):
        job.update(id=str(uuid.uuid4()), action=action, phase="queued", expected=expected,
                   target=selected, created=time.time() * 1000)

    worker.control = control
    worker.idle = lambda: False
    submit("install", original, target)
    worker.run("poll")
    assert job["phase"] == "waiting" and worker.inspect(worker.ENTRY) == original
    worker.idle = lambda: True
    with subprocess.Popen(["bwrap", "--die-with-parent", "--unshare-all", "--ro-bind", "/usr", "/usr",
                           "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
                           "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--setenv", "HOME", "/tmp",
                           "--ro-bind", str(worker.ENTRY.resolve()), "/opt/grok/grok", "/usr/bin/sh", "-c",
                           "echo ready; read signal && exec /opt/grok/grok --version --no-auto-update"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as task:
        assert task.stdout.readline().strip() == "ready"
        worker.run("poll")
        worker.run("poll")
        assert job["phase"] == "done" and worker.inspect(worker.ENTRY, sandbox=True) == target
        output, _ = task.communicate("\n", timeout=20)
        assert task.returncode == 0 and output.startswith("grok " + original + " ")
    submit("rollback", target, original)
    worker.run("poll")
    worker.run("poll")
    assert job["phase"] == "done" and worker.inspect(worker.ENTRY, sandbox=True) == original
    saved = worker.load(worker.ROOT / "state.json")
    assert saved["pinned"] and saved["previous"] == target and "intent" not in saved
    submit("install", target, original)
    try:
        worker.run("poll")
    except ValueError as error:
        assert str(error) == "current release changed"
    else:
        raise AssertionError("stale request accepted")
    worker.run("poll")
    assert job["phase"] == "failed" and worker.inspect(worker.ENTRY) == original
    submit("install", original, target)
    inspect = worker.inspect
    def broken_readback(binary, sandbox=False):
        if binary == worker.ENTRY and binary.resolve() == worker.ROOT / ("grok-" + target):
            raise ValueError("injected post-switch failure")
        return inspect(binary, sandbox)
    worker.inspect = broken_readback
    try:
        worker.run("poll")
    except ValueError as error:
        assert str(error) == "injected post-switch failure"
    else:
        raise AssertionError("failed verification did not roll back")
    finally:
        worker.inspect = inspect
    worker.run("poll")
    assert job["phase"] == "failed" and worker.inspect(worker.ENTRY, sandbox=True) == original
    print("Linux native download, busy gate, old mount, activation, rollback and stale request verified", events)


if __name__ == "__main__":
    main(*sys.argv[1:])
