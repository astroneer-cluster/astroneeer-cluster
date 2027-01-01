"""Single relocation under an independent VM fence. The fixed world cannot move."""
import base64
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import tempfile
import time

import cluster
import fence
from fence import require
import machine


class Conflict(fence.Hold):
    """A proposal conflicts with the recorded writer, target or generation."""


def load(root):
    return json.loads((root / "state.json").read_bytes())


def persist(root, state):
    if not (root / "state.json").exists():
        with (root / "clock").open("xb", buffering=0) as clock:
            clock.write(state["timestamp"].to_bytes(8, "big"))
            os.fsync(clock.fileno())
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
        stream.write(json.dumps(state).encode())
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name, root / "state.json")
    machine.sync(root)


def observe_time(root, state, record=True):
    # Append at most once per second. Interrupted records hold future actions.
    with (root / "clock").open("r+b" if record else "rb", buffering=0) as clock:
        fcntl.flock(clock.fileno(), fcntl.LOCK_EX if record else fcntl.LOCK_SH)
        size = clock.seek(0, os.SEEK_END)
        require(size and size % 8 == 0, "incomplete clock record")
        clock.seek(-8, os.SEEK_END)
        previous = int.from_bytes(clock.read(8), "big")
        now = int(time.time())
        require(now >= previous >= state["timestamp"], "clock rollback")
        if record and now > previous:
            require(clock.write(now.to_bytes(8, "big")) == 8, "incomplete clock update")
            os.fsync(clock.fileno())
        return now


@contextmanager
def locked(root, exclusive):
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, "state is not private")
        fcntl.flock(fd, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        yield load(root)
    finally:
        os.close(fd)


def initialize(config, root):
    sid, other = config["server_id"], config["fixed_server_id"]
    require(sid != other and config["authority"] and
            all(re.fullmatch("[a-z][a-z0-9-]{0,39}", name) and name != "servers"
                for name in (sid, other)) and
            Path(config["kubeconfig"]).is_absolute() and config["webhook_url"].startswith("https://") and
            re.fullmatch("[0-9a-f]{64}", config["controller_sha256"]), "bad configuration")
    config["ca_bundle"] = base64.b64encode(Path(config["webhook_ca"]).read_bytes()).decode()
    snapshot = cluster.Cluster(config).read(admission=False)
    worlds = {}
    for name in (sid, other):
        live = cluster.resources(snapshot, name)
        worlds[name] = fence.enrollment(name, live)
        worlds[name]["longhorn_uid"] = live["longhorn"]["metadata"]["uid"]
    previous = worlds[sid]["writer"]["node_name"]
    target = config["target_node"]
    require(config["previous_node"] == previous and len(
        {target, previous, worlds[other]["writer"]["node_name"]}) == 3, "wrong lab placement")
    standby = cluster.named(snapshot["nodes"], target)
    require(fence.ready(standby), "standby not ready")
    original = cluster.named(snapshot["nodes"], previous)
    vm = machine.observe(config, original["status"]["nodeInfo"]["systemUUID"])
    require(all(disk["device"] == root.parent.stat().st_dev for disk in vm["disks"]),
            "quarantine must use the same filesystem")
    state = dict(config=config, vm=vm, worlds=worlds, standby_uid=fence.uid(standby, target),
                 phase="original", timestamp=int(time.time()))
    root.mkdir(mode=0o700)
    persist(root, state)
    machine.sync(root.parent)


def quarantine(root):
    with locked(root, True) as state:
        require(state["phase"] in ("original", "isolating"), "invalid quarantine transition")
        machine.stopped(state["vm"])
        observe_time(root, state)
        if state["phase"] == "original":
            state["phase"] = "isolating"
            persist(root, state)
        machine.isolate(state["vm"], root)
        now = observe_time(root, state)
        state.update(phase="quarantined", timestamp=now)
        persist(root, state)


def checked_volume(snapshot, sid, original, include_pod=True):
    live = cluster.resources(snapshot, sid, include_pod)
    require(fence.volume(sid, live) == original["volume"] and
            live["longhorn"]["metadata"]["uid"] == original["longhorn_uid"],
            "protected resources changed")
    return live


def answer(now, mount=None, evidence=None):
    return dict(observed_at=now, mount=mount, evidence=evidence)


class Authority:
    def __init__(self, root, api=None):
        self.root = root
        with locked(root, False) as state:
            self.config = state["config"]
        self.api = api or cluster.Cluster(self.config)

    def validate(self, state, record=False):
        require(state["config"] == self.config and state["phase"] != "isolating",
                "incomplete or changed registration")
        return observe_time(self.root, state, record=record)

    def recovery(self, sid, body=None):
        # Snapshot under the same lock as the durable transition. Admission
        # performs only reads. The API client never invokes a mutating request.
        with locked(self.root, body is not None) as state:
            now = self.validate(state, record=True)
            require(sid in state["worlds"], "unknown world")
            old = state["worlds"][sid]
            snapshot = self.api.read()
            if sid == self.config["fixed_server_id"] or state["phase"] == "original":
                if body is not None:
                    raise Conflict("unavailable relocation")
                if sid != self.config["fixed_server_id"]:
                    machine.still_running(state["vm"])
                live = checked_volume(snapshot, sid, old)
                initial = fence.enrollment(sid, live)
                require(dict(initial, longhorn_uid=old["longhorn_uid"]) == old,
                        "unregistered writer change")
                return answer(now, initial)

            machine.check(state["vm"], self.root)
            if state["phase"] == "quarantined" and body is None:
                checked_volume(snapshot, sid, old, include_pod=False)
                return answer(now)

            live = checked_volume(snapshot, sid, old)
            if state["phase"] == "quarantined":
                now = observe_time(self.root, state)
                try:
                    grant = fence.propose(sid, old, live, body, self.config["target_node"],
                                          state["standby_uid"], now)
                except fence.Hold as problem:
                    raise Conflict(str(problem)) from problem
                state.update(phase="granted", request=body, grant=grant, timestamp=now)
                persist(self.root, state)
            require(state["phase"] == "granted", "unknown protection state")
            if body is not None and json.dumps(body, sort_keys=True) != json.dumps(
                    state["request"], sort_keys=True):
                raise Conflict("grant conflict")
            grant = state["grant"]
            writer = fence.writer(sid, live, old["volume"])
            require(writer == grant["target"], "authorized writer changed")
            mount = None
            if fence.mounted(live, writer["node_name"]):
                mount = dict(volume=old["volume"], writer=writer, generation=grant["generation"])
            evidence = dict(attempt=state["request"]["attempt"], grant=grant,
                            authority=self.config["authority"], observed_at=now)
            return answer(now, mount, evidence)

    def admit(self, request):
        require(request["operation"] == "CREATE", "wrong operation")
        resource = request["resource"]
        obj = request["object"]
        caller = request["userInfo"]["username"]
        with locked(self.root, False) as state:
            self.validate(state)
            sid = self.config["server_id"]
            old = state["worlds"][sid]
            if resource == {"group": "", "version": "v1", "resource": "pods"}:
                require(request["namespace"] == fence.NAMESPACE and state["phase"] == "quarantined",
                        "pod creation or binding held")
                machine.check(state["vm"], self.root)
                if not request.get("subResource"):
                    require(caller in {"system:kube-controller-manager",
                            "system:serviceaccount:kube-system:statefulset-controller"},
                            "unexpected candidate creator")
                    fence.pod_identity(sid, obj, old["volume"]["statefulset_uid"])
                    require(not obj["spec"].get("nodeName"), "prebound candidate")
                    return
                require(caller == "system:kube-scheduler" and request["subResource"] == "binding"
                        and request["name"] == sid+"-0"
                        and obj["target"]["kind"] == "Node"
                        and obj["target"]["name"] == self.config["target_node"],
                        "unexpected scheduler binding")
                snapshot = self.api.read()
                pod = cluster.named(snapshot["pods"], sid+"-0")
                fence.pod_identity(sid, pod, old["volume"]["statefulset_uid"])
                node = cluster.named(snapshot["nodes"], self.config["target_node"])
                require(fence.uid(node, self.config["target_node"]) == state["standby_uid"]
                        and fence.ready(node) and obj["metadata"]["uid"] == pod["metadata"]["uid"],
                        "changed scheduler target")
                return
            require(resource == {"group": "storage.k8s.io", "version": "v1",
                    "resource": "volumeattachments"} and not request.get("subResource"),
                    "unknown resource")
            require(state["phase"] == "granted", "attachment held")
            require(caller in {"system:kube-controller-manager",
                    "system:serviceaccount:kube-system:attachdetach-controller"},
                    "unexpected attachment controller")
            machine.check(state["vm"], self.root)
            snapshot = self.api.read()
            live = checked_volume(snapshot, sid, old)
            target = state["grant"]["target"]
            require(fence.writer(sid, live, old["volume"]) == target and fence.detached(live)
                    and live["pod"]["status"]["phase"] == "Pending"
                    and fence.attached_to(obj, target["node_name"], live["pv"]["metadata"]["name"]),
                    "attachment not authorized")
