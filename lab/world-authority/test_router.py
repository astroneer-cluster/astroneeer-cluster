"""Run via test-router.sh in a disposable network and mount namespace."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import threading
import time
from contextlib import ExitStack
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parent
NS = "astro-servers"
ROUTER = "astro-router"
DRIVER = "lab.astro.invalid"
CLASS = "astro-worlds-lab"
SAVED = "saved-factory-0"
PV = "factory-volume"
VOLUME = dict(statefulset_uid="set-1", pvc_uid="claim-1", pv_uid="pv-1",
              driver=DRIVER, handle="world-1")
OLD = dict(node_name="first", node_uid="node-1", pod_uid="pod-1")
NEW = dict(node_name="second", node_uid="node-2", pod_uid="pod-2")
POLICY = dict(authority="storage-a", max_age_seconds=15)
RELAY_UID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
GAME_PORT = 8777
POD_IP = "10.42.0.23"


def run(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout


def certificates():
    # Keep role trust separate, even for this disposable loopback exercise.
    names = ("kubernetes.default.svc", "factory-checker.astro-servers.svc",
             "astro-router-control.astro-router.svc")
    for role in ("server", "client", "controller", "relay", "old", "new"):
        ca = role + "-ca"
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-subj", "/CN=" + ca,
            "-keyout", ca + ".key", "-out", ca + ".crt")
        extension = "extendedKeyUsage=clientAuth"
        if role == "server":
            extension = "extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1," + ",".join("DNS:" + n for n in names)
        Path("ext").write_text(extension)
        run("openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj",
            "/CN=" + role, "-keyout", role + ".key", "-out", role + ".csr")
        run("openssl", "x509", "-req", "-in", role + ".csr", "-CA", ca + ".crt", "-CAkey",
            ca + ".key", "-CAcreateserial", "-days", "1", "-out", role + ".crt", "-extfile", "ext")
    Path("clients.crt").write_bytes(b"".join(Path(role + "-ca.crt").read_bytes()
                                             for role in ("controller", "old", "new")))


def fingerprint(name):
    return hashlib.sha256(run("openssl", "x509", "-in", name + ".crt", "-outform", "DER")).hexdigest()


def request(port, path, role="client", method="GET", body=None):
    tls = ssl.create_default_context(cafile="server-ca.crt")
    tls.load_cert_chain(role + ".crt", role + ".key")
    conn = http.client.HTTPSConnection("127.0.0.1", port, timeout=3, context=tls)
    try:
        conn.request(method, path, body, {"Content-Type": "application/octet-stream"})
        result = conn.getresponse()
        return result.status, result.read()
    finally:
        conn.close()


def until(description, ready, timeout=25):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if ready():
            return
        time.sleep(.3)
    raise AssertionError("Timed out waiting for " + description)


def resource(kind, name, uid, ns=None, **values):
    meta = dict(name=name, uid=uid, resourceVersion="1")
    if ns:
        meta["namespace"] = ns
    api = {"StatefulSet": "apps/v1", "Lease": "coordination.k8s.io/v1"}.get(kind, "v1")
    return dict(kind=kind, apiVersion=api, metadata=meta, **values)


def game(writer, running):
    port = dict(name="game", protocol="UDP", containerPort=GAME_PORT)
    container = dict(name="game", ports=[port], volumeMounts=[dict(name="saved", mountPath="/saved")])
    spec = dict(nodeName=writer["node_name"], containers=[container],
                volumes=[dict(name="saved", persistentVolumeClaim=dict(claimName=SAVED))])
    status = dict(phase="Pending", podIP=POD_IP)
    if running:
        started = datetime.now(timezone.utc).isoformat()
        status.update(phase="Running", containerStatuses=[
            dict(name="game", state=dict(running=dict(startedAt=started)))])
    pod = resource("Pod", "factory-0", writer["pod_uid"], NS, spec=spec, status=status)
    pod["metadata"]["ownerReferences"] = [dict(kind="StatefulSet", name="factory",
                                                  uid=VOLUME["statefulset_uid"], controller=True)]
    return pod


def resources():
    claim = dict(storageClassName=CLASS, accessModes=["ReadWriteOnce"])
    pod = game(OLD, True)
    template = dict(spec=dict(containers=pod["spec"]["containers"]))
    sts = resource("StatefulSet", "factory", VOLUME["statefulset_uid"], NS, spec=dict(
        replicas=1, template=template, volumeClaimTemplates=[dict(metadata=dict(name="saved"), spec=claim)],
        persistentVolumeClaimRetentionPolicy=dict(whenDeleted="Retain", whenScaled="Retain")))
    pvc = resource("PersistentVolumeClaim", SAVED, VOLUME["pvc_uid"], NS,
                   spec=dict(**claim, volumeName=PV), status=dict(phase="Bound"))
    pv = resource("PersistentVolume", PV, VOLUME["pv_uid"], spec=dict(
        **claim, persistentVolumeReclaimPolicy="Retain", csi=dict(driver=DRIVER, volumeHandle=VOLUME["handle"]),
        claimRef=dict(name=SAVED, namespace=NS, uid=VOLUME["pvc_uid"])), status=dict(phase="Bound"))
    relay = resource("Pod", "relay", RELAY_UID, ROUTER, spec=dict(serviceAccountName="astro-router-relay"),
                     status=dict(phase="Running", podIP="127.0.0.1"))
    relay["metadata"]["labels"] = {"app.kubernetes.io/name": "astro-router-relay"}
    cm = resource("ConfigMap", "astro-router-state-factory", "state-1", ROUTER,
                  data={"state.json": json.dumps(dict(server_id="factory", intent="automatic", operations=[]))})
    objects = [pod, sts, pvc, pv, relay, cm, resource("Lease", "astro-router-control", "lease-1", ROUTER, spec={})]
    for writer in (OLD, NEW):
        objects.append(resource("Node", writer["node_name"], writer["node_uid"], status=dict(
            conditions=[dict(type="Ready", status="True")])))
    return {obj["metadata"]["name"]: obj for obj in objects}

def serve(stack, port, handler):
    server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", port), handler))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    if port == 8443:
        tls.verify_mode = ssl.CERT_REQUIRED
        tls.load_verify_locations("client-ca.crt")
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)


def kube(objects):
    lock = threading.Lock()
    objects["pvReads"] = 0

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, code, value):
            data = json.dumps(value).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.headers.get("Authorization") != "Bearer test-token":
                return self.reply(403, {})
            key = self.path.split("/")[-1]
            with lock:
                obj = objects.get(key)
                if key == PV:
                    objects["pvReads"] += 1
            self.reply(200 if obj else 404, obj)

        def do_PUT(self):
            if self.headers.get("Authorization") != "Bearer test-token":
                return self.reply(403, {})
            key = self.path.split("/")[-1]
            assert key in ("astro-router-control", "astro-router-state-factory")
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            with lock:
                version = objects[key]["metadata"]["resourceVersion"]
                if body["metadata"]["resourceVersion"] != version:
                    return self.reply(409, {})
                body["metadata"]["resourceVersion"] = str(int(version) + 1)
                objects[key] = body
            self.reply(200, body)

    return Handler


class Checker(BaseHTTPRequestHandler):
    ready = False

    def log_message(self, *args):
        pass

    def do_GET(self):
        stamp = datetime.now(timezone.utc).isoformat()
        local = dict(state="ready" if self.ready else "starting", udp_bound=True, rcon_responded=True,
                     probe_started_at=stamp, checked_at=stamp, sample_age_ms=0)
        body = json.dumps(dict(server_id="factory", pod_uid=NEW["pod_uid"],
                               world=dict(name="test"), local=local)).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def process(stack, args, env=None):
    proc = subprocess.Popen(args, env=env)
    stack.callback(proc.wait, timeout=5)
    stack.callback(proc.terminate)
    return proc


def provider(stack):
    config = dict(authority=POLICY["authority"], controller_sha256=fingerprint("controller"),
                  worlds=[dict(server_id="factory", volume=VOLUME, writer=OLD, sha256=fingerprint("old"))])
    Path("config.json").write_text(json.dumps(config))
    Path("writer.json").write_text(json.dumps(dict(server_id="factory", writer=NEW, sha256=fingerprint("new"))))
    cmd = [sys.executable, str(ROOT / "server.py")]
    run(*cmd, "init", "world.db", "config.json")
    run(*cmd, "enroll", "world.db", "writer.json")
    service = process(stack, cmd + ["serve", "world.db", "--bind", "127.0.0.1", "--port", "9443",
                                  "--cert", "server.crt", "--key", "server.key", "--ca", "clients.crt"])
    until("storage listener", lambda: listening(9443))
    return service


def listening(port):
    try:
        with socket.create_connection(("127.0.0.1", port), 1):
            return True
    except ConnectionRefusedError:
        return False


def router(stack):
    registry = dict(servers=[dict(server_id="factory", policy="always_on", endpoint="192.0.2.1:8777",
                                  listener_port=18777, recovery=POLICY)])
    Path("registry").write_text(json.dumps(registry))
    sa = Path("/var/run/secrets/kubernetes.io/serviceaccount")
    (sa / "ca.crt").write_bytes(Path("server-ca.crt").read_bytes())
    (sa / "token").write_text("test-token")
    common = dict(ROUTER_REGISTRY_FILE="registry", ROUTER_RECOVERY_ENABLED="true",
                  ROUTER_RECOVERY_AUTHORITY=POLICY["authority"])
    control = dict(common, ROUTER_CONTROL_LISTEN="127.0.0.1:18443", ROUTER_LIFECYCLE_ENABLED="true",
                   ROUTER_LEADER_ELECTION="true", ROUTER_POD_UID="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
                   ROUTER_RECOVERY_URL="https://127.0.0.1:9443", ROUTER_RELAY_CONTROL_LISTEN="127.0.0.1:8445")
    relay = dict(common, ROUTER_POD_NAME="relay", ROUTER_POD_UID=RELAY_UID)
    for values, keys in [(control, dict(CONTROL_TLS_CERT="server.crt", CONTROL_TLS_KEY="server.key",
        CONTROL_CLIENT_CA="client-ca.crt", RELAY_CLIENT_CA="relay-ca.crt", CHECKER_SERVER_CA="server-ca.crt",
        CHECKER_CLIENT_CERT="client.crt", CHECKER_CLIENT_KEY="client.key", RECOVERY_SERVER_CA="server-ca.crt",
        RECOVERY_CLIENT_CERT="controller.crt", RECOVERY_CLIENT_KEY="controller.key")),
        (relay, dict(RELAY_SERVER_CA="server-ca.crt", RELAY_CLIENT_CERT="relay.crt", RELAY_CLIENT_KEY="relay.key"))]:
        values.update({"ROUTER_" + key + "_FILE": path for key, path in keys.items()})
    controller = process(stack, [sys.argv[1], "control"], control)
    until("controller", lambda: listening(18443) or controller.poll() is not None)
    assert controller.poll() is None, "Controller exited during startup"
    process(stack, [sys.argv[1], "relay"], relay)

def exercise():
    objects = resources()
    world = "/v1/world/factory/"
    evidence = "/v1/recovery/factory"
    saved = b"world state before the crash"
    with ExitStack() as stack:
        serve(stack, 443, kube(objects))
        serve(stack, 8443, Checker)
        authority = provider(stack)
        assert request(9443, world + "1", "old", "POST", b"")[0] == 204
        assert request(9443, world + "1", "old", "PUT", saved)[0] == 204
        router(stack)

        def history():
            state = json.loads(objects["astro-router-state-factory"]["data"]["state.json"])
            return state.get("recovery")

        until("writer checkpoint", lambda: history() and history()["attempt"]["previous"] == OLD)
        print("Verified durable pre-loss writer record")
        objects[PV]["spec"]["csi"]["volumeHandle"] = "wrong-world"
        objects["factory-0"] = game(NEW, False)
        initial = objects["pvReads"]
        until("repeated reads of mismatched volume", lambda: objects["pvReads"] >= initial + 2)
        assert json.loads(request(9443, evidence, "controller")[1])["evidence"] is None
        objects[PV]["spec"]["csi"]["volumeHandle"] = VOLUME["handle"]
        until("replacement checkpoint", lambda: history().get("admitted", {}).get("target") == NEW)
        assert request(9443, world + "1", "old", "PUT", b"stale")[0] in (403, 409)
        assert request(9443, world + "2", "old", "POST", b"")[0] in (403, 409)
        assert request(9443, world + "2", "new", "POST", b"")[0] == 204
        assert request(9443, world + "2", "new") == (200, saved)
        assert request(9443, world + "2", "new", "PUT", b"new save")[0] == 204
        print("Verified rejection of mismatched volume and previous writer, same world on new writer")

        backend = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        backend.bind((POD_IP, GAME_PORT))
        client = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        client.settimeout(.5)
        backend.settimeout(.5)

        def exchange():
            client.sendto(b"probe", ("127.0.0.1", 18777))
            try:
                data, sender = backend.recvfrom(128)
                assert data == b"probe"
                backend.sendto(b"reply", sender)
                return client.recvfrom(128) == (b"reply", ("127.0.0.1", 18777))
            except TimeoutError:
                return False

        objects["factory-0"] = game(NEW, True)
        until("launcher UDP before readiness", exchange)
        Checker.ready = True

        def ready():
            code, body = request(18443, "/servers/factory")
            return code == 200 and json.loads(body)["observed_state"] == "ready"

        until("fresh checker readiness", ready)
        print("Verified bidirectional UDP and fresh checker readiness")
        authority.terminate()
        authority.wait(timeout=5)
        time.sleep(3)
        assert request(18443, "/servers/factory")[0] == 503
        assert not exchange()
        print("Verified protected status and relay withdrawal on authority loss")


if __name__ == "__main__":
    os.umask(0o077)
    certificates()
    exercise()
