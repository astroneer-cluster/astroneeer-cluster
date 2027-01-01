"""Disposable Linux tests. No cluster, real world, or external network involved."""
import hashlib
import http.client
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import select
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid

import authority
import server


def writer(name, pod):
    return {"node_name": name, "node_uid": "node-" + name, "pod_uid": pod}


OLD = writer("a", "old")
NEW = writer("b", "new")
THIRD = writer("c", "third")
VOLUME = dict(statefulset_uid="sts", pvc_uid="pvc", pv_uid="pv",
              driver="lab.astro.invalid", handle="disk1")
ATTEMPT = dict(id=str(uuid.uuid4()), server_id="alpha", volume=VOLUME,
               previous=OLD, previous_generation=1)
REQUEST = dict(attempt=ATTEMPT, target=NEW, expected_generation=1)


def digest(name):
    return hashlib.sha256(name.encode()).hexdigest()


def initial_config(fingerprint=digest):
    return dict(authority="lab", controller_sha256=fingerprint("control"), worlds=[
        dict(server_id="alpha", volume=VOLUME, writer=OLD, sha256=fingerprint("old")),
        dict(server_id="beta", volume={k: v if k == "driver" else v + "-2"
             for k, v in VOLUME.items()}, writer=writer("a", "other"),
             sha256=fingerprint("other"))])


class StorageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "lab.sqlite3"
        authority.initialize(self.path, initial_config())
        for target in [NEW, THIRD]:
            authority.enroll(self.path, dict(server_id="alpha", writer=target,
                                             sha256=digest(target["pod_uid"])))
        self.store = authority.Store(self.path)
        self.control = digest("control")

    def grant(self, body=REQUEST):
        return self.store.recovery(self.control, "alpha", body)

    def attach(self, who, gen):
        self.store.world(digest(who), "alpha", gen, "POST")

    def test_durable_fence_and_second_world(self):
        self.assertRaises(authority.Conflict, self.grant)
        self.attach("old", 1)
        self.store.world(digest("old"), "alpha", 1, "PUT", b"save")
        self.store.world(digest("other"), "beta", 1, "POST")
        self.store.world(digest("other"), "beta", 1, "PUT", b"settings")
        before = self.store.recovery(self.control, "alpha")
        self.assertIsNone(before["evidence"])
        self.assertEqual(before["mount"], dict(volume=VOLUME, writer=OLD, generation=1))
        self.assertRaises(authority.Denied, self.attach, "new", 1)
        after = self.grant()
        self.assertIsNone(after["mount"])
        self.assertEqual(after["observed_at"], after["evidence"]["observed_at"])
        self.assertEqual(after["evidence"]["authority"], "lab")
        self.assertEqual(after["evidence"]["attempt"], ATTEMPT)
        self.store = authority.Store(self.path)
        self.assertEqual(after["evidence"]["grant"], self.grant()["evidence"]["grant"])
        self.assertRaises(authority.Denied, self.attach, "old", 2)
        self.assertRaises(authority.Conflict, self.store.world, digest("new"),
                          "alpha", 2, "PUT", b"early")
        self.attach("new", 2)
        self.assertEqual(self.store.world(digest("new"), "alpha", 2, "GET"), b"save")
        self.assertEqual(self.store.world(digest("other"), "beta", 1, "GET"), b"settings")
        self.assertRaises(authority.Denied, self.store.world, digest("new"),
                          "beta", 1, "GET")
        self.assertEqual(self.grant()["mount"], dict(volume=VOLUME, writer=NEW, generation=2))

    def test_conflicting_attempts_and_ambiguous_previous_grant(self):
        self.attach("old", 1)
        self.grant()
        alternate = dict(REQUEST, target=THIRD, expected_generation=2)
        for bad in [
            dict(REQUEST, expected_generation=2), dict(REQUEST, target=THIRD),
            dict(alternate, attempt=dict(ATTEMPT, previous_generation=2)),
            dict(alternate, attempt=dict(ATTEMPT, previous=NEW)),
            dict(alternate, attempt=dict(ATTEMPT, volume=dict(VOLUME, handle="other"))),
            dict(alternate, attempt=dict(ATTEMPT, id=str(uuid.uuid4()))),
        ]:
            self.assertRaises(authority.Conflict, self.grant, bad)
        # The first attach response could be lost. Revoke even if no attach was seen.
        self.grant(alternate)
        self.assertRaises(authority.Conflict, self.grant)
        self.assertRaises(authority.Denied, self.attach, "new", 3)
        self.attach("third", 3)
        for old in (NEW, OLD):
            attempt = dict(ATTEMPT, id=str(uuid.uuid4()), previous=THIRD, previous_generation=3)
            self.assertRaises(authority.Conflict, self.grant,
                              dict(attempt=attempt, target=old, expected_generation=3))

    def test_concurrent_grants_have_one_winner(self):
        self.attach("old", 1)
        barrier = threading.Barrier(2)

        def contend(target):
            barrier.wait(timeout=3)
            try:
                return self.grant(dict(REQUEST, target=target))["evidence"]["grant"]
            except authority.Conflict:
                return None

        with ThreadPoolExecutor(2) as pool:
            winners = [g for g in pool.map(contend, (NEW, THIRD)) if g]
        self.assertEqual(len(winners), 1)
        self.assertEqual(winners[0]["generation"], 2)
        self.assertEqual(self.store.recovery(self.control, "alpha")["evidence"]["grant"],
                         winners[0])

    def test_pending_write_drains_before_exclusion(self):
        self.attach("old", 1)
        locked = threading.Event()
        release = threading.Event()

        def pause_inside_transaction():
            locked.set()
            self.assertTrue(release.wait(timeout=3))
            return time.time()

        slow = authority.Store(self.path, clock=pause_inside_transaction)
        with ThreadPoolExecutor(2) as pool:
            final_write = pool.submit(slow.world, digest("old"), "alpha", 1, "PUT", b"last")
            self.assertTrue(locked.wait(timeout=3))
            grant = pool.submit(self.grant)
            try:
                self.assertRaises(TimeoutError, grant.result, timeout=0.05)
            finally:
                release.set()
            final_write.result()
            self.assertEqual(grant.result()["evidence"]["grant"]["generation"], 2)
        self.attach("new", 2)
        self.assertEqual(self.store.world(digest("new"), "alpha", 2, "GET"), b"last")

    def test_second_recovery_requires_new_attempt_and_pod(self):
        self.attach("old", 1)
        self.grant()
        self.attach("new", 2)
        replay = dict(ATTEMPT, previous=NEW, previous_generation=2)
        self.assertRaises(authority.Conflict, self.grant,
                          dict(attempt=replay, target=THIRD, expected_generation=2))
        attempt = dict(replay, id=str(uuid.uuid4()))
        grant = self.grant(dict(attempt=attempt, target=THIRD, expected_generation=2))
        self.assertEqual(grant["evidence"]["grant"]["generation"], 3)
        self.assertIsNone(grant["mount"])
        self.assertRaises(authority.Denied, self.attach, "new", 3)
        self.assertRaises(authority.Conflict, self.attach, "third", 2)
        self.attach("third", 3)

    def test_permanent_identity_bindings_and_malformed_inputs(self):
        self.attach("old", 1)
        for who in ("old", "new", "control"):
            self.assertRaises(authority.Conflict, authority.enroll, self.path,
                              dict(server_id="alpha", writer=writer("d", "fake"),
                                   sha256=digest(who)))
        self.assertRaises(authority.Conflict, authority.enroll, self.path,
                          dict(server_id="beta", writer=NEW, sha256=digest("alias")))
        for bad in [
            dict(REQUEST, expected_generation=True), dict(REQUEST, extra=1),
            dict(REQUEST, attempt=dict(ATTEMPT, id="garbage")),
            dict(REQUEST, target=dict(NEW, node_uid="")),
            dict(REQUEST, attempt=dict(ATTEMPT, previous_generation=1.0)),
            dict(REQUEST, attempt=dict(ATTEMPT, volume=dict(VOLUME, driver="driver.longhorn.io"))),
        ]:
            self.assertRaises(ValueError, self.grant, bad)
        self.assertRaises(authority.Conflict, self.grant,
                          dict(REQUEST, target=dict(NEW, node_name="d")))
        self.assertRaises(authority.Denied, self.store.recovery, digest("old"), "alpha")
        self.assertRaises(authority.Denied, self.attach, "control", 1)
        self.assertRaises(FileExistsError, authority.initialize, self.path, initial_config())

    def test_rollback_loss_and_no_implicit_reinitialization(self):
        self.attach("old", 1)
        self.grant()
        past = authority.Store(self.path, clock=lambda: 1)
        self.assertRaises(authority.Unavailable, past.recovery, self.control, "alpha")
        self.assertRaises(authority.Unavailable, past.world, digest("new"), "alpha", 2, "POST")
        self.path.unlink()
        self.assertRaises(authority.Unavailable, self.store.recovery, self.control, "alpha")
        self.assertRaises(authority.Unavailable, self.attach, "new", 2)
        self.assertFalse(self.path.exists())



class TransportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "lab.sqlite3"

        def openssl(*args):
            subprocess.run(["openssl", *args], cwd=self.root, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

        openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                "-addext", "keyUsage=critical,keyCertSign,cRLSign",
                "-nodes", "-days", "1", "-subj", "/CN=lab-ca", "-keyout", "ca.key",
                "-out", "ca.crt")
        for name in ("localhost", "old", "new", "control", "other", "unknown"):
            openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                    "-nodes", "-subj", "/CN=" + name, "-keyout", name + ".key",
                    "-addext", "subjectAltName=DNS:" + name, "-out", "request.csr")
            openssl("x509", "-req", "-days", "1", "-in", "request.csr", "-CA", "ca.crt",
                    "-CAkey", "ca.key", "-CAcreateserial", "-copy_extensions", "copy",
                    "-out", name + ".crt")

        def fingerprint(name):
            der = ssl.PEM_cert_to_DER_cert((self.root / (name + ".crt")).read_text())
            return hashlib.sha256(der).hexdigest()

        self.config = initial_config(fingerprint)
        self.candidate = dict(server_id="alpha", writer=NEW, sha256=fingerprint("new"))
        authority.initialize(self.path, self.config)
        authority.enroll(self.path, self.candidate)
        self.service = server.LabServer(("127.0.0.1", 0), authority.Store(self.path),
                                        self.root / "localhost.crt", self.root / "localhost.key",
                                        self.root / "ca.crt")
        self.addCleanup(self.service.server_close)
        threading.Thread(target=self.service.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(self.service.shutdown)

    def connect(self, name, port=None):
        context = ssl.create_default_context(cafile=self.root / "ca.crt")
        if name is not None:
            context.load_cert_chain(self.root / (name + ".crt"), self.root / (name + ".key"))
        client = http.client.HTTPSConnection("localhost", port or self.service.server_port,
                                              timeout=3, context=context)
        self.addCleanup(client.close)
        return client

    def exchange(self, client, method, path, status, data=None):
        if type(data) is dict:
            data = json.dumps(data).encode()
        client.request(method, path, body=data)
        response = client.getresponse()
        self.assertEqual(response.status, status)
        result = response.read()
        return json.loads(result) if response.getheader("Content-Type") == "application/json" else result

    def test_already_open_tls_session_loses_write_access(self):
        old, new, control = (self.connect(name) for name in ("old", "new", "control"))
        recovery = "/v1/recovery/alpha"
        first = "/v1/world/alpha/1"
        second = "/v1/world/alpha/2"
        self.exchange(old, "POST", first, 204)
        self.exchange(old, "PUT", first, 204, b"safe")
        original_connection = old.sock
        self.assertIsNotNone(original_connection)
        self.exchange(new, "POST", second, 403)
        response = self.exchange(control, "PUT", recovery, 200, REQUEST)
        self.assertIsNone(response["mount"])
        self.assertEqual(response["evidence"]["grant"]["generation"], 2)
        self.assertIs(old.sock, original_connection)
        self.exchange(old, "PUT", first, 403, b"old in-flight write")
        self.exchange(old, "POST", second, 403)
        self.exchange(new, "PUT", second, 409, b"no attach")
        self.exchange(new, "POST", second, 204)
        self.exchange(old, "PUT", second, 403, b"replayed after reconnect")
        self.assertEqual(self.exchange(new, "GET", second, 200), b"safe")
        self.exchange(new, "PUT", second, 204, b"new")
        self.assertEqual(self.exchange(new, "GET", second, 200), b"new")
        response = self.exchange(control, "GET", recovery, 200)
        self.assertEqual(response["mount"], dict(writer=NEW, generation=2, volume=VOLUME))
        self.path.unlink()
        self.exchange(control, "GET", recovery, 503)
        self.exchange(new, "PUT", second, 503, b"lost store")

    def test_process_crash_between_grant_and_attachment(self):
        cmd = [sys.executable, "-B", str(Path(server.__file__).resolve())]
        database = self.root / "restart.sqlite3"
        for action, config in (("init", self.config), ("enroll", self.candidate)):
            (self.root / "input.json").write_text(json.dumps(config))
            subprocess.run([*cmd, action, database, "input.json"], cwd=self.root, check=True)

        def start():
            process = subprocess.Popen(
                [*cmd, "serve", database, "--port", "0", "--cert", "localhost.crt",
                 "--key", "localhost.key", "--ca", "ca.crt"],
                cwd=self.root, stdout=subprocess.PIPE, text=True)
            self.addCleanup(process.stdout.close)
            self.addCleanup(process.wait, timeout=3)
            self.addCleanup(process.kill)
            self.assertTrue(select.select([process.stdout], [], [], 3)[0])
            return process, int(process.stdout.readline().split(":")[-1])

        process, port = start()
        old = self.connect("old", port)
        self.exchange(old, "POST", "/v1/world/alpha/1", 204)
        self.exchange(old, "PUT", "/v1/world/alpha/1", 204, b"committed")
        path = "/v1/recovery/alpha"
        prior = self.exchange(self.connect("control", port), "PUT", path, 200, REQUEST)
        process.kill()
        process.wait(timeout=3)
        _, port = start()
        result = self.exchange(self.connect("control", port), "GET", path, 200)
        self.assertEqual(result["evidence"]["grant"], prior["evidence"]["grant"])
        self.assertIsNone(result["mount"])
        self.exchange(self.connect("old", port), "PUT", "/v1/world/alpha/1", 403, b"revoked")
        new = self.connect("new", port)
        self.exchange(new, "POST", "/v1/world/alpha/2", 204)
        self.assertEqual(self.exchange(new, "GET", "/v1/world/alpha/2", 200), b"committed")

    def test_invalid_identity_role_and_requests(self):
        path = "/v1/recovery/alpha"
        self.assertRaises((OSError, http.client.HTTPException), self.exchange,
                          self.connect(None), "GET", path, 200)
        self.exchange(self.connect("unknown"), "GET", path, 403)
        self.exchange(self.connect("new"), "PUT", path, 403, REQUEST)
        control = self.connect("control")
        self.exchange(control, "POST", "/v1/world/alpha/1", 403)
        self.exchange(control, "PUT", path, 400, b"null")
        self.exchange(control, "PUT", path, 400, b'{"attempt":1,"attempt":2}')
        self.exchange(control, "PUT", path, 400, dict(REQUEST, expected_generation=True))
        self.exchange(control, "PUT", path, 409, REQUEST)
        self.assertIsNone(self.exchange(control, "GET", path, 200)["evidence"])


if __name__ == "__main__":
    unittest.main()
