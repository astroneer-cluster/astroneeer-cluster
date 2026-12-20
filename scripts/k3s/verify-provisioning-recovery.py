"""Replace every API replica at each durable stage in a disposable provisioning cluster."""

import argparse
import hashlib
import importlib.util
import json
import re
import subprocess
import sys
import time
import uuid
from contextlib import ExitStack, contextmanager
from pathlib import Path

from management_client import Management, add_credentials


spec = importlib.util.spec_from_file_location("verify_provisioning", Path(__file__).with_name("verify-provisioning.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)

STAGES = ("reserve_endpoint", "prepare_resources", "install_route", "start_server")
API_SELECTOR = "app.kubernetes.io/name=astro-api"
GATE_LABEL = "provisioning-response-gate"
GATE_CONTAINER = "response-gate"
GATE_STATE = "/tmp/response-gate"
FIXTURE_SERVER_ID = r"provisioning-[a-z0-9](?:[a-z0-9-]{0,25}[a-z0-9])?"


def create(command, manifest):
    subprocess.run([*command, "create", "-f", "-"], input=json.dumps(manifest),
                   text=True, check=True, timeout=30, stdout=subprocess.DEVNULL)


@contextmanager
def hold_stage(command, server, stage):
    name = f"provisioning-fixture-{stage.replace('_', '-')}-{uuid.uuid4().hex[:10]}"
    registration = verify.REGISTRATION.split(".", 1)
    policy = {
        "apiVersion": "admissionregistration.k8s.io/v1",
        "kind": "ValidatingAdmissionPolicy",
        "metadata": {"name": name},
        "spec": {
            "failurePolicy": "Fail",
            "matchConstraints": {"resourceRules": [{
                "apiGroups": [registration[1]], "apiVersions": ["v1alpha1"],
                "operations": ["UPDATE"], "resources": [f"{registration[0]}/status"],
            }]},
            "matchConditions": [{"name": "fixture-registration", "expression":
                f"request.namespace == '{verify.WORLD_NS}' && request.name == '{server}'"
                f" && has(oldObject.status) && oldObject.status.stage == '{stage}'"}],
            "validations": [{"expression": f"object.status.stage == '{stage}' && "
                            "object.status.state != 'succeeded'", "message": "Fixture holds this stage"}],
        },
    }
    create(command, policy)
    try:
        create(command, {
            "apiVersion": policy["apiVersion"], "kind": "ValidatingAdmissionPolicyBinding",
            "metadata": {"name": name}, "spec": {"policyName": name, "validationActions": ["Deny"]},
        })
        try:
            yield
        finally:
            verify.kubectl(command, "delete", f"validatingadmissionpolicybinding/{name}")
    finally:
        verify.kubectl(command, "delete", f"validatingadmissionpolicy/{name}")


def api_pod_uids(command):
    return {pod["metadata"]["uid"] for pod in verify.members(command, verify.ROUTER_NS, "pods", API_SELECTOR)}


def replace_api(command):
    before = api_pod_uids(command)
    verify.require(len(before) >= 2, "The fixture needs at least two API Pods")
    verify.kubectl(command, "-n", verify.ROUTER_NS, "rollout", "restart", "deployment/astro-api")
    subprocess.run([*command, "-n", verify.ROUTER_NS, "rollout", "status", "deployment/astro-api",
                    "--timeout=120s"], check=True, timeout=130, stdout=subprocess.DEVNULL)
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        after = api_pod_uids(command)
        if len(after) == len(before) and not before & after:
            return sorted(after)
        time.sleep(0.5)
    raise RuntimeError("The rollout did not replace all API Pods")


def registration(command, server):
    return verify.resource(command, verify.WORLD_NS, verify.REGISTRATION, server)


def durable_identity(command, server):
    record = registration(command, server)
    status = record.get("status", {})
    uid = record["metadata"]["uid"]
    slots = [slot for slot in verify.inventory(command).values() if slot.get("owner", {}).get("uid") == uid]
    verify.require(len(slots) <= 1, f"{server} acquired multiple slots")
    binding_revision = None
    if slots:
        slot, = slots
        verify.require(slot["owner"]["kind"] == "registration" and slot["owner"]["serverId"] == server,
                       f"{server} reservation has an unexpected owner")
        binding_revision = verify.revision(slot)
    verify.require("routeRevision" not in status or status["routeRevision"] == binding_revision,
                   f"{server} recorded revision differs from the reserved route")
    claim = verify.resource(command, verify.WORLD_NS, "pvc", f"saved-{server}-0")
    resources = verify.members(command, verify.WORLD_NS, "configmaps,statefulsets,services",
                               f"{verify.UID_LABEL}={uid}")
    return {
        "registration_uid": uid, "api_operation_id": record["spec"]["operationId"], "deadline": status.get("deadline"),
        "slot": slots[0]["id"] if slots else None, "binding_revision": binding_revision,
        "route_revision": status.get("routeRevision"),
        "router_operation_id": status.get("startupOperationId"),
        "resources": {f"{resource['kind']}/{resource['metadata']['name']}": resource["metadata"]["uid"]
                      for resource in resources},
        "pvc": {"uid": claim["metadata"]["uid"], "volume": claim["spec"].get("volumeName"),
                "owner_uid": claim["metadata"].get("labels", {}).get(verify.UID_LABEL),
                "phase": claim["status"]["phase"]} if claim else None,
    }


def await_result(client, server, location, deadline, stage, predicate):
    while time.monotonic() < deadline:
        result, _ = verify.retry(lambda: client.request("GET", location, 200, client.operator), deadline)
        verify.require(result["server_id"] == server and result["external_join"] == "unverified",
                       f"{server} returned incorrect public identity or external state")
        if result["stage"] == stage and predicate(result):
            return result
        verify.require(result["state"] not in ("failed", "succeeded")
                       and STAGES.index(result["stage"]) <= STAGES.index(stage),
                       f"{server} passed or failed the expected stage {stage}: {result}")
        time.sleep(0.5)
    raise RuntimeError(f"{server} did not reach the required evidence at {stage}")


def verify_receipt(server, result, location, identity):
    expected = identity["api_operation_id"]
    verify.require(result["server_id"] == server and result["operation_id"] == expected
                   and location == f"/api/{server}/operations/{expected}",
                   f"{server} public receipt and durable registration disagree")


def stage_ready(command, server, stage):
    identity = durable_identity(command, server)
    if stage == "reserve_endpoint":
        return identity["deadline"] is not None and identity["slot"] is not None
    if stage == "prepare_resources":
        return {f"ConfigMap/{server}-config", f"ConfigMap/{server}-checker-ready", f"StatefulSet/{server}",
                f"Service/{server}-pods", f"Service/{server}-game", f"Service/{server}-checker"} <= identity["resources"].keys()
    if stage == "install_route":
        return identity["route_revision"] is not None
    claim = identity["pvc"]
    return (identity["router_operation_id"] is not None and claim is not None
            and claim["phase"] == "Bound" and claim["owner_uid"] == identity["registration_uid"]
            and bool(claim["volume"]))


def gate_exec(command, pod, *arguments):
    return verify.kubectl(command, "-n", verify.ROUTER_NS, "exec", pod, "-c", GATE_CONTAINER, "--", *arguments)


def gate_events(command, pod):
    output = gate_exec(command, pod, "python3", "-c",
                       "from pathlib import Path; import sys; p = Path(sys.argv[1]); "
                       "print(p.read_text() if p.is_file() else '', end='')",
                       f"{GATE_STATE}/events.jsonl")
    return [json.loads(line) for line in output.splitlines()]


def wait_for_gate(command, pod, decision, deadline):
    while time.monotonic() < deadline:
        for event in gate_events(command, pod):
            if event["decision"] == decision:
                return event
        time.sleep(0.5)
    raise RuntimeError(f"The response gate did not log a {decision} reply")


def router_slot_state(command, identity):
    configmap = verify.resource(command, verify.ROUTER_NS, "configmap",
                                f"astro-router-slot-state-{identity['slot']}")
    verify.require(configmap is not None, "The Router slot state is missing")
    return json.loads(configmap["data"]["state.json"])


def check_start_evidence(server, identity, slot_state, event):
    key_digest = hashlib.sha256(f"provision-start:{identity['api_operation_id']}".encode("ascii")).digest()
    expected_binding = {
        "registration_uid": identity["registration_uid"],
        "api_operation_id": identity["api_operation_id"],
        "route_revision": identity["route_revision"],
        "statefulset_uid": identity["resources"][f"StatefulSet/{server}"],
    }
    lifecycle = slot_state["lifecycle"]
    verify.require(slot_state["binding"] == expected_binding and lifecycle["server_id"] == server,
                   "The durable Router slot binding differs from the registration")
    verify.require(len(lifecycle["operations"]) == 1, "Expected exactly one durable Router operation")
    initial, = lifecycle["operations"]
    operation = initial["operation"]
    verify.require(initial["initial"] is True
                   and operation["server_id"] == server and operation["action"] == "start"
                   and initial["requests"] == [{"actor": "astro-provisioner", "key_digest": list(key_digest)}],
                   "The durable Router operation does not match the original provisioning request")
    verify.require(event["server_id"] == server and event["status"] in (200, 202)
                   and event["key_sha256"] == key_digest.hex()
                   and event["registration_uid"] == identity["registration_uid"]
                   and event["route_revision"] == identity["route_revision"]
                   and event["operation_id"] == operation["operation_id"],
                   "The observed reply differs from the durable Router operation")


def check_first_start_identity(previous, current, checkpoint):
    for field in ("registration_uid", "api_operation_id", "deadline", "slot", "binding_revision",
                  "route_revision", "resources"):
        verify.require(previous[field] == current[field], f"{checkpoint} changed {field}")
    if previous["router_operation_id"] is not None:
        verify.require(current["router_operation_id"] == previous["router_operation_id"],
                       f"{checkpoint} changed the Router operation ID")
    previous_claim = previous["pvc"]
    if previous_claim is None:
        return
    current_claim = current["pvc"]
    verify.require(current_claim is not None and previous_claim["uid"] == current_claim["uid"],
                   f"{checkpoint} changed the PVC UID")
    if previous_claim["volume"]:
        verify.require(previous_claim["volume"] == current_claim["volume"],
                       f"{checkpoint} changed the bound volume")
    if previous_claim["owner_uid"] is not None:
        verify.require(previous_claim["owner_uid"] == current_claim["owner_uid"],
                       f"{checkpoint} changed the PVC registration owner")


def verify_lost_start(command, pod, server, deadline):
    lost = wait_for_gate(command, pod, "dropped", deadline)

    def check_before_release():
        record = registration(command, server)
        status = record["status"]
        verify.require(status["state"] == "running" and status["stage"] == "start_server"
                       and status.get("startupOperationId") is None,
                       "The API already recorded a first-start operation while the gate was closed")
        identity = durable_identity(command, server)
        verify.require(identity["router_operation_id"] is None, "The API learned the Router ID before release")
        check_start_evidence(server, identity, router_slot_state(command, identity), lost)
        return identity

    before = check_before_release()
    old_pods = api_pod_uids(command)
    replacement = replace_api(command)
    verify.require(not old_pods.intersection(replacement), "The lost-response rollout retained an old API Pod")
    after = check_before_release()
    check_first_start_identity(before, after, "API replacement before releasing the response gate")
    gate_exec(command, pod, "touch", f"{GATE_STATE}/release")
    forwarded = wait_for_gate(command, pod, "forwarded", deadline)
    check_start_evidence(server, after, router_slot_state(command, after), forwarded)
    print("start_server: a committed Router reply was dropped and all API Pods were replaced", file=sys.stderr)
    return {"dropped": lost, "forwarded": forwarded, "original_api_pods": sorted(old_pods),
            "replacement_api_pods": replacement, "identity_before_release": after}


@contextmanager
def reject_origin(command, slot):
    name, port = verify.origin(slot)
    service = verify.resource(command, verify.ROUTER_NS, "service", name)
    original, = (p["targetPort"] for p in service["spec"]["ports"] if p["port"] == port and p["protocol"] == "UDP")
    index, = (i for i, p in enumerate(service["spec"]["ports"]) if p["port"] == port and p["protocol"] == "UDP")
    bad_target = 1 if original != 1 else 2
    port_path = f"/spec/ports/{index}"
    target_path = f"{port_path}/targetPort"

    def change(expected, value):
        patch = [{"op": "test", "path": "/metadata/uid", "value": service["metadata"]["uid"]},
                 {"op": "test", "path": f"{port_path}/port", "value": port},
                 {"op": "test", "path": f"{port_path}/protocol", "value": "UDP"},
                 {"op": "test", "path": target_path, "value": expected},
                 {"op": "replace", "path": target_path, "value": value}]
        verify.kubectl(command, "-n", verify.ROUTER_NS, "patch", f"service/{name}",
                       "--type=json", "-p", json.dumps(patch))

    try:
        change(original, bad_target)
        yield
    finally:
        current = verify.resource(command, verify.ROUTER_NS, "service", name)
        if current and current["metadata"]["uid"] == service["metadata"]["uid"] and any(
                p["port"] == port and p["protocol"] == "UDP" and p["targetPort"] == bad_target
                for p in current["spec"]["ports"]):
            change(bad_target, original)


def run(client, command, servers, slots, probe, timeout, expected_profile, response_gate_pod=None):
    before = verify.inventory(command)
    verify.require(all(slot in before and "owner" not in before[slot]
                       and verify.profile(before[slot]) == expected_profile for slot in slots),
                   f"Select two free {expected_profile} fixture slots")
    verify.require(all(registration(command, server) is None for server in servers), "Use new fixture IDs")
    good, failing = servers
    response_gate_uid = None
    if response_gate_pod is not None:
        original_gate = verify.resource(command, verify.ROUTER_NS, "pod", response_gate_pod)
        verify.require(original_gate is not None
                       and original_gate["metadata"].get("labels", {}).get("app.kubernetes.io/name") == GATE_LABEL,
                       "Select the test-only response gate Pod")
        response_gate_uid = original_gate["metadata"]["uid"]
        verify.require(not gate_events(command, response_gate_pod), "Use a fresh response gate")
    keys = {server: f"fixture-{uuid.uuid4()}" for server in servers}
    deadline = time.monotonic() + timeout

    def submit(server, status):
        return verify.retry(lambda: client.request("POST", "/api/servers", status, client.operator,
                            body={"server_id": server}, **{"Idempotency-Key": keys[server]}), deadline)

    def await_stage(server, location, stage):
        return await_result(client, server, location, deadline, stage,
                            lambda result: result["state"] in ("pending", "running")
                            and stage_ready(command, server, stage))

    restarts = {}
    lost_start = None
    with ExitStack() as cleanup:
        gates = {}
        for stage in STAGES:
            stage_hold = cleanup.enter_context(ExitStack())
            stage_hold.enter_context(hold_stage(command, good, stage))
            gates[stage] = stage_hold
        receipt, location = submit(good, 202)
        for stage in STAGES:
            if stage == "start_server" and response_gate_pod is not None:
                lost_start = verify_lost_start(command, response_gate_pod, good, deadline)
            result = await_stage(good, location, stage)
            identity = durable_identity(command, good)
            verify_receipt(good, receipt, location, identity)
            verify_receipt(good, result, location, identity)
            replacements = replace_api(command)
            replay, replay_location = submit(good, 202)
            verify_receipt(good, replay, replay_location, identity)
            verify.require(replay["stage"] == result["stage"], f"Replay advanced unexpectedly at {stage}")
            verify.require(durable_identity(command, good) == identity, f"Durable identity changed at {stage}")
            restarts[stage] = {"identity": identity, "replacement_api_pods": replacements}
            print(f"{stage}: all API Pods replaced and receipt replayed", file=sys.stderr)
            gates[stage].close()
    ready = await_result(client, good, location, deadline, "start_server",
                         lambda result: result["state"] == "succeeded")
    final_identity = durable_identity(command, good)
    verify_receipt(good, ready, location, final_identity)
    check_first_start_identity(restarts["start_server"]["identity"], final_identity,
                               "Final start after the start_server restart")
    if lost_start is not None:
        check_first_start_identity(lost_start["identity_before_release"], final_identity,
                                   "Final start after releasing the response gate")
        verify.require(final_identity["router_operation_id"] == lost_start["dropped"]["operation_id"],
                       "Final registration did not record the original committed Router operation")
        slot_state = router_slot_state(command, final_identity)
        for event in gate_events(command, response_gate_pod):
            check_start_evidence(good, final_identity, slot_state, event)
        current_gate = verify.resource(command, verify.ROUTER_NS, "pod", response_gate_pod)
        verify.require(current_gate is not None and current_gate["metadata"]["uid"] == response_gate_uid,
                       "The response gate Pod changed during recovery")
        lost_start["verified_identity"] = final_identity
    good_assignment = verify.proof(command, good, ready, slots)
    verify.verify_public_checker(client, good, deadline)

    with hold_stage(command, failing, "start_server"):
        receipt, failed_location = submit(failing, 202)
        active = await_stage(failing, failed_location, "start_server")
        identity = durable_identity(command, failing)
        verify_receipt(failing, receipt, failed_location, identity)
        verify_receipt(failing, active, failed_location, identity)
        verify.require(identity["slot"] in slots and identity["slot"] != good_assignment["slot"],
                       "Failure injection needs the second dedicated fixture origin")
        bad_slot = verify.inventory(command)[identity["slot"]]
        routes = {good: good_assignment, failing: {"slot": identity["slot"]}}
        verify.verify_public_checker(client, failing, deadline)
        verify.verify_udp(command, probe, routes)
        with reject_origin(command, bad_slot):
            failed = await_result(client, failing, failed_location, deadline, "start_server",
                                  lambda result: result.get("error", {}).get("code") == "route_rejected")
            verify_receipt(failing, failed, failed_location, identity)
            verify.verify_udp(command, probe, routes, blocked=(failing,))
        verify.require(durable_identity(command, failing) == identity, "Terminal failure changed the bound claim or resources")
        replacements = replace_api(command)
        replay, replay_location = submit(failing, 200)
        verify_receipt(failing, replay, replay_location, identity)
        verify.require(replay == failed, "Terminal failure changed on replay")
        verify.require(durable_identity(command, failing) == identity, "API recovery changed the retained resources")
        verify.require(verify.proof(command, good, ready, slots) == good_assignment, "Failure affected the other world")
        verify.verify_udp(command, probe, routes, blocked=(failing,))
    summary = {"profile": expected_profile, "restarts": restarts, "public_checker": "passed", "mock_udp": "passed",
               "route_failure": {
                   "operation": failed, "retained_identity": identity, "replacement_api_pods": replacements,
               }}
    if lost_start is not None:
        summary["lost_initial_start_response"] = lost_start
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--kubeconfig", type=Path, required=True)
    parser.add_argument("--context", required=True)
    parser.add_argument("--kube-system-uid", required=True)
    parser.add_argument("--slot", action="append", required=True)
    parser.add_argument("--profile", choices=("playit", "direct-v1"), default="playit")
    parser.add_argument("--server", action="append", required=True)
    parser.add_argument("--probe-pod", required=True)
    parser.add_argument("--response-gate-pod", help="test-only gate configured for the first --server")
    parser.add_argument("--timeout", type=int, default=840)
    args = parser.parse_args()
    if (not args.context.startswith("k3d-astroneer-provisioning-") or len(set(args.server)) != 2
            or len(args.server) != 2 or len(set(args.slot)) != 2 or len(args.slot) != 2 or args.timeout < 1
             or (args.response_gate_pod is not None
                 and not re.fullmatch(r"provisioning-response-gate(?:-[a-z0-9]+)*", args.response_gate_pod))
             or any(not re.fullmatch(FIXTURE_SERVER_ID, s) for s in args.server)):
        parser.error("Use a disposable provisioning context, two fresh test IDs and two dedicated slots")
    command = ["kubectl", "--kubeconfig", str(args.kubeconfig), "--context", args.context]
    actual_uid = verify.kubectl(command, "get", "namespace", "kube-system", "-o", "jsonpath={.metadata.uid}")
    verify.require(actual_uid == args.kube_system_uid, "Cluster UID does not match the disposable test context")
    with verify.forwarded_ingress(command) as port:
        client = Management(args, "127.0.0.1", port)
        result = run(client, command, args.server, set(args.slot), args.probe_pod, args.timeout, args.profile,
                     args.response_gate_pod)
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
