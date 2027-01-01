"""Off-cluster round trip of the two probe_game.py fixtures, before fencing only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import uuid

SAVED = "/astrotux/AstroneerServer/Astro/Saved"
IMAGE = "docker.io/library/python:3.12-alpine"
CLASS = "astro-worlds"
NS = "astro-servers"
PORTS = {"factory": 18777, "second": 18778}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, data=None):
    result = subprocess.run(["kubectl", "--kubeconfig", os.environ["KUBECONFIG"],
                             "--namespace", NS, *args], input=data, capture_output=True, timeout=180)
    require(result.returncode == 0, "kubectl " + args[0] + " failed")
    return result.stdout


def get(kind, name):
    return json.loads(run("get", kind, name, "-o", "json"))


def guard(directory):
    path = Path(os.environ["KUBECONFIG"])
    uid = os.environ["ASTRO_LAB_CLUSTER_UID"]
    require(path.is_absolute() and path.is_file() and ":" not in str(path)
            and str(uuid.UUID(uid)) == uid,
            "require explicit lab kubeconfig and kube-system UID")
    require(directory.is_absolute() and directory.resolve() == directory
            and not any((p / ".git").exists() for p in (directory, *directory.parents)),
            "use an absolute directory outside Git")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.stat()
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
            "use a private backup directory")
    require(get("namespace", "kube-system")["metadata"]["uid"] == uid, "wrong cluster")
    nodes = json.loads(run("get", "nodes", "-o", "json"))["items"]
    require({node["metadata"]["name"] for node in nodes} == {"lab2", "lab3", "lab4"},
            "wrong lab nodes")
    require(get("storageclass", CLASS)["provisioner"] == "driver.longhorn.io", "wrong storage")
    hooks = json.loads(run("get", "validatingwebhookconfigurations", "-o", "json"))["items"]
    require(not any("pods/binding" in rule["resources"] for item in hooks
                    for hook in item["webhooks"] for rule in hook["rules"]),
            "run only before installing the fence")
    return uid


def binding(claim):
    pvc = get("pvc", claim)
    pv = get("pv", pvc["spec"]["volumeName"])
    ref = pv["spec"]["claimRef"]
    csi = pv["spec"]["csi"]
    require(all(obj["status"]["phase"] == "Bound" and not obj["metadata"].get("deletionTimestamp")
                and obj["spec"]["storageClassName"] == CLASS
                and obj["spec"]["accessModes"] == ["ReadWriteOnce"] for obj in (pvc, pv))
            and ref["namespace"] == NS and ref["name"] == claim
            and ref["uid"] == pvc["metadata"]["uid"]
            and pv["spec"]["persistentVolumeReclaimPolicy"] == "Retain"
            and csi["driver"] == "driver.longhorn.io" and csi["volumeHandle"],
            "unexpected volume binding")
    return [pvc["metadata"]["uid"], pv["metadata"]["uid"], csi["volumeHandle"]]


def source(sid):
    pod = get("pod", sid + "-0")
    spec = pod["spec"]
    game = next(c for c in spec["containers"] if c["name"] == "game")
    owner = get("statefulset", sid)["metadata"]["uid"]
    require(any(ref["kind"] == "StatefulSet" and ref["uid"] == owner and ref.get("controller")
                for ref in pod["metadata"]["ownerReferences"]), "wrong game owner")
    mount = next(m for m in game["volumeMounts"] if m["mountPath"] == SAVED)
    claim = "saved-" + sid + "-0"
    require(pod["status"]["phase"] == "Running" and not pod["metadata"].get("deletionTimestamp")
            and game["image"] == IMAGE and mount["name"] == "saved"
            and game["command"] == ["python3", "-B", "/probe/probe_game.py"]
            and any(vol.get("configMap", {}).get("name") == "probe" for vol in spec["volumes"])
            and any(entry["name"] == "GAME_PORT" and entry.get("value") == str(PORTS[sid])
                    for entry in game["env"])
            and not mount.get("readOnly") and not mount.get("subPathExpr")
            and mount.get("subPath", "") in ("", "world")
            and any(v["name"] == "saved" and v["persistentVolumeClaim"]["claimName"] == claim
                    for v in spec["volumes"]), "unexpected game fixture")
    return dict(pod=pod["metadata"]["uid"], volume=binding(claim),
                subpath=mount.get("subPath", ""))


# Execute in the game and restore containers. Only four small fixture files
# and their parent directories can cross this interface. Never unpack a tarball.
TRANSFER = r"""
import json, os, stat, sys
from pathlib import Path
root = Path(sys.argv[1])
dirs = (".", "Config", "Config/WindowsServer")
files = ("marker", "writers", "Config/WindowsServer/Engine.ini",
         "Config/WindowsServer/AstroServerSettings.ini")
if sys.argv[2] == "write":
    data = json.load(sys.stdin)
    for name in dirs[1:]:
        (root / name).mkdir()
    for name in files:
        with (root / name).open("x") as stream:
            stream.write(data[name][3])
            stream.flush()
            os.fsync(stream.fileno())
    for name in reversed(dirs + files):
        path = root / name
        if stat.S_IMODE(path.stat().st_mode) != data[name][0]:
            path.chmod(data[name][0])
    os.sync()
result = {}
for name in dirs + files:
    path = root / name
    info = path.lstat()
    if name in dirs:
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError()
        content = None
    else:
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 4096:
            raise ValueError()
        content = path.read_text()
    result[name] = [stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid, content]
print(json.dumps(result))
"""


def transfer(pod, data=None):
    return json.loads(run("exec", "-i", pod, "-c", "game", "--", "python3", "-c",
                          TRANSFER, SAVED, "read" if data is None else "write",
                          data=json.dumps(data).encode()))


def validate(data, pod, sid):
    require(set(data) == {".", "Config", "Config/WindowsServer", "marker", "writers",
                          "Config/WindowsServer/Engine.ini", "Config/WindowsServer/AstroServerSettings.ini"}
            and all(len(entry) == 4 and entry[2] == 1000
                    and (entry[1] == 1000 or (name == "." and entry[1] == 0))
                    and type(entry[0]) is int and 0 <= entry[0] <= 0o2777
                    for name, entry in data.items()), "invalid fixture metadata")
    require(re.fullmatch("[0-9a-f]{64}", data["marker"][3])
            and data["writers"][3].endswith(pod + "\n")
            and all(str(uuid.UUID(line)) == line for line in data["writers"][3].splitlines())
            and data["Config/WindowsServer/Engine.ini"][3] == f"[URL]\nPort={PORTS[sid]}\n"
            and re.fullmatch(r"\[/Script/Astro.AstroServerSettings\]\nConsolePassword=[0-9a-f]{48}\n",
                             data["Config/WindowsServer/AstroServerSettings.ini"][3]),
            "unexpected probe game data")


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def backup(sid, uid, archive):
    origin = source(sid)
    data = transfer(sid + "-0")
    validate(data, origin["pod"], sid)
    require(data == transfer(sid + "-0") and source(sid) == origin, "source changed during capture")
    payload = dict(cluster=uid, server=sid, source=origin, data=data)
    digest = hashlib.sha256(encode(payload)).hexdigest()
    with tempfile.NamedTemporaryFile(dir=archive.parent) as temp:
        temp.write(encode(dict(payload=payload, sha256=digest)))
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, archive)
    return digest


def create(kind, name, spec):
    body = dict(apiVersion="v1", kind=kind, metadata=dict(name=name, namespace=NS), spec=spec)
    return json.loads(run("create", "-f", "-", "-o", "json", data=encode(body)))["metadata"]["uid"]


def check_target(pod, uid, claim, mount):
    obj = get("pod", pod)
    meta, spec = obj["metadata"], obj["spec"]
    game, = spec["containers"]
    volume, = spec["volumes"]
    require(meta["uid"] == uid and not meta.get("deletionTimestamp")
            and obj["status"]["phase"] == "Running"
            and spec["automountServiceAccountToken"] is False
            and not spec.get("hostNetwork") and not spec.get("initContainers")
            and game["name"] == "game" and game["image"] == IMAGE
            and game["command"] == ["sleep", "600"]
            and game["volumeMounts"] == [mount]
            and volume["name"] == "saved" and volume["persistentVolumeClaim"]["claimName"] == claim
            and not volume["persistentVolumeClaim"].get("readOnly"), "unexpected restore pod")


def restore(sid, uid, archive):
    info = archive.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
            and stat.S_IMODE(info.st_mode) == 0o600 and info.st_size < 32768,
            "invalid backup file")
    record = json.loads(archive.read_bytes())
    payload = record["payload"]
    digest = hashlib.sha256(encode(payload)).hexdigest()
    require(record["sha256"] == digest and payload["cluster"] == uid and payload["server"] == sid,
            "backup identity or checksum mismatch")
    origin = payload["source"]
    data = payload["data"]
    validate(data, origin["pod"], sid)
    require(source(sid) == origin, "source binding changed")
    claim = "restore-" + sid
    claim_uid = create("PersistentVolumeClaim", claim, dict(storageClassName=CLASS,
                       accessModes=["ReadWriteOnce"], resources=dict(requests=dict(storage="1Gi"))))
    pod = claim + "-" + uuid.uuid4().hex[:10]
    mount = dict(name="saved", mountPath=SAVED)
    if origin["subpath"]:
        mount["subPath"] = origin["subpath"]
    pod_uid = create("Pod", pod, dict(restartPolicy="Never", automountServiceAccountToken=False,
                     securityContext=dict(runAsUser=1000, runAsGroup=1000, fsGroup=1000,
                                          runAsNonRoot=True, seccompProfile=dict(type="RuntimeDefault")),
                     volumes=[dict(name="saved", persistentVolumeClaim=dict(claimName=claim))],
                     containers=[dict(name="game", image=IMAGE, command=["sleep", "600"],
                                      securityContext=dict(allowPrivilegeEscalation=False,
                                                           capabilities=dict(drop=["ALL"])),
                                      volumeMounts=[mount])]))
    try:
        run("wait", "--for=condition=Ready", "pod/" + pod, "--timeout=150s")
        check_target(pod, pod_uid, claim, mount)
        target = binding(claim)
        require(target[0] == claim_uid and all(a != b for a, b in zip(target, origin["volume"])),
                "target is not independent")
        require(transfer(pod, data) == data and transfer(pod) == data and binding(claim) == target,
                "restored data or permissions differ")
        check_target(pod, pod_uid, claim, mount)
        print("Retained claim", claim, "PVC UID", target[0], "PV UID", target[1])
    finally:
        run("delete", "pod", pod, "--wait=true", "--timeout=90s")
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "restore"))
    parser.add_argument("server", choices=PORTS)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    uid = guard(args.directory)
    archive = args.directory / (args.server + ".json")
    operation = backup if args.action == "backup" else restore
    digest = operation(args.server, uid, archive)
    print(args.action, args.server, "SHA-256", digest)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, StopIteration, subprocess.SubprocessError):
        raise SystemExit("Lab backup refused or verification failed") from None
