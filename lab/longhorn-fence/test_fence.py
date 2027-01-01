"""Host-side interlock tests. Use only local, disposable state and synthetic objects."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
import uuid
from unittest.mock import Mock, patch

import cluster
import fence
import machine
import provider
import server


class MachineTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("qemu-system-x86_64"), "QEMU not installed")
    def test_real_monitor_peer_and_shutdown(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            disks = [root / "test.img", root / "storage.img"]
            ident = str(uuid.uuid4())
            config = dict(qmp=str(root / "monitor"), disks=list(map(str, disks)),
                          pidfile=str(root / "vm.pid"))
            command = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=tcg",
                       "-uuid", ident, "-m", "64", "-display", "none", "-nic", "none",
                       "-pidfile", config["pidfile"], "-qmp", "unix:"+config["qmp"]+",server=on,wait=off"]
            for disk in disks:
                disk.write_bytes(bytes(1024 * 1024))
                command += ["-drive", f"file={disk},format=raw,if=virtio"]
            with subprocess.Popen(command) as process:
                try:
                    deadline = time.monotonic()+4
                    while not Path(config["qmp"]).exists() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    state = machine.observe(config, ident)
                    self.assertEqual(state["pid"], process.pid)
                    self.assertRaises(fence.Hold, machine.observe, config, str(uuid.uuid4()))
                    self.assertRaises(fence.Hold, machine.isolate, state, root)
                finally:
                    process.kill()
            machine.isolate(state, root)
            machine.check(state, root)

    def test_live_process_and_unknown_identity_cannot_be_quarantined(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            disks = [root / "node.img", root / "storage.img"]
            for disk in disks:
                disk.write_bytes(b"test")
            state = dict(pid=os.getpid(), boot=machine.boot_id(),
                         start=machine.start(os.getpid()), disks=[machine.pin(d) for d in disks])
            self.assertRaises(fence.Hold, machine.isolate, state, root)
            self.assertRaises(fence.Hold, machine.isolate, dict(state, boot="unknown"), root)
            self.assertTrue(all(d.is_file() for d in disks))

    def test_exclusion_survives_restart_and_fresh_disk_return(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            disks = [root / "node.img", root / "storage.img"]
            for disk in disks:
                disk.write_bytes(b"test")
            state = dict(pid=99999999, boot=machine.boot_id(), start=333,
                         disks=[machine.pin(d) for d in disks])
            machine.isolate(state, root)
            self.assertTrue(all(not d.exists() for d in disks))
            machine.check(state, root)
            for disk in disks:
                disk.write_bytes(b"clean disk")
            machine.check(state, root)
            os.chmod(root / "fenced-1", 0o600)
            self.assertRaises(fence.Hold, machine.check, state, root)

    def test_partial_image_move_never_releases_a_grant(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            disks = [root / "node.img", root / "storage.img"]
            for disk in disks:
                disk.write_bytes(b"test")
            state = dict(pid=99999999, boot=machine.boot_id(), start=333,
                         disks=[machine.pin(d) for d in disks])
            disks[0].rename(root / "fenced-0")
            self.assertRaises(fence.Hold, machine.check, state, root)
            with patch.object(machine, "sync", wraps=machine.sync) as sync:
                machine.isolate(state, root)
                self.assertEqual(sync.call_count, 4)
            machine.check(state, root)


def obj(name, **kwargs):
    return dict(metadata=dict(name=name, uid=name+"-uid"), **kwargs)


def world(name, node):
    claim = "saved-" + name + "-0"
    pv = "pvc-" + name
    driver = "driver.longhorn.io"
    ref = dict(namespace="astro-servers", name=claim, uid=claim+"-uid")
    storage = dict(storageClassName="astro-worlds", accessModes=["ReadWriteOnce"])
    game = dict(name="game", volumeMounts=[dict(name="saved", mountPath=fence.SAVED)])
    sts = obj(name, spec=dict(replicas=1, persistentVolumeClaimRetentionPolicy=dict(
        whenDeleted="Retain", whenScaled="Retain"), volumeClaimTemplates=[dict(
            metadata=dict(name="saved"), spec=storage)]))
    pod = obj(name+"-0", spec=dict(nodeName=node, containers=[game],
              volumes=[dict(name="saved", persistentVolumeClaim=dict(claimName=claim))]),
              status=dict(phase="Running", containerStatuses=[
                  dict(name="game", state=dict(running=dict(startedAt="2027-01-01T00:00:00Z")))]))
    pod["metadata"]["ownerReferences"] = [dict(apiVersion="apps/v1", kind="StatefulSet",
        name=name, uid=sts["metadata"]["uid"], controller=True)]
    return dict(sts=sts, pod=pod, pvc=obj(claim, spec=dict(**storage, volumeName=pv),
        status=dict(phase="Bound")), pv=obj(pv, spec=dict(**storage, persistentVolumeReclaimPolicy="Retain",
        claimRef=ref, csi=dict(driver=driver, volumeHandle=pv)), status=dict(phase="Bound")),
        longhorn=obj(pv, spec=dict(nodeID=node), status=dict(state="attached", currentNodeID=node)),
        attachments=[obj("va", spec=dict(nodeName=node, source=dict(persistentVolumeName=pv),
                                           attacher=driver), status=dict(attached=True))],
        node=obj(node, status=dict(conditions=[dict(type="Ready", status="True")])))


class ContractTest(unittest.TestCase):
    def setUp(self):
        self.sid = "factory"
        self.live = world("factory", "old")
        self.old = fence.enrollment(self.sid, self.live)
        self.new = world("factory", "new")
        self.new["pod"]["metadata"]["uid"] = "fresh-pod"
        self.target = dict(node_name="new", node_uid="new-uid", pod_uid="fresh-pod")
        self.body = dict(attempt=dict(id=str(uuid.uuid4()), server_id=self.sid,
            previous_generation=1, previous=self.old["writer"], volume=self.old["volume"]),
            expected_generation=1, target=self.target)

    def detach(self):
        self.new["attachments"] = []
        self.new["longhorn"].update(spec=dict(nodeID=""), status=dict(state="detached", currentNodeID=""))
        self.new["pod"]["status"] = dict(phase="Pending")

    def propose(self, body=None):
        return fence.propose(self.sid, self.old, self.new, self.body if body is None else body,
                             "new", "new-uid", 100)

    def test_only_detached_same_volume_and_exact_target(self):
        self.assertRaises(fence.Hold, self.propose)
        self.detach()
        grant = self.propose()
        self.assertEqual(grant, dict(generation=2, target=self.target, effective_at=100))
        for bad in [dict(self.body, expected_generation=True), dict(self.body, expected_generation=2),
                    dict(self.body, target=dict(self.target, node_uid="wrong")),
                    dict(self.body, target=dict(self.target, pod_uid="different")),
                    dict(self.body, attempt=dict(self.body["attempt"], id="invalid"))]:
            self.assertRaises(fence.Hold, self.propose, bad)
        self.new["pv"]["metadata"]["uid"] = "replaced"
        self.assertRaises(fence.Hold, self.propose)

    def test_exclusive_mount_and_claim_binding(self):
        self.assertTrue(fence.mounted(self.live, "old"))
        self.live["attachments"].append(self.new["attachments"][0])
        self.assertRaises(fence.Hold, fence.enrollment, self.sid, self.live)
        self.new["pv"]["spec"]["claimRef"]["uid"] = "another"
        self.assertRaises(fence.Hold, fence.enrollment, self.sid, self.new)
        self.detach()
        self.new["longhorn"]["status"]["currentNodeID"] = "old"
        self.assertRaises(fence.Hold, self.propose)


def snapshot(*worlds):
    return dict(sts=[w["sts"] for w in worlds], pvs=[w["pv"] for w in worlds],
                claims=[w["pvc"] for w in worlds], pods=[w["pod"] for w in worlds],
                nodes=[w["node"] for w in worlds], longhorn=[w["longhorn"] for w in worlds],
                attachments=[a for w in worlds for a in w["attachments"]])


class ProviderTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        disks = [self.root / "system", self.root / "storage"]
        for disk in disks:
            disk.write_bytes(b"original")
        self.old = world("factory", "old")
        self.fixed = world("second", "unchanged")
        self.new = world("factory", "new")
        self.new["pod"]["metadata"]["uid"] = "fresh"
        self.api = Mock()
        self.api.read.return_value = snapshot(self.old, self.fixed)
        worlds = {name: dict(fence.enrollment(name, live), longhorn_uid=live["longhorn"]["metadata"]["uid"])
                  for name, live in (("factory", self.old), ("second", self.fixed))}
        vm = dict(pid=99999999, boot=machine.boot_id(), start=333, disks=[machine.pin(d) for d in disks])
        config = dict(server_id="factory", fixed_server_id="second", target_node="new", authority="lab")
        provider.persist(self.root, dict(worlds=worlds, config=config, phase="original", vm=vm,
                                         standby_uid="new-uid", timestamp=int(time.time())))
        self.authority = provider.Authority(self.root, self.api)
        self.body = dict(attempt=dict(id=str(uuid.uuid4()), server_id="factory", previous_generation=1,
                         previous=worlds["factory"]["writer"], volume=worlds["factory"]["volume"]),
                         expected_generation=1, target=dict(node_name="new", node_uid="new-uid", pod_uid="fresh"))
        self.va = dict(operation="CREATE", resource=dict(group="storage.k8s.io", version="v1",
                       resource="volumeattachments"), object=self.new["attachments"][0],
                       userInfo=dict(username="system:serviceaccount:kube-system:attachdetach-controller"))
        self.pod = dict(operation="CREATE", resource=dict(group="", version="v1", resource="pods"),
                        namespace="astro-servers", name="factory-0", object=self.new["pod"],
                        userInfo=dict(username="system:serviceaccount:kube-system:statefulset-controller"))

    def prepare(self):
        provider.quarantine(self.root)
        self.new["pod"]["status"] = dict(phase="Pending")
        self.new["attachments"] = []
        self.new["longhorn"].update(spec=dict(nodeID=""), status=dict(state="detached", currentNodeID=""))
        self.api.read.return_value = snapshot(self.new, self.fixed)

    def test_admission_and_recovery_order(self):
        for request in (self.pod, self.va):
            self.assertRaises(fence.Hold, self.authority.admit, request)
        self.assertRaises(fence.Hold, self.authority.recovery, "factory", self.body)
        self.prepare()
        self.assertIsNone(self.authority.recovery("factory")["mount"])
        self.assertRaises(fence.Hold, self.authority.admit, self.va)
        self.new["pod"]["spec"].pop("nodeName")
        self.authority.admit(self.pod)
        self.assertRaises(fence.Hold, self.authority.admit, dict(self.pod, userInfo=dict(username="operator")))
        binding = dict(self.pod, subResource="binding", userInfo=dict(username="system:kube-scheduler"),
                       object=dict(metadata=dict(uid="fresh"),
                       target=dict(kind="Node", name="new")))
        self.authority.admit(binding)
        binding["object"]["target"]["name"] = "old"
        self.assertRaises(fence.Hold, self.authority.admit, binding)
        self.new["pod"]["spec"]["nodeName"] = "new"
        granted = self.authority.recovery("factory", self.body)
        self.assertIsNone(granted["mount"])
        restarted = provider.Authority(self.root, self.api)
        self.assertEqual(restarted.recovery("factory", self.body)["evidence"]["grant"],
                         granted["evidence"]["grant"])
        self.assertRaises(fence.Hold, restarted.recovery, "factory",
                          dict(self.body, expected_generation=True))
        self.assertRaises(fence.Hold, restarted.recovery, "second", self.body)
        restarted.admit(self.va)
        self.assertRaises(fence.Hold, restarted.admit, dict(self.va, userInfo=dict(username="operator")))
        self.assertRaises(fence.Hold, restarted.admit, self.pod)
        self.assertRaises(fence.Hold, restarted.admit, dict(self.va, object=self.old["attachments"][0]))
        self.assertRaises(fence.Hold, restarted.admit, dict(self.va, object=self.fixed["attachments"][0]))
        active = world("factory", "new")
        active["pod"]["metadata"]["uid"] = "fresh"
        self.api.read.return_value = snapshot(active, self.fixed)
        self.assertEqual(restarted.recovery("factory")["mount"]["generation"], 2)
        self.assertEqual(restarted.recovery("second")["mount"]["generation"], 1)
        self.assertRaises(fence.Hold, restarted.admit, self.va)
        active["pod"]["metadata"]["uid"] = "recreated"
        self.assertRaises(fence.Hold, restarted.recovery, "factory")

    def test_quarantine_missing_or_tampered(self):
        self.prepare()
        self.authority.recovery("factory", self.body)
        (self.root / "fenced-0").unlink()
        self.assertRaises(FileNotFoundError, self.authority.admit, self.va)
        self.assertRaises(FileNotFoundError, self.authority.recovery, "factory")
        self.assertEqual(self.authority.recovery("second")["mount"]["generation"], 1)

    def test_webhook_scope_and_trust(self):
        client = dict(url="https://host:9444/admit", caBundle="ca")
        config = dict(webhook_name="lab", webhook_url=client["url"], ca_bundle="ca")
        hook = dict(clientConfig=client, sideEffects="None", failurePolicy="Fail",
                    admissionReviewVersions=["v1"])
        rule = dict(apiVersions=["v1"], operations=["CREATE"])
        hooks = [dict(hook, rules=[dict(rule, apiGroups=["storage.k8s.io"], resources=["volumeattachments"])]),
                 dict(hook, namespaceSelector=dict(matchLabels={"kubernetes.io/metadata.name": "astro-servers"}),
                      rules=[dict(rule, apiGroups=[""], resources=["pods", "pods/binding"])])]
        vwc = obj("lab", webhooks=hooks)
        cluster.verify_rules(config, vwc)
        for override in (dict(failurePolicy="Ignore"), dict(objectSelector={"matchLabels": {"x": "y"}}),
                         dict(clientConfig=dict(client, caBundle="other")), dict(rules=[])):
            self.assertRaises(fence.Hold, cluster.verify_rules, config,
                              obj("lab", webhooks=[dict(hooks[0], **override), hooks[1]]))

    def test_tls_control_and_webhook_are_separate_and_fail_closed(self):
        def openssl(*args):
            subprocess.run(["openssl", *args], cwd=self.root, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

        openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-nodes", "-days", "1",
                "-subj", "/CN=Lab", "-keyout", "ca.key", "-out", "ca.crt")
        for name in ("server", "control", "other"):
            openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                    "-nodes", "-subj", "/CN=" + name, "-keyout", name + ".key",
                    "-addext", "subjectAltName=IP:127.0.0.1", "-out", "request.csr")
            openssl("x509", "-req", "-days", "1", "-in", "request.csr", "-CA", "ca.crt",
                    "-CAkey", "ca.key", "-CAcreateserial", "-copy_extensions", "copy",
                    "-out", name + ".crt")
        leaf = ssl.PEM_cert_to_DER_cert((self.root / "control.crt").read_text())
        state = provider.load(self.root)
        state["config"]["controller_sha256"] = hashlib.sha256(leaf).hexdigest()
        provider.persist(self.root, state)
        authority = provider.Authority(self.root, self.api)
        args = SimpleNamespace(bind="127.0.0.1", port=0, webhook_port=0,
                               cert=self.root/"server.crt", key=self.root/"server.key",
                               ca=self.root/"ca.crt")

        def listen(admission):
            service = server.Server(args, authority, admission)
            self.addCleanup(service.server_close)
            threading.Thread(target=service.serve_forever, args=(0.02,), daemon=True).start()
            self.addCleanup(service.shutdown)
            return service.server_port

        control, webhook = listen(False), listen(True)

        def request(port, client, path, method="GET", body=None):
            context = ssl.create_default_context(cafile=args.ca)
            if client:
                context.load_cert_chain(self.root/(client+".crt"), self.root/(client+".key"))
            connection = http.client.HTTPSConnection(args.bind, port, context=context, timeout=3)
            try:
                connection.request(method, path, json.dumps(body) if body else None)
                response = connection.getresponse()
                return response.status, json.loads(response.read() or b"null")
            finally:
                connection.close()

        route = "/v1/recovery/factory"
        self.assertRaises((OSError, http.client.HTTPException), request, control, None, route)
        self.assertEqual(request(control, "other", route)[0], 403)
        self.assertEqual(request(webhook, None, route)[0], 403)
        self.prepare()
        self.assertIsNone(request(control, "control", route)[1]["mount"])
        self.assertEqual(request(control, "control", route, "PUT", self.body)[0], 200)
        review = dict(apiVersion="admission.k8s.io/v1", kind="AdmissionReview",
                      request=dict(self.va, uid="request-1"))
        self.assertEqual(request(control, "control", "/admit", "POST")[0], 403)
        self.assertEqual(request(webhook, None, "/admit", "POST", review)[1]["response"],
                         dict(uid="request-1", allowed=True))
        self.assertEqual(request(webhook, None, "/admit?timeout=10s", "POST", review)[1]["response"],
                         dict(uid="request-1", allowed=True))
        self.api.read.side_effect = OSError("missing API")
        self.assertEqual(request(control, "control", route)[0], 503)
        self.assertFalse(request(webhook, None, "/admit", "POST", review)[1]["response"]["allowed"])
        self.api.read.side_effect = fence.Hold("Kubernetes unavailable")
        self.assertEqual(request(control, "control", route, "PUT", self.body)[0], 503)
        self.api.read.side_effect = None
        self.assertEqual(request(control, "control", route, "PUT",
                                 dict(self.body, expected_generation=2))[0], 409)

    def test_concurrent_requests_persist_one_grant(self):
        self.prepare()
        def grant(_):
            # Independent attempts with the same expected generation.
            attempt = dict(self.body["attempt"], id=str(uuid.uuid4()))
            try:
                return self.authority.recovery("factory", dict(self.body, attempt=attempt))
            except fence.Hold:
                return None
        with ThreadPoolExecutor(6) as pool:
            accepted = [value for value in pool.map(grant, range(6)) if value]
        self.assertEqual(len(accepted), 1)
        self.assertEqual(self.authority.recovery("factory")["evidence"]["attempt"],
                         accepted[0]["evidence"]["attempt"])

    def test_api_failover_discards_partial_read_and_holds_on_driver_change(self):
        config = dict(api_servers=["https://first:6443", "https://second:6443"])
        with patch.object(cluster, "tls"):
            client = cluster.Cluster(config)
        self.addCleanup(client.pool.shutdown)
        driver = obj(fence.DRIVER, spec=dict(attachRequired=True))

        def fetch(endpoint, path):
            if path.endswith("/nodes") and endpoint.hostname == "first":
                raise TimeoutError()
            if "/csidrivers/" in path:
                return driver
            return dict(items=[endpoint.hostname])

        with patch.object(client, "_fetch", side_effect=fetch):
            result = client.read(admission=False)
            self.assertEqual(set(result), set(cluster.LISTS))
            self.assertTrue(all(items == ["second"] for items in result.values()))
            driver["spec"]["attachRequired"] = False
            self.assertRaises(fence.Hold, client.read, False)

    def test_conflicting_pod_consumer_and_storage_alias(self):
        self.prepare()
        sid = "factory"
        data = self.api.read.return_value
        data["pods"].append(self.old["pod"])
        self.assertRaises(fence.Hold, self.authority.recovery, sid, self.body)
        data["pods"].pop()
        data["pvs"].append(self.old["pv"])
        self.assertRaises(fence.Hold, self.authority.recovery, sid, self.body)
        self.assertEqual(provider.load(self.root)["phase"], "quarantined")

    def test_clock_rollback_after_successful_observation_and_restart(self):
        future = int(time.time()) + 900
        with patch.object(provider.time, "time", return_value=future):
            self.assertEqual(self.authority.recovery("second")["observed_at"], future)
        restarted = provider.Authority(self.root, self.api)
        self.assertRaises(fence.Hold, restarted.recovery, "second")
        self.assertRaises(fence.Hold, provider.quarantine, self.root)


if __name__ == "__main__":
    unittest.main()
