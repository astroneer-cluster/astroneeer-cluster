"""Shared validation code for the private host, copy Pod and read-only init check."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import sys
import tarfile

LIMIT = 256 * 1024 * 1024
ROOTS = ("Config", "SaveGames")
SETTINGS = "Config/WindowsServer/AstroServerSettings.ini"
OWNER = (1000, 1000)


def require(condition):
    if not condition:
        raise ValueError("invalid Steam archive or restored tree")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(manifest):
    return sha(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode())


def entries(stream):
    result = {}
    for entry in stream:
        path = Path(entry.name)
        directory = entry.isdir()
        require(len(result) < 4096 and path.parts and path.parts[0] in ROOTS
                and ".." not in path.parts and path.as_posix() == entry.name and entry.name not in result
                and "\\" not in entry.name and entry.name.isprintable()
                and (directory or entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE))
                and not entry.linkname and not entry.sparse and (entry.uid, entry.gid) == OWNER
                and 0 <= entry.mode <= 0o2777
                and not entry.mode & (0o1000 if directory else 0o3000)
                and 0 <= entry.size <= LIMIT and (not directory or not entry.size)
                and type(entry.mtime) is int and entry.mtime >= 0)
        if len(path.parts) > 1:
            require(path.parent.as_posix() in result and result[path.parent.as_posix()][0])
        else:
            require(directory)
        content = None if directory else sha(stream.extractfile(entry).read())
        result[entry.name] = [directory, entry.mode, entry.uid, entry.gid, entry.mtime,
                              entry.size, content]
    require(SETTINGS in result and result[SETTINGS][5] > 0
            and any(name.startswith("SaveGames/SAVE_1") and name.lower().endswith(".savegame")
                    and fields[5] > 0 for name, fields in result.items()))
    return result


def inspect(data, checkpoint=None):
    require(0 < len(data) <= LIMIT)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as stream:
        manifest = entries(stream)
        if checkpoint is not None:
            path = checkpoint["path"]
            require(path.startswith("SaveGames/SAVE_1") and path.lower().endswith(".savegame")
                    and path in manifest and manifest[path][-1] == checkpoint["sha"])
            # Match exercise.saved() byte-for-byte, preserving Windows CRLF.
            keys = (b"ServerPassword=", b"ServerName=", b"ServerGuid=", b"PublicIP=",
                    b"AutoSaveGameInterval=")
            lines = stream.extractfile(SETTINGS).read().split(b"\n")
            selected = b"".join(line+b"\n" for line in lines if line.startswith(keys))
            require(selected and sha(selected) == checkpoint["settings"])
    return fingerprint(manifest)


def readback(root):
    require(all(p.name in ROOTS or p.name == "lost+found" for p in root.iterdir()))
    manifest = {}

    def visit(path):
        info = path.lstat()
        directory = stat.S_ISDIR(info.st_mode)
        require(directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= LIMIT))
        manifest[path.relative_to(root).as_posix()] = [
            directory, stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid, int(info.st_mtime),
            0 if directory else info.st_size, None if directory else sha(path.read_bytes())]
        if directory:
            for child in path.iterdir():
                visit(child)

    for name in ROOTS:
        visit(root / name)
    return fingerprint(manifest)


def restore(root, data, expected):
    require(inspect(data) == expected)
    require(not [p for p in root.iterdir() if p.name != "lost+found"])
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as stream:
        for entry in stream:
            path = root / entry.name
            if entry.isdir():
                path.mkdir(mode=0o700)
            else:
                with path.open("xb") as output:
                    output.write(stream.extractfile(entry).read())
                    output.flush()
                    os.fsync(output.fileno())
        for entry in reversed(stream.getmembers()):
            path = root / entry.name
            path.chmod(entry.mode)
            os.utime(path, (entry.mtime, entry.mtime))
            sync(path)
    sync(root)
    require(readback(root) == expected)


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        action, directory, expected = sys.argv[1:]
        if action == "restore":
            restore(Path(directory), sys.stdin.buffer.read(LIMIT+1), expected)
        else:
            require(action == "verify" and readback(Path(directory)) == expected)
    except Exception:
        raise SystemExit("Steam archive verification failed") from None
