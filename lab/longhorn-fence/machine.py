"""Observe a specific QEMU instance, then quarantine its images after shutdown."""
import fcntl
import json
import os
from pathlib import Path
import socket
import stat
import struct
import uuid

from fence import require


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def process(pid):
    # comm may contain spaces or parentheses. Field 22 is starttime.
    fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    return fields[0], int(fields[19])


def start(pid):
    state, ticks = process(pid)
    require(state not in {"Z", "X"}, "QEMU exited")
    return ticks


def pin(path):
    path = Path(path)
    info = path.lstat()
    require(path.is_absolute() and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
            and info.st_uid == os.geteuid() and not path.parent.stat().st_mode & 0o077,
            "disk must be a private regular file")
    return dict(path=str(path), inode=info.st_ino, device=info.st_dev)


def qmp(config, expected):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(1.5)
        sock.connect(config["qmp"])
        peer = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        require(peer[:2] == (expected, os.geteuid()), "wrong QMP peer")
        with sock.makefile("rb") as stream:
            require("QMP" in json.loads(stream.readline(65536)), "wrong monitor")

            def execute(name):
                sock.sendall(json.dumps({"execute": name}).encode() + b"\r\n")
                for _ in range(16):
                    reply = json.loads(stream.readline(65536))
                    if "event" not in reply:
                        return reply["return"]
                raise ValueError("too many monitor events")

            execute("qmp_capabilities")
            require(execute("query-status")["running"] is True, "VM is not running")
            return uuid.UUID(execute("query-uuid")["UUID"])


def observe(config, system_uuid):
    pid = int(Path(config["pidfile"]).read_text())
    proc = Path("/proc") / str(pid)
    require(pid > 1 and proc.stat().st_uid == os.geteuid()
            and (proc / "exe").resolve().name == "qemu-system-x86_64", "untrusted VM")
    ticks = start(pid)
    ident = qmp(config, pid)
    require(ident.int and ident == uuid.UUID(system_uuid), "VM identity mismatch")
    disks = [pin(p) for p in config["disks"]]
    require(len(disks) == 2 and disks[0] != disks[1], "need separate OS and replica disks")
    opened = set()
    for fd in (proc / "fd").iterdir():
        try:
            info = fd.stat()
            opened.add((info.st_dev, info.st_ino))
        except FileNotFoundError:
            continue
    require(all((d["device"], d["inode"]) in opened for d in disks)
            and start(pid) == ticks, "VM or disk mismatch")
    return dict(pid=pid, boot=boot_id(), start=ticks, disks=disks, uuid=str(ident))


def still_running(vm):
    require(boot_id() == vm["boot"] and start(vm["pid"]) == vm["start"],
            "original process changed")


def stopped(vm):
    require(boot_id() == vm["boot"], "host restarted")
    try:
        state, ticks = process(vm["pid"])
    except FileNotFoundError:
        return
    require(state in {"Z", "X"} and ticks == vm["start"], "VM still present")


def check(vm, root):
    stopped(vm)
    for index, disk in enumerate(vm["disks"]):
        path = root / f"fenced-{index}"
        require(pin(path) == dict(disk, path=str(path)) and stat.S_IMODE(path.stat().st_mode) == 0,
                "quarantine compromised")


def sync(directory):
    fd = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def isolate(vm, root):
    stopped(vm)
    for index, disk in enumerate(vm["disks"]):
        old = Path(disk["path"])
        path = root / f"fenced-{index}"
        if path.exists():
            require(pin(path) == dict(disk, path=str(path)), "unexpected quarantine file")
            # Resume an interrupted transition only in the private state
            # directory, never restoring the original boot path.
            path.chmod(0o600)
            source = path
        else:
            require(pin(old) == disk, "disk replaced")
            source = old
        with source.open("r+b") as image:
            # A QEMU still holding the disk has conflicting byte-range locks.
            fcntl.lockf(image.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            if source != path:
                old.rename(path)
            os.fchmod(image.fileno(), 0)
            os.fsync(image.fileno())
            sync(root)
            sync(old.parent)
    check(vm, root)
