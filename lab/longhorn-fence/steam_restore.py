"""Offline restore and client-free preflight for the isolated real-game fixture."""
import argparse
from datetime import datetime
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import socket
import ssl
import stat
import subprocess
import time
import uuid

import backup
import exercise
import machine
import provision
from provision import ROOT, GAMES, ROUTER, SAVED, TLS
import provider
import steam_archive as archive

SOURCE = "saved-factory-0"
CLAIM = "restore-steam-42"
GAME = "restored-factory"
NODE_PORT = 31777
OUT = ROOT/"outside"
TAR = OUT/"steam-42.tar"
RECEIPT = OUT/"steam-42.json"
RESTORED = OUT/"restored-42.json"
LAUNCHED = OUT/"launcher-42.json"
TRANSFER = Path(archive.__file__).read_text()
require = backup.require


def write(path, data):
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    machine.sync(path.parent)


def read(path, limit=65536):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
            and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= limit,
            "invalid private artifact")
    return path.read_bytes()


def guard():
    require(not any((p/".git").exists() for p in (ROOT, *ROOT.parents))
            and ROOT.stat().st_uid == os.getuid() and os.getuid() != 0
            and os.environ.get("KUBECONFIG") == str(ROOT/"kubeconfig")
            and (ROOT/"kubeconfig").resolve() == ROOT/"kubeconfig", "wrong lab directory")
    provision.guard()
    uid = (ROOT/"cluster.uid").read_text().strip()
    require(os.environ.get("ASTRO_LAB_CLUSTER_UID") == str(uuid.UUID(uid)), "wrong lab UID")
    storage = backup.get("storageclass", backup.CLASS)
    require(storage["provisioner"] == "driver.longhorn.io" and storage["reclaimPolicy"] == "Retain",
            "wrong storage")
    nodes = provision.get("nodes")["items"]
    require({n["metadata"]["name"] for n in nodes} == {"lab2", "lab3", "lab4"} and all(
        any(c["type"] == "Ready" and c["status"] == "True" for c in n["status"]["conditions"])
        for n in nodes), "wrong lab nodes")
    OUT.mkdir(mode=0o700, exist_ok=True)
    info = OUT.lstat()
    require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
            and info.st_uid == os.getuid(), "outside must be private")
    host = str(ipaddress.IPv4Address((ROOT/"public.ip").read_text().strip()))
    return dict(cluster=uid, endpoint=host+":18777", source=backup.binding(SOURCE),
                owner=backup.get("statefulset", "factory")["metadata"]["uid"])


def original_mount():
    proof = exercise.authority("factory")
    require(type(proof["observed_at"]) is int and 0 <= int(time.time())-proof["observed_at"] <= 15
            and proof["evidence"] is None and proof["mount"] and proof["mount"]["generation"] == 1,
            "missing or stale original writer proof")
    return proof["mount"]


def writer(identity):
    mount = original_mount()
    obj = exercise.pod("factory")
    volume = mount["volume"]
    spec = obj["spec"]
    game, = [c for c in spec["containers"] if c["name"] == "game"]
    env = {entry["name"]: entry.get("value") for entry in game["env"]}
    require(obj["status"]["phase"] == "Running" and mount["writer"]["node_name"] == spec["nodeName"] == "lab3"
            and mount["writer"]["pod_uid"] == obj["metadata"]["uid"]
            and not obj["metadata"].get("deletionTimestamp")
            and volume["statefulset_uid"] == identity["owner"] and volume["driver"] == "driver.longhorn.io"
            and [volume["pvc_uid"], volume["pv_uid"], volume["handle"]] == identity["source"]
            and game["image"] == provision.GAME and env["ASTRO_PUBLIC_IP"]+":"+env["ASTRO_PORT"]
            == identity["endpoint"] and any(m["name"] == "saved" and m["mountPath"] == SAVED and not
            any(m.get(key) for key in ("readOnly", "subPath", "subPathExpr")) for m in game["volumeMounts"])
            and any(vol["name"] == "saved" and vol["persistentVolumeClaim"]["claimName"] == SOURCE
                    for vol in spec["volumes"]), "unapproved source")
    require(any(ref["kind"] == "StatefulSet" and ref["uid"] == identity["owner"]
                and ref.get("controller") for ref in obj["metadata"]["ownerReferences"]),
            "unexpected game owner")
    require(exercise.api("factory", "players") == [], "a player is connected")
    return mount


def checkpoint():
    details, saved, settings = exercise.saved().splitlines()
    digest, path = saved.split("  ", 1)
    require(path.startswith("SaveGames/SAVE_1") and path.lower().endswith(".savegame")
            and details.split(" ", 2)[2] == path and re.fullmatch("[0-9a-f]{64}", digest)
            and re.fullmatch("[0-9a-f]{64}  -", settings)
            and settings.split()[0] != archive.sha(b""), "no usable SAVE_1 or settings")
    return dict(path=path, sha=digest, settings=settings.split()[0])


def capture():
    return backup.run("exec", "factory-0", "-c", "game", "--", "tar", "-C", SAVED,
                      "-cf", "-", "Config", "SaveGames")


def save(identity):
    require(not TAR.exists() and not RECEIPT.exists(), "backup already exists")
    before = writer(identity)
    point = checkpoint()
    data = capture()
    manifest = archive.inspect(data, point)
    require(manifest == archive.inspect(capture(), point) and checkpoint() == point
            and writer(identity) == before and guard() == identity, "source changed during backup")
    receipt = dict(identity=identity, checkpoint=point, manifest=manifest, sha256=archive.sha(data))
    write(TAR, data)
    write(RECEIPT, backup.encode(receipt))
    load(identity)
    print("Private backup verified. Archive SHA-256", receipt["sha256"])


def load(identity):
    receipt = json.loads(read(RECEIPT))
    data = read(TAR, archive.LIMIT)
    require(receipt["identity"] == identity and archive.sha(data) == receipt["sha256"]
            and archive.inspect(data, receipt["checkpoint"]) == receipt["manifest"],
            "archive, endpoint or source binding changed")
    return receipt, data


def offline(identity, running=False):
    state = provider.load(ROOT/"fence")
    original = state["worlds"]["factory"]["volume"]
    require(original["statefulset_uid"] == identity["owner"] and
            [original["pvc_uid"], original["pv_uid"], original["handle"]] == identity["source"],
            "wrong authority registration")
    if state["phase"] == "original":
        machine.still_running(state["vm"])
    else:
        require(state["phase"] == "granted", "incomplete fencing")
        machine.check(state["vm"], ROOT/"fence")
    require(not backup.run("get", "validatingwebhookconfiguration", "lab-fence",
                           "--ignore-not-found", "-o", "name"), "gate still installed")
    for ns, resource in ((ROUTER, "deployments"), (GAMES, "statefulsets")):
        workloads = provision.get("-n", ns, resource)["items"]
        require(all(w["spec"]["replicas"] == 0 for w in workloads), "active workloads")
        pods = provision.get("-n", ns, "pods")["items"]
        expected = [GAME] if running and ns == GAMES else []
        require([p["metadata"]["name"] for p in pods] == expected, "unexpected Pods")
    attachments = provision.get("volumeattachments")["items"]
    if running:
        require(len(attachments) == 1 and attachments[0]["spec"]["source"]["persistentVolumeName"]
                == backup.get("pvc", CLAIM)["spec"]["volumeName"]
                and attachments[0]["status"]["attached"], "wrong attachment")
    else:
        require(not attachments, "active CSI attachments")
    volumes = provision.get("-n", "longhorn-system", "volumes.longhorn.io")["items"]
    for sid in ("factory", "second"):
        original = state["worlds"][sid]["volume"]
        require(backup.binding("saved-"+sid+"-0") ==
                [original["pvc_uid"], original["pv_uid"], original["handle"]], "source changed")
        live, = [v for v in volumes if v["metadata"]["name"] == original["handle"]]
        require(live["status"]["state"] == "detached" and not live["status"].get("currentNodeID")
                and not live["spec"].get("nodeID"), "original volume still in use")


def independent(source, target, uid):
    require(len(source) == len(target) == 3 and target[0] == uid
            and all(old != new for old, new in zip(source, target)), "not a fresh claim")


def remove_helper(name, uid):
    # Server-side UID precondition prevents deleting a replacement after a race.
    require(re.fullmatch(CLAIM+"-[0-9a-f]{10}", name) and uid, "unexpected helper identity")
    body = dict(apiVersion="v1", kind="DeleteOptions", preconditions=dict(uid=uid))
    provision.k("delete", "--raw", f"/api/v1/namespaces/{GAMES}/pods/{name}", "-f", "-",
                data=json.dumps(body))
    backup.run("wait", "--for=delete", "pod/"+name, "--timeout=120s")


def restore(identity):
    receipt, data = load(identity)
    require(not RESTORED.exists(), "already restored")
    offline(identity)
    uid = backup.create("PersistentVolumeClaim", CLAIM, dict(storageClassName=backup.CLASS,
                        accessModes=["ReadWriteOnce"], resources=dict(requests=dict(storage="1Gi"))))
    name = CLAIM+"-"+uuid.uuid4().hex[:10]
    mount = dict(name="saved", mountPath=SAVED)
    spec = provision.pod([dict(name="game", image=backup.IMAGE, command=["sleep", "600"],
                         volumeMounts=[mount], securityContext=dict(allowPrivilegeEscalation=False,
                         capabilities=dict(drop=["ALL"])))],
                         [dict(name="saved", persistentVolumeClaim=dict(claimName=CLAIM))], "default")
    spec.update(restartPolicy="Never", nodeSelector={"kubernetes.io/hostname":"lab4"})
    pod_uid = backup.create("Pod", name, spec)
    try:
        backup.run("wait", "--for=condition=Ready", "pod/"+name, "--timeout=150s")
        backup.check_target(name, pod_uid, CLAIM, mount)
        target = backup.binding(CLAIM)
        independent(identity["source"], target, uid)
        for action in ("restore", "verify"):
            backup.run("exec", "-i", name, "-c", "game", "--", "python3", "-B", "-c", TRANSFER,
                       action, SAVED, receipt["manifest"], data=data if action == "restore" else b"")
            backup.check_target(name, pod_uid, CLAIM, mount)
            require(target == backup.binding(CLAIM) and guard() == identity, "binding changed")
    finally:
        remove_helper(name, pod_uid)
    write(RESTORED, backup.encode(dict(archive=receipt["sha256"], target=target)))
    print("Verified complete metadata and content on retained claim", CLAIM, "PVC UID", uid)


def launcher(manifest):
    spec = provision.game_spec("factory", True)
    spec.pop("affinity")
    spec.update(nodeSelector={"kubernetes.io/hostname":"lab4"}, restartPolicy="Never")
    spec["securityContext"]["fsGroupChangePolicy"] = "OnRootMismatch"
    spec["volumes"] = [v for v in spec["volumes"] if v["name"] != "password"]
    spec["volumes"].append(dict(name="saved", persistentVolumeClaim=dict(claimName=CLAIM)))
    check = dict(name="verify", image=backup.IMAGE, command=["python3", "-B", "-c", TRANSFER,
                 "verify", SAVED, manifest], volumeMounts=[provision.mount("saved", SAVED)],
                 securityContext=dict(allowPrivilegeEscalation=False, capabilities=dict(drop=["ALL"])))
    install, = [c for c in spec["initContainers"] if c["name"] == "install"]
    spec["initContainers"] = [check, install]
    return spec


def restored(identity):
    receipt, _ = load(identity)
    record = json.loads(read(RESTORED))
    target = backup.binding(CLAIM)
    independent(identity["source"], target, record["target"][0])
    require(record == dict(archive=receipt["sha256"], target=target), "restore identity mismatch")
    return receipt, target


def launch(identity):
    receipt, target = restored(identity)
    offline(identity)
    require(not LAUNCHED.exists(), "launcher already created")
    volume = provision.get("-n", "longhorn-system", "volumes.longhorn.io", target[2])
    require(volume["status"]["state"] == "detached" and not volume["spec"].get("nodeID"),
            "wait for helper detach")
    labels = provision.label(GAME)
    service = dict(type="NodePort", selector=labels, ports=[
        dict(name="game", protocol="UDP", port=18777, targetPort=18777, nodePort=NODE_PORT)])
    service_uid = backup.create("Service", GAME, service)
    spec = launcher(receipt["manifest"])
    require(guard() == identity and backup.binding(CLAIM) == target, "binding changed")
    offline(identity)
    pod = dict(apiVersion="v1", kind="Pod", metadata=dict(name=GAME, namespace=GAMES,
               labels=labels), spec=spec)
    result = json.loads(backup.run("create", "-f", "-", "-o", "json", data=backup.encode(pod)))
    write(LAUNCHED, backup.encode(dict(pod=result["metadata"]["uid"], service=service_uid,
                                     target=target)))
    print("Launcher created on the fresh claim. Keep the gateway closed pending verification.")


def checker(port, path, role):
    # Only expose a short-lived localhost socket. Authenticate both TLS peers
    # against the original checker DNS identity, independent of the Router.
    cmd = ["kubectl", "--kubeconfig", os.environ["KUBECONFIG"], "-n", GAMES,
           "port-forward", "--address=127.0.0.1", "pod/"+GAME, ":"+str(port)]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            require(select.select([process.stdout], [], [], 15)[0], "checker tunnel timeout")
            address = re.search(rb"127\.0\.0\.1:(\d+) -> ", process.stdout.readline())
            require(address, "checker tunnel unavailable")
            context = ssl.create_default_context(cafile=TLS/"checker-ca.crt")
            context.load_cert_chain(TLS/(role+".crt"), TLS/(role+".key"))
            host = "factory-checker.astro-servers.svc"
            conn = http.client.HTTPSConnection(host, port, context=context, timeout=10)
            try:
                raw = socket.create_connection(("127.0.0.1", int(address[1])), timeout=10)
                conn.sock = context.wrap_socket(raw, server_hostname=host)
                headers = {"X-Astro-Actor": "operator", "X-Astro-Permission": "view",
                           "X-Astro-Server-Id": "factory"} if port == 8444 else {}
                conn.request("GET", path, headers=headers)
                response = conn.getresponse()
                require(response.status == 200, "checker not ready")
                return json.loads(response.read())
            finally:
                conn.close()
        finally:
            process.terminate()


def healthy(status, uid, started):
    local = status["local"]
    require(status["server_id"] == "factory" and status["pod_uid"] == uid
            and local["state"] == "ready" and local["udp_bound"] and local["rcon_responded"]
            and status["world"]["name"] == "SAVE_1" and 0 <= local["sample_age_ms"] <= 30000
            and datetime.fromisoformat(local["probe_started_at"]) > datetime.fromisoformat(started),
            "restored checker is not reporting a fresh SAVE_1")


def verify(identity):
    receipt, target = restored(identity)
    record = json.loads(read(LAUNCHED))
    offline(identity, running=True)
    pod = backup.get("pod", GAME)
    service = backup.get("service", GAME)
    game, = [entry for entry in pod["status"]["containerStatuses"] if entry["name"] == "game"]
    require(record == dict(pod=pod["metadata"]["uid"], service=service["metadata"]["uid"], target=target)
            and pod["spec"]["nodeName"] == "lab4" and not pod["metadata"].get("deletionTimestamp")
            and any(v["name"] == "saved" and v["persistentVolumeClaim"]["claimName"] == CLAIM
                    for v in pod["spec"]["volumes"])
            and any(c["name"] == "verify" and c["state"]["terminated"]["exitCode"] == 0
                    for c in pod["status"]["initContainerStatuses"])
            and service["spec"]["selector"] == provision.label(GAME)
            and service["spec"]["ports"][0]["nodePort"] == NODE_PORT, "launcher changed")
    logs = backup.run("logs", GAME, "-c", "game", "--tail=250")
    require(b"PlayFab registered a new lobby" in logs and b"Dedicated Server ready" in logs,
            "waiting for launcher or PlayFab")
    healthy(checker(8443, "/status", "checker-client"), record["pod"],
            game["state"]["running"]["startedAt"])
    require(checker(8444, "/players", "management-client") == [], "player connected")
    point = receipt["checkpoint"]
    script = """set -euo pipefail
cd /astrotux/AstroneerServer/Astro/Saved
sha256sum -- "$1"
grep -E '^(ServerPassword|ServerName|ServerGuid|PublicIP|AutoSaveGameInterval)=' Config/WindowsServer/AstroServerSettings.ini | sha256sum
"""
    lines = backup.run("exec", GAME, "-c", "game", "--", "bash", "-ec", script,
                       "verify", point["path"]).decode().splitlines()
    require(lines == [point["sha"]+"  "+point["path"], point["settings"]+"  -"]
            and backup.binding(CLAIM) == target and backup.get("pod", GAME)["metadata"]["uid"]
            == record["pod"], "restored checkpoint or settings changed")
    print("Verified fresh checker, PlayFab lobby, SAVE_1, settings and zero connected players.")


def main():
    os.umask(0o077)
    actions = dict(backup=save, restore=restore, launch=launch, verify=verify)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=actions)
    stage = parser.parse_args().stage
    try:
        actions[stage](guard())
    except Exception as exc:
        # No raw command output, paths from the archive or credential-bearing JSON.
        error = str(exc) if type(exc) in (ValueError, RuntimeError) and not isinstance(
            exc, json.JSONDecodeError) else type(exc).__name__
        raise SystemExit(f"Steam {stage} held ({error})") from None


if __name__ == "__main__":
    main()
