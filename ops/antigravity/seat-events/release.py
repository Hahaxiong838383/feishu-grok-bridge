"""Install or roll back the ready-only listener for the single Rayman seat on dev198."""
import fcntl
import hashlib
import io
import os
from pathlib import Path
import pwd
import socket
import stat
import subprocess
import sys
import tempfile
import zipfile


ROOT = Path("/etc/h-platform/antigravity")
EDGE = ROOT / "seat01/nginx.conf"
LIB = Path("/usr/local/lib/h-agy-seat01-events")
UNITS = Path("/etc/systemd/system")
BACK = Path("/var/backups/h-agy-seat01-events-b0f8b30d")
SOCKET = "h-agy-seat01-events.socket"
SERVICE = "h-agy-seat01-events.service"
EDGE_UNIT = "h-agy-seat01-edge.service"
NATIVE_UNIT = "h-agy-codeg-personal.service"
TIMER = "h-agy-seat01-events-release-rollback"
LISTENER = Path("/run/h-agy-seat01-backends/events.sock")
OLD = "f6481760e994aab03be6237e2f26d0b39f5f427e9e9077b99651a977c3156db0"
NEW = "b0f8b30d0b7cbf2f8c17ce35b86740ea26dce81ea26c3f474f81c6d5523e2ef0"
WHEEL = "websockets-15.0.1-py3-none-any.whl"
FILES = {
    LIB / "seat_events.py": "dd2dc5053c692ed502069f130e6d6a67216257e72990f8e0b69503c2dd985285",
    LIB / WHEEL: "f7a866fbc1e97b5c617ee4116daaa09b722101d4a3c170c787450ba409f9736f",
    UNITS / SOCKET: "ae8a128a625784f2614f1fdf232d7ed0f413c119c6df589ed99c26ca8fa3f6c4",
    UNITS / SERVICE: "c30db1e3432a0b2a145bd413473dc28ec0de4da9aed1ca91e501a7e05252f308",
}


def require(condition, what):
    if not condition:
        raise RuntimeError(what)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def trusted_dir(path):
    for directory in [*reversed(path.parents), path]:
        st = directory.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "directory ownership: " + str(directory))


def read(path):
    trusted_dir(path.parent)
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == 0
            and not st.st_mode & 0o022 and st.st_size <= 1024*1024, "file ownership: "+path.name)
    return path.read_bytes()


def write(path, data, mode, gid=0, replace=False):
    trusted_dir(path.parent)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fchown(out.fileno(), 0, gid)
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
        if replace:
            os.replace(tmp, path)
        else:
            os.link(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def command(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=65, text=True).strip()


def unit(name, prop):
    return command("systemctl", "show", "-p", prop, "--value", name)


def loaded(name):
    # systemctl show may return non-zero for an absent unit.
    result = subprocess.run(["systemctl","show","-p","LoadState","--value",name],
                            capture_output=True, text=True, timeout=10)
    value = result.stdout.strip()
    require(value in ("loaded","not-found"), "unexpected unit state: "+name)
    return value == "loaded"


def swap(old_hash, data):
    require(digest(read(EDGE)) == old_hash, "edge baseline changed")
    st = EDGE.stat()
    write(EDGE, data, stat.S_IMODE(st.st_mode), st.st_gid, replace=True)


def check_active():
    require(digest(read(EDGE)) == NEW, "candidate edge digest mismatch")
    for path, expected in FILES.items():
        require(digest(read(path)) == expected, "release digest: "+path.name)
    for name in (EDGE_UNIT, NATIVE_UNIT, SOCKET, SERVICE):
        require(unit(name, "ActiveState") == "active", "inactive: "+name)
    inode = LISTENER.lstat()
    require(stat.S_ISSOCK(inode.st_mode) and stat.S_IMODE(inode.st_mode) == 0o600
            and inode.st_uid == pwd.getpwnam("hagy-edge-rayman").pw_uid, "private listener")
    pid = int(unit(SERVICE, "MainPID"))
    native_pid = int(unit(NATIVE_UNIT, "MainPID"))
    require(pid > 1 and native_pid > 1 and os.path.samefile(f"/proc/{pid}/ns/net",
            "/run/netns/h-agy-rayman.chen"), "service namespace")
    require(Path(f"/proc/{pid}").stat().st_uid != 0, "service identity")
    require(unit(SOCKET, "UnitFileState") == "enabled", "listener persistence")


def rollback():
    saved = read(BACK / "nginx.conf")
    require(digest(saved) == OLD, "checkpoint digest")
    current = digest(read(EDGE))
    require(current in (OLD, NEW), "edge has since changed")
    if current == NEW:
        swap(NEW, saved)
    command("systemctl", "restart", EDGE_UNIT)
    for path, expected in FILES.items():
        if os.path.lexists(path):
            require(digest(read(path)) == expected, "rollback conflict: "+path.name)
    if loaded(SOCKET):
        command("systemctl", "disable", "--now", SOCKET)
    if loaded(SERVICE):
        command("systemctl", "stop", SERVICE)
    for path in FILES:
        path.unlink(missing_ok=True)
    if LIB.exists():
        LIB.rmdir()
    command("systemctl", "daemon-reload")
    require(not os.path.lexists(LISTENER) and not loaded(SOCKET) and not loaded(SERVICE), "rollback units")
    require(unit(EDGE_UNIT, "ActiveState") == unit(NATIVE_UNIT, "ActiveState") == "active", "rollback services")
    require(digest(read(EDGE)) == OLD, "rollback edge")


def install(payload, program):
    expected = {p.name: sha for p, sha in FILES.items()}
    expected["nginx.conf"] = NEW
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        require(sorted(archive.namelist()) == sorted(expected), "package file list")
        members = {name: archive.read(name) for name in expected}
    require(all(digest(members[n]) == sha for n, sha in expected.items()), "package hashes")
    old = read(EDGE)
    require(digest(old) == OLD, "edge baseline")
    for path in (LIB, LISTENER, *FILES):
        require(not os.path.lexists(path), "pre-existing: "+path.name)
    for name in (SOCKET, SERVICE, TIMER+".timer", TIMER+".service"):
        require(not loaded(name), "pre-existing unit: "+name)
    for name in (EDGE_UNIT, NATIVE_UNIT):
        require(unit(name,"ActiveState") == "active", "baseline unit: "+name)
    for parent in (LIB.parent, UNITS, BACK.parent, LISTENER.parent):
        trusted_dir(parent)
    BACK.mkdir(mode=0o700, exist_ok=True)
    trusted_dir(BACK)
    for name, data in (("nginx.conf", old), ("release.py", program)):
        destination = BACK / name
        if not os.path.lexists(destination):
            write(destination, data, 0o600)
        require(read(destination) == data, "checkpoint conflict")
    pending = BACK / "pending"
    require(not os.path.lexists(pending), "previous release transaction still pending")
    write(pending, NEW.encode(), 0o600)
    try:
        command("systemd-run","--quiet","--on-active=5min","--unit="+TIMER,
                "/usr/bin/python3","-IB",str(BACK/"release.py"),"expire")
    except BaseException:
        pending.unlink()
        raise
    try:
        LIB.mkdir(mode=0o755)
        LIB.chmod(0o755)
        for path in FILES:
            write(path, members[path.name], 0o644)
        command("systemctl","daemon-reload")
        command("systemctl","enable","--now",SOCKET)
        command("systemctl","start",SERVICE)
        swap(OLD, members["nginx.conf"])
        command("systemctl","restart",EDGE_UNIT)
        check_active()
    except BaseException:
        rollback()
        pending.unlink(missing_ok=True)
        cancel_timer()
        raise


def cancel_timer():
    if loaded(TIMER+".timer"):
        command("systemctl","stop",TIMER+".timer")


def run(action, *, payload=b"", program=b""):
    require(socket.gethostname() == "chuan-HP" and os.geteuid() == 0, "dev198 root required")
    trusted_dir(ROOT)
    os.umask(0o077)
    fd = os.open(ROOT, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        if action == "install":
            install(payload, program)
        elif action in ("rollback", "expire"):
            if action == "expire" and not (BACK / "pending").exists():
                return
            rollback()
            (BACK / "pending").unlink(missing_ok=True)
            cancel_timer()
        elif action == "verify":
            check_active()
            require(unit(TIMER+".timer","ActiveState") == "active", "watchdog is not active")
        elif action == "commit":
            check_active()
            require(unit(TIMER+".timer","ActiveState") == "active", "watchdog is not active")
            require(read(BACK / "pending") == NEW.encode(), "release transaction marker")
            (BACK / "pending").unlink()
            cancel_timer()
        elif action == "status":
            check_active()
        else:
            raise ValueError("unknown operation")
    finally:
        os.close(fd)


if __name__ == "__main__":
    if sys.argv[1:] not in (["rollback"], ["expire"]):
        raise SystemExit("Usage: release.py rollback")
    run(sys.argv[1])
