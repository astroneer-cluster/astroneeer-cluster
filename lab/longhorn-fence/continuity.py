"""Test control Pod handover in the disposable three-node probe lab.

Run pending and maintenance before the game-node fault. Run storage after
quarantine and before the out-of-service taint, then complete after recovery.
Stop is terminal for the fixed world. Never scale the games from this script.
"""
import argparse
import http.client
import json
import os
import re
import ssl
import time
import uuid

import cluster
import machine
import provider
from exercise import authority, check_udp, ready, require, state
from provision import CONTROL, ENDPOINTS, GAMES, ROOT, ROUTER, TLS, get, guard, k

CHECKPOINT = ROOT / "storage-operation.json"


def validate_lab(phase):
    require(os.environ.get("KUBECONFIG") == str(ROOT / "kubeconfig"), "wrong lab kubeconfig")
    guard()
    fence = provider.load(ROOT / "fence")
    config = fence["config"]
    require(fence["phase"] == phase and config["api_servers"] == ENDPOINTS
            and config["kubeconfig"] == str(ROOT / "kubeconfig")
            and config["webhook_name"] == "lab-fence"
            and (config["server_id"], config["fixed_server_id"]) == ("factory", "second"),
            "wrong lab phase or registration")
    nodes = get("nodes")["items"]
    require({n["metadata"]["name"] for n in nodes} == {"lab2", "lab3", "lab4"}, "wrong lab nodes")
    cluster.verify_rules(config, get("validatingwebhookconfiguration", "lab-fence"))
    for sid in ("factory", "second"):
        game = get("-n", GAMES, "statefulset", sid)
        instance = next(c for c in game["spec"]["template"]["spec"]["containers"] if c["name"] == "game")
        require(instance.get("command") == ["python3", "-B", "/probe/probe_game.py"]
                and game["spec"]["replicas"] == 1, "expected two running probe fixtures")
        history = state(sid)["recovery"]
        require(history["attempt"]["volume"] == fence["worlds"][sid]["volume"]
                and history["attempt"]["previous"] == fence["worlds"][sid]["writer"],
                "unexpected recovery history")
    if phase == "original":
        machine.still_running(fence["vm"])
        ready("factory", 1)
    else:
        machine.check(fence["vm"], ROOT / "fence")
    # The isolated game node may also have hosted the Kubernetes API
    # connection. Allow the surviving controller to regain its route first.
    if phase == "quarantined":
        wait_until(lambda: udp_ready("second"))
    ready("second", 1)


def api(sid, path, key=None):
    context = ssl.create_default_context(cafile=TLS / "ingress-ca.crt")
    headers = {"Authorization": "Bearer " + (TLS / "operator").read_text().strip()}
    if key:
        headers["Idempotency-Key"] = key
    conn = http.client.HTTPSConnection("172.29.142.2", 30443, context=context, timeout=5)
    try:
        conn.request("POST" if key else "GET", f"/api/{sid}/{path}", headers=headers)
        response = conn.getresponse()
        if response.status in (502, 503, 504):
            raise ConnectionError("upstream unavailable")
        require(response.status in (200, 202), f"{sid}/{path} returned {response.status}")
        result = json.loads(response.read())
        require(result["server_id"] == sid, "wrong server")
        if key:
            location = f"/api/{sid}/operations/{result['operation_id']}"
            require(response.getheader("Location") == location and result["action"] == path
                    and (response.status == 202) == (result["state"] in ("queued", "running")),
                    "wrong operation or Location")
        return result
    finally:
        conn.close()


def verify(op, key, expected):
    sid, ident = op["server_id"], op["operation_id"]
    for result in (api(sid, "operations/" + ident), api(sid, op["action"], key)):
        require(result["operation_id"] == ident and result["action"] == op["action"]
                and result["state"] == expected, "unexpected operation status or replay")
    stored = state(sid)
    records = [r for r in stored["operations"] if r["operation"]["operation_id"] == ident]
    require(len(records) == 1 and records[0]["operation"]["state"] == expected
            and stored["intent"] == ("running" if op["action"] == "start" else "stopped"),
            "operation missing from durable state")
    print(sid, ident, expected, flush=True)


def wait_until(check, timeout=120):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            if check():
                return
        except (TimeoutError, ConnectionError, http.client.RemoteDisconnected):
            pass
        time.sleep(1)
    raise RuntimeError("checkpoint timed out")


def begin(sid, action):
    key = "continuity-" + str(uuid.uuid4())
    op = None

    def submit():
        nonlocal op
        op = api(sid, action, key)
        return True

    wait_until(submit, 30)
    require(re.fullmatch(r"router-[0-9a-f-]{36}", op["operation_id"]), "wrong operation ID")
    return op, key


def wait_operation(op, key, expected):
    def check():
        current = api(op["server_id"], "operations/" + op["operation_id"])["state"]
        if current != expected:
            require(current in ("queued", "running"), "operation ended unexpectedly")
            return False
        verify(op, key, expected)
        return True
    wait_until(check)


def members():
    lease = get("-n", ROUTER, "lease", CONTROL)
    spec = lease["spec"]
    holder = spec["holderIdentity"]
    current = None
    standby = []
    for pod in get("-n", ROUTER, "pods", "-l", "app.kubernetes.io/name=" + CONTROL)["items"]:
        meta = pod["metadata"]
        if meta.get("deletionTimestamp") or pod["status"]["phase"] != "Running":
            continue
        uid = meta["uid"]
        if holder.startswith(uid + "-"):
            current = pod
        else:
            standby.append(pod)
    require(spec["leaseDurationSeconds"] == 30, "unexpected Lease")
    return (lease["metadata"]["uid"], spec["leaseTransitions"], holder, current), standby


def successor(before, after):
    if after[1] == before[1]:
        require(after[:3] == before[:3], "Lease changed without transition")
        return False
    require(after[0] == before[0] and after[1] == before[1] + 1 and after[2] != before[2]
            and after[3] and after[3] != before[3], "wrong successor")
    return True


def remove_leader(name, uid):
    require(re.fullmatch(CONTROL + r"-[a-z0-9]+-[a-z0-9]+", name), "wrong controller name")
    options = dict(apiVersion="v1", kind="DeleteOptions", preconditions=dict(uid=uid))
    k("delete", "--raw", f"/api/v1/namespaces/{ROUTER}/pods/{name}", "-f", "-",
      data=json.dumps(options))


def controller(pod, deployment):
    owner = next(ref for ref in pod["metadata"]["ownerReferences"] if ref.get("controller"))
    replica = get("-n", ROUTER, "replicaset", owner["name"])
    containers = pod["spec"]["containers"]
    require(pod["spec"]["serviceAccountName"] == CONTROL
            and pod["spec"]["nodeName"] in ("lab2", "lab4")
            and len(containers) == 1 and containers[0]["name"] == "astro-router"
            and containers[0]["command"][-2:] == ["/opt/astro-lab/astro-router", "control"]
            and owner["kind"] == "ReplicaSet" and owner["uid"] == replica["metadata"]["uid"]
            and any(ref.get("controller") and ref["kind"] == "Deployment"
                    and ref["uid"] == deployment["metadata"]["uid"]
                    for ref in replica["metadata"]["ownerReferences"])
            and not pod["spec"].get("hostNetwork"), "unexpected controller")
    return any(c["type"] == "Ready" and c["status"] == "True" for c in pod["status"]["conditions"])


def handover(witness):
    before, others = members()
    leader = before[3]
    require(leader and len(others) == 1, "need exactly one leader and standby")
    require({p["spec"]["nodeName"] for p in (leader, others[0])} == {"lab2", "lab4"},
            "wrong controller placement")
    deployment = get("-n", ROUTER, "deployment", CONTROL)
    require(deployment["spec"]["replicas"] == 2, "wrong controller deployment")
    require(controller(leader, deployment) and not controller(others[0], deployment),
            "expected one ready controller")
    standby = others[0]["metadata"]["uid"]
    name, uid = leader["metadata"]["name"], leader["metadata"]["uid"]
    print("Lease", *before[:3], "deleting controller", name, flush=True)
    remove_leader(name, uid)
    started = time.monotonic()
    samples = dict(https=0, https_errors=0, udp=0, udp_misses=0)
    first_miss = None
    elected = None

    def observed():
        nonlocal first_miss, elected
        elapsed = round(time.monotonic() - started, 1)
        try:
            info = api(witness, "status")
            if info["local"]["state"] != "ready":
                raise ConnectionError("checker unavailable")
            samples["https"] += 1
        except (ConnectionError, TimeoutError, http.client.HTTPException, ssl.SSLError):
            samples["https_errors"] += 1
            print("HTTPS unavailable at", elapsed, "s", flush=True)
        udp = udp_ready(witness)
        samples["udp" if udp else "udp_misses"] += 1
        if not udp and first_miss is None:
            first_miss = elapsed
        current, _ = members()
        pod = current[3]
        if elected:
            require(current[:3] == elected, "leadership changed again before UDP recovered")
            return udp and pod is not None
        if not successor((*before[:3], uid), (*current[:3], pod and pod["metadata"]["uid"])):
            return False
        if not controller(pod, deployment):
            return False
        elected = current[:3]
        winner = "standby" if pod["metadata"]["uid"] == standby else "replacement"
        print("Lease", *current[:3], winner, "after", round(time.monotonic() - started, 1), "s")
        # Confirm the route with a new request after the new holder is ready.
        return False

    try:
        wait_until(observed, 120)
    finally:
        print("Witness", witness, "observations", samples, "first UDP miss (s)", first_miss,
              "elapsed (s)", round(time.monotonic() - started, 1), flush=True)
    return samples["https"] > 0 and samples["https_errors"] == 0


def udp_ready(sid):
    try:
        check_udp(sid)
        return True
    except RuntimeError as exc:
        if str(exc) != f"no route for {sid}":
            raise
        return False


def patch_value(namespace, kind, name, obj, path, old, new):
    changes = [dict(op="test", path="/metadata/resourceVersion", value=obj["metadata"]["resourceVersion"]),
               dict(op="test", path=path, value=old), dict(op="replace", path=path, value=new)]
    k("-n", namespace, "patch", kind, name, "--type=json", "-p", json.dumps(changes))


def health_port(old, new):
    service = get("-n", GAMES, "service", "factory-checker")
    first = service["spec"]["ports"][0]
    require(first["name"] == "health" and first["port"] == 8443, "wrong checker Service")
    patch_value(GAMES, "service", "factory-checker", service, "/spec/ports/0/targetPort", old, new)


def pending():
    validate_lab("original")
    health_port(8443, 9443)
    try:
        op, key = begin("factory", "start")
        wait_operation(op, key, "running")
        uninterrupted = handover("second")
        wait_operation(op, key, "running")
        ready("factory", 1)
    finally:
        health_port(9443, 8443)
    wait_operation(op, key, "succeeded")
    require(uninterrupted, "HTTPS interrupted during handover")


def intent(old, new):
    name = "astro-router-state-second"
    obj = get("-n", ROUTER, "cm", name)
    current = json.loads(obj["data"]["state.json"])
    require(current["server_id"] == "second" and current["intent"] == old, "unexpected intent")
    updated = json.dumps(dict(current, intent=new))
    patch_value(ROUTER, "cm", name, obj, "/data/state.json", obj["data"]["state.json"], updated)


def maintenance():
    validate_lab("original")
    before = state("second")
    require(not any(r["operation"]["state"] in ("queued", "running") for r in before["operations"]),
            "second has an active operation")
    intent(before["intent"], "maintenance")
    try:
        time.sleep(3)
        check_udp("second", False)
        uninterrupted = handover("factory")
        require(state("second") == dict(before, intent="maintenance"), "maintenance lost")
        require(get("-n", GAMES, "statefulset", "second")["spec"]["replicas"] == 1, "unexpected scale")
        check_udp("second", False)
        print("Maintenance retained across handover")
    finally:
        intent("maintenance", before["intent"])
    wait_until(lambda: udp_ready("second"))
    ready("second", 1)
    require(uninterrupted, "HTTPS interrupted during handover")


def hold():
    evidence = authority("factory")
    require(evidence["mount"] is None and evidence["evidence"] is None, "factory already authorized")
    require(state("factory")["recovery"].get("admitted") is None, "unexpected grant")
    require(not any(t["key"] == "node.kubernetes.io/out-of-service"
                    for t in get("node", "lab3")["spec"].get("taints", [])), "taint already applied")
    check_udp("factory", False)


def storage():
    validate_lab("quarantined")
    hold()
    require(not CHECKPOINT.exists(), "checkpoint already exists")
    op, key = begin("factory", "start")
    wait_operation(op, key, "running")
    uninterrupted = handover("second")
    hold()
    wait_operation(op, key, "running")
    with CHECKPOINT.open("x") as stream:
        json.dump(dict(op=op, key=key, cluster=(ROOT / "cluster.uid").read_text(),
                       https=uninterrupted), stream)


def complete():
    validate_lab("granted")
    saved = json.loads(CHECKPOINT.read_text())
    require(saved["cluster"] == (ROOT / "cluster.uid").read_text()
            and saved["op"]["server_id"] == "factory" and saved["op"]["action"] == "start",
            "wrong recovery checkpoint")
    ready("factory", 2)
    wait_operation(saved["op"], saved["key"], "succeeded")
    require(saved["https"] is True, "HTTPS interrupted during handover")


def stop():
    validate_lab("granted")
    ready("factory", 2)
    source = state("second")["recovery"]
    op, key = begin("second", "stop")
    wait_operation(op, key, "succeeded")
    uninterrupted = handover("factory")
    wait_operation(op, key, "succeeded")
    time.sleep(4)
    stored = state("second")
    require(stored["intent"] == "stopped" and stored["recovery"] == source
            and get("-n", GAMES, "statefulset", "second")["spec"]["replicas"] == 0
            and not get("-n", GAMES, "pods", "-l", "app.kubernetes.io/name=second")["items"],
            "operator stop lost")
    claim = get("-n", GAMES, "pvc", "saved-second-0")
    require(claim["metadata"]["uid"] == source["attempt"]["volume"]["pvc_uid"]
            and claim["status"]["phase"] == "Bound", "claim lost")
    check_udp("second", False)
    ready("factory", 2)
    print("Explicit stop retained across handover; fixed world remains stopped")
    require(uninterrupted, "HTTPS interrupted during handover")


if __name__ == "__main__":
    os.umask(0o077)
    stages = dict(pending=pending, maintenance=maintenance, storage=storage, complete=complete, stop=stop)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=stages)
    stages[parser.parse_args().stage]()
