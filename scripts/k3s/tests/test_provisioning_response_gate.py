import hashlib
import http.client
import importlib.util
import io
import json
import sys
from contextlib import contextmanager, redirect_stderr
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "provisioning-response-gate.py"
SCRIPTS = SCRIPT.parent
SERVER = "provisioning-good"
API_ID = "api-d2b63c17-e567-437d-8561-fd75aac44e8d"
ROUTER_ID = "router-593c12a4-2467-4321-b41a-2f99a69863c9"
KEY = f"provision-start:{API_ID}"
REVISION = "sha256:" + "a" * 64


def load_recovery():
    spec = importlib.util.spec_from_file_location("verify_recovery", SCRIPTS / "verify-provisioning-recovery.py")
    recovery = importlib.util.module_from_spec(spec)
    sys.path.insert(0, str(SCRIPTS))
    try:
        spec.loader.exec_module(recovery)
    finally:
        sys.path.pop(0)
    return recovery


@contextmanager
def listening(server):
    with server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join(timeout=5)


class RouterFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append((self.path, self.headers["Idempotency-Key"], request))
        reply = json.dumps({
            "server_id": self.path.split("/")[2],
            "action": "start",
            "state": "queued",
            "route_revision": request["route_revision"],
            "registration_uid": "fixture-uid",
            "operation_id": ROUTER_ID,
        }).encode()
        self.send_response(202)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(reply)


class ResponseGate(unittest.TestCase):
    def test_recovery_evidence_matches_the_durable_router_operation(self):
        recovery = load_recovery()
        key_digest = hashlib.sha256(KEY.encode()).digest()
        identity = {
            "registration_uid": "fixture-uid",
            "route_revision": REVISION,
            "api_operation_id": API_ID,
            "resources": {f"StatefulSet/{SERVER}": "workload-uid"},
        }
        slot = {
            "binding": {
                "registration_uid": "fixture-uid",
                "route_revision": REVISION,
                "api_operation_id": API_ID,
                "statefulset_uid": "workload-uid",
            },
            "lifecycle": {
                "server_id": SERVER,
                "operations": [{
                    "initial": True,
                    "operation": {"server_id": SERVER, "operation_id": ROUTER_ID, "action": "start"},
                    "requests": [{"actor": "astro-provisioner", "key_digest": list(key_digest)}],
                }],
            },
        }
        event = {
            "server_id": SERVER, "decision": "dropped", "status": 202,
            "key_sha256": key_digest.hex(), "registration_uid": "fixture-uid",
            "operation_id": ROUTER_ID, "route_revision": REVISION,
        }
        self.assertTrue(hasattr(recovery, "check_start_evidence"), "the recovery evidence check is missing")
        recovery.check_start_evidence(SERVER, identity, slot, event)
        with self.assertRaises(RuntimeError):
            recovery.check_start_evidence(SERVER, identity, slot, {**event, "operation_id": "other"})
        slot["lifecycle"]["operations"].append(slot["lifecycle"]["operations"][0].copy())
        with self.assertRaises(RuntimeError):
            recovery.check_start_evidence(SERVER, identity, slot, event)

    def test_recovery_checks_the_gate_pod_identity_after_closing_all_stage_holds(self):
        recovery = load_recovery()
        slots = {"slot-03", "slot-04"}
        recovery.verify.inventory = lambda _command: {slot: {"ingress": "playit"} for slot in slots}
        identity = {"api_operation_id": API_ID, "router_operation_id": ROUTER_ID}
        fired = []

        @contextmanager
        def hold(_command, _server, stage):
            try:
                yield
            finally:
                fired.append(stage)

        class FixtureComplete(Exception):
            pass

        class Client:
            operator = None

            def request(self, *args, **kwargs):
                current = recovery.STAGES[min(len(fired), len(recovery.STAGES) - 1)]
                return {"server_id": SERVER, "operation_id": API_ID, "stage": current}, f"/api/{SERVER}/operations/{API_ID}"

        original = {"uid": "gate-uid", "labels": {"app.kubernetes.io/name": "provisioning-response-gate"}}
        for uid in ("gate-uid", "recreated-uid"):
            with self.subTest(uid=uid):
                fired.clear()
                with patch.multiple(recovery, registration=lambda *args: None, hold_stage=hold,
                                    replace_api=lambda *args: ["replaced"], durable_identity=lambda *args: identity,
                                    await_result=lambda client, *_: client.request()[0],
                                    router_slot_state=lambda *args: {},
                                    gate_events=lambda *args: [],
                                    verify_lost_start=lambda *args: {"dropped": {"operation_id": ROUTER_ID}}), \
                     patch.object(recovery.verify, "resource", side_effect=[
                         {"metadata": original}, {"metadata": {**original, "uid": uid}},
                     ]), patch.object(recovery.verify, "proof", side_effect=FixtureComplete):
                    outcome = self.assertRaises(FixtureComplete) if uid == "gate-uid" else self.assertRaisesRegex(
                        RuntimeError, "The response gate Pod changed"
                    )
                    with outcome, redirect_stderr(io.StringIO()):
                        recovery.run(Client(), [], (SERVER, "provisioning-other"), slots,
                                     "unused", 5, "playit", "provisioning-response-gate")
                self.assertEqual(fired, list(recovery.STAGES))

    def test_hides_an_accepted_start_until_release_and_passes_unrelated_requests(self):
        self.assertTrue(SCRIPT.exists(), "the provisioning response gate is missing")
        spec = importlib.util.spec_from_file_location("provisioning_response_gate", SCRIPT)
        gate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gate)
        router = ThreadingHTTPServer(("127.0.0.1", 0), RouterFixture)
        router.requests = []
        with TemporaryDirectory() as temporary, listening(router) as router_port:
            state = Path(temporary)
            proxy = gate.make_server(("127.0.0.1", 0), SERVER, state,
                                     lambda: http.client.HTTPConnection("127.0.0.1", router_port, timeout=2))
            with listening(proxy) as proxy_port:
                def request(method, path, body=None):
                    client = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=2)
                    try:
                        client.request(method, path, body, {
                            "Content-Type": "application/json",
                            "X-Astro-Actor": "astro-provisioner",
                            "X-Astro-Permission": "operate",
                            "X-Astro-Server-Id": SERVER,
                            "Idempotency-Key": KEY,
                        })
                        response = client.getresponse()
                        return response.status, response.read()
                    finally:
                        client.close()

                body = json.dumps({"route_revision": REVISION})
                self.assertEqual(request("GET", f"/servers/{SERVER}"), (204, b""))
                self.assertEqual(request("POST", "/servers/provisioning-second/start", body)[0], 202)
                path = f"/servers/{SERVER}/start"
                with self.assertRaises(http.client.RemoteDisconnected):
                    request("POST", path, body)
                self.assertEqual(router.requests[-1], (path, KEY, {"route_revision": REVISION}))
                (state / "release").touch()
                status, reply = request("POST", path, body)
                self.assertEqual(status, 202)
                self.assertEqual(json.loads(reply)["operation_id"], ROUTER_ID)
                events_raw = (state / "events.jsonl").read_text()
                self.assertNotIn(KEY, events_raw)
                events = [json.loads(line) for line in events_raw.splitlines()]
                self.assertEqual([event["decision"] for event in events], ["dropped", "forwarded"])
                for event in events:
                    self.assertEqual(event["operation_id"], ROUTER_ID)
                    self.assertEqual(event["key_sha256"], hashlib.sha256(KEY.encode()).hexdigest())
                    self.assertEqual(event["route_revision"], REVISION)
