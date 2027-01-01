"""Exercise the installed lab. Operate from its private host directory only."""
import argparse
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import ssl
import subprocess
import time

import machine
import provider
from provision import CONTROL, GAMES, ROOT, ROUTER, SAVED, SERVERS, TLS, get, guard, k


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def request(server, path, role, ca, method="GET", headers=None, port=443):
    context = ssl.create_default_context(cafile=TLS/(ca+"-ca.crt"))
    if role:
        context.load_cert_chain(TLS/(role+".crt"), TLS/(role+".key"))
    conn = http.client.HTTPSConnection(server, port, context=context, timeout=5)
    try:
        conn.request(method, path, headers=headers or {})
        res = conn.getresponse()
        return res.status, res.read()
    finally:
        conn.close()


def authority(sid):
    status, body = request("172.29.142.1", "/v1/recovery/"+sid, "provider-client", "authority", port=9443)
    require(status == 200, f"provider {sid} returned {status}")
    return json.loads(body)


def api(sid, route="status", start=False):
    headers = {"Authorization": "Bearer "+(TLS/"operator").read_text().strip()}
    if start:
        headers["Idempotency-Key"] = "lab-start-"+sid
    status, body = request("172.29.142.2", "/api/"+sid+"/"+route, None, "ingress",
                           "POST" if start else "GET", headers, 30443)
    require(status in (200, 202), f"API {sid}/{route} returned {status}")
    return json.loads(body)


def state(sid):
    cm = get("-n", ROUTER, "cm", "astro-router-state-"+sid)
    return json.loads(cm["data"]["state.json"])


def pod(sid):
    return get("-n", GAMES, "pod", sid+"-0")


def check_udp(sid, expected=True):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(1.5)
        sock.sendto(b"probe", ("172.29.142.2", 12000+SERVERS[sid]))
        try:
            reply = sock.recv(256)
        except (TimeoutError, ConnectionRefusedError):
            require(not expected, f"no route for {sid}")
            return
    require(expected and reply == sid.encode(), f"unexpected UDP response for {sid}")


def marker(sid):
    return k("-n", GAMES, "exec", sid+"-0", "-c", "game", "--", "cat", SAVED+"/marker").strip()


def ready(sid, generation, steam=False):
    evidence = authority(sid)
    mount = evidence["mount"]
    require(mount and mount["generation"] == generation, f"{sid}: mount not ready")
    writer = mount["writer"]
    game = pod(sid)
    require(game["metadata"]["uid"] == writer["pod_uid"] and game["spec"]["nodeName"] == writer["node_name"],
            "wrong game")
    history = state(sid)["recovery"]
    require(history["attempt"]["volume"] == mount["volume"], "wrong volume")
    require(history.get("admitted") == (evidence["evidence"] or {}).get("grant"), "grant not committed")
    if not steam or sid != "factory":
        check_udp(sid)
    else:
        logs = k("-n", GAMES, "logs", "factory-0", "-c", "game", "--tail=120")
        require("PlayFab registered a new lobby" in logs and "Dedicated Server ready" in logs,
                "waiting for PlayFab")
        require(api(sid)["local"]["state"] == "ready", "waiting for checker")
    print(sid, writer["node_name"], writer["pod_uid"], "generation", generation)


def wait_for(check, timeout=240):
    end = time.monotonic()+timeout
    while True:
        try:
            return check()
        except (RuntimeError, KeyError, TimeoutError, ConnectionError, subprocess.CalledProcessError) as exc:
            if time.monotonic() >= end:
                raise
            print("Waiting:", exc, flush=True)
            time.sleep(3)


def bootstrap(steam=False):
    for sid in SERVERS:
        wait_for(lambda: ready(sid, 1, steam), 540)
        info = api(sid)
        require(info["server_id"] == sid and info["local"]["state"] == "ready", "wrong checker")
        if steam and sid == "factory":
            continue
        target = ROOT/(sid+".marker")
        if target.exists():
            require(marker(sid) == target.read_text(), "marker changed")
        else:
            target.write_text(marker(sid))
    if not steam:
        require(marker("factory") != marker("second"), "shared saved data")
    for name in (CONTROL, "astro-api"):
        members = get("-n", ROUTER, "pods", "-l", "app.kubernetes.io/name="+name)["items"]
        require(len(members) == 2 and len({p["spec"]["nodeName"] for p in members}) == 2, "not redundant")
    require(len(get("volumeattachments")["items"]) == 2, "unexpected attachment count")
    for sid in SERVERS:
        require(pod(sid)["status"]["phase"] == "Running", "game not running")
    print("Two distinct active worlds, two API and two controller instances")


def denied():
    old = authority("factory")["mount"]
    if old is None:
        old = provider.load(ROOT/"fence")["worlds"]["factory"]
    name = get("-n", GAMES, "pvc", "saved-factory-0")["spec"]["volumeName"]
    require(get("pv", name)["spec"]["csi"]["volumeHandle"] == old["volume"]["handle"], "wrong PV")
    candidate = dict(apiVersion="storage.k8s.io/v1", kind="VolumeAttachment",
                     metadata=dict(name="unapproved-lab-attachment"),
                     spec=dict(attacher="driver.longhorn.io", nodeName="lab3",
                               source=dict(persistentVolumeName=name)))
    extra = dict(apiVersion="v1", kind="Pod", metadata=dict(name="unapproved-lab-pod", namespace=GAMES),
                 spec=dict(nodeName="lab4", containers=[dict(name="probe", image="docker.io/library/python:3.12-alpine")],
                           volumes=[dict(name="saved", persistentVolumeClaim=dict(claimName="saved-factory-0"))]))
    for obj in (candidate, extra):
        result = subprocess.run(["kubectl", "--kubeconfig", str(ROOT/"kubeconfig"), "create",
                                 "--dry-run=server", "-f", "-"], input=json.dumps(obj), text=True,
                                capture_output=True)
        require(result.returncode and "admission webhook" in result.stderr and "denied" in result.stderr,
                "admission did not reject "+obj["kind"]+": "+result.stderr[:180])
    print("Rejected independent second writer and attachment")


def saved():
    script = """set -eu
cd /astrotux/AstroneerServer/Astro/Saved
file=$(find SaveGames -type f -iname 'SAVE_1*.savegame' -printf '%T@ %p\\n' | sort -nr | head -n 1 | cut -d' ' -f2-)
test -s "$file"
stat -c '%Y %s %n' "$file"
sha256sum "$file"
grep -E '^(ServerPassword|ServerName|ServerGuid|PublicIP|AutoSaveGameInterval)=' Config/WindowsServer/AstroServerSettings.ini | sha256sum
"""
    return k("-n", GAMES, "exec", "factory-0", "-c", "game", "--", "bash", "-ec", script)


def check_save():
    record = (ROOT/"save.checkpoint").read_text().splitlines()
    path = record[1].split("  ", 1)[1]
    require(path.startswith("SaveGames/SAVE_1") and ".." not in path, "unexpected save path")
    script = """set -eu
cd /astrotux/AstroneerServer/Astro/Saved
sha256sum "$1"
grep -E '^(ServerPassword|ServerName|ServerGuid|PublicIP|AutoSaveGameInterval)=' Config/WindowsServer/AstroServerSettings.ini | sha256sum
"""
    current = k("-n", GAMES, "exec", "factory-0", "-c", "game", "--", "bash", "-ec", script,
                "check", path).splitlines()
    require(current == record[1:], "save or settings differ")
    print("Original Steam save and settings match")


def failure(steam=False, handover=False):
    # Only the registered disposable game VM is eligible. Never target a guessed PID.
    state = provider.load(ROOT/"fence")
    require(state["phase"] == "original" and state["config"]["previous_node"] == "lab3",
            "already used or unexpected VM")
    vm = state["vm"]
    require(vm == machine.observe(state["config"], vm["uuid"]), "VM identity changed")
    require(all((ROOT/(sid+".marker")).read_text() == marker(sid) for sid in SERVERS
                if not steam or sid != "factory"), "world changed")
    for sid in SERVERS:
        ready(sid, 1, steam)
    denied()
    active = [v for v in get("-n", "longhorn-system", "volumes.longhorn.io")["items"]
              if v["status"]["state"] == "attached"]
    require(len(active) == 2 and all(v["status"]["robustness"] == "healthy" for v in active),
            "replication incomplete")
    require(len(get("nodes")["items"]) == 3 and all(
        any(c["type"] == "Ready" and c["status"] == "True" for c in n["status"]["conditions"])
        for n in get("nodes")["items"]), "no quorum margin")
    if steam:
        require(len(api("factory", "players")) == 1, "need one Steam player")
        record = saved()
        require(0 <= time.time()-int(record.split()[0]) < 60, "need a recent autosave")
        (ROOT/"save.checkpoint").write_text(record)
        print("Recorded Steam save", record.splitlines()[0], flush=True)
    process = os.pidfd_open(vm["pid"])
    try:
        machine.still_running(vm)
        print("Fault at", time.strftime("%FT%TZ", time.gmtime()), flush=True)
        signal.pidfd_send_signal(process, signal.SIGKILL)
    finally:
        os.close(process)
    for _ in range(50):
        if not Path(f"/proc/{vm['pid']}").exists():
            break
        time.sleep(0.1)
    machine.stopped(vm)
    time.sleep(3)
    check_udp("factory", False)
    provider.quarantine(ROOT/"fence")
    print("Independent host quarantine persisted", flush=True)
    require(authority("factory")["mount"] is None, "retired writer is still authorized")
    denied()
    if handover:
        from continuity import storage
        storage()
    k("taint", "node", "lab3", "node.kubernetes.io/out-of-service=nodeshutdown:NoExecute")
    print("Out-of-service taint applied only after shutdown and quarantine", flush=True)
    wait_for(lambda: check_udp("second"), 160)


def recovered(steam=False):
    wait_for(lambda: ready("factory", 2, steam), 600)
    ready("second", 1)
    for sid in SERVERS:
        if steam and sid == "factory":
            check_save()
        else:
            require(marker(sid) == (ROOT/(sid+".marker")).read_text(), "world changed")
        info = api(sid)
        require(info["server_id"] == sid and info["local"]["state"] == "ready", "wrong checker")
    denied()
    print("Recovered the original world on lab4 and retained the second world")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["bootstrap", "denied", "failure", "recovered"])
    parser.add_argument("--steam", action="store_true")
    parser.add_argument("--handover", action="store_true",
                        help="exercise a leadership change during the simulated storage hold")
    args = parser.parse_args()
    if args.handover and (args.stage != "failure" or args.steam):
        parser.error("--handover requires the simulated failure stage")
    guard()
    if args.stage == "denied":
        denied()
    elif args.stage == "failure":
        failure(args.steam, args.handover)
    else:
        {"bootstrap": bootstrap, "recovered": recovered}[args.stage](args.steam)


if __name__ == "__main__":
    main()
