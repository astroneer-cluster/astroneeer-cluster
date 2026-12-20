"""Exercise admission denial and a foreign PVC in an isolated provisioning fixture."""

import argparse
import importlib.util
import json
import re
import time
import uuid
from contextlib import contextmanager, nullcontext
from pathlib import Path

from management_client import Management, add_credentials

spec = importlib.util.spec_from_file_location("recovery", Path(__file__).with_name("verify-provisioning-recovery.py"))
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)
verify = recovery.verify


def reject_invalid_creates(client, server):
    path = "/api/servers"
    body = {"server_id": server}
    key = {"Idempotency-Key": "fixture-" + uuid.uuid4().hex}
    client.request("POST", path, 401, body=body, Cookie="fixture=unauthenticated", **key)
    client.request("POST", path, 403, client.viewer, body=body, **key)
    client.request("POST", path, 400, client.operator, body=body)
    client.request("POST", path, 400, client.operator, body=body, **{"Idempotency-Key": "invalid key"})
    client.request("POST", path, 400, client.operator, body=body | {"port": 8777}, **key)
    client.request("POST", path, 400, client.operator, body={"server_id": "servers"}, **key)
    client.request("POST", path, 409, client.operator, body={"server_id": "factory"},
                   **{"Idempotency-Key": "fixture-" + uuid.uuid4().hex})


def check_failure(result, server, operation, code, slot, status):
    endpoint = {"ipv4": slot["ipv4"], "port": slot["port"]}
    expected = dict(server_id=server, operation_id=operation, stage="prepare_resources",
                    state="failed", error={"code": code}, external_join="unverified", endpoint=endpoint)
    verify.require(result == expected, f"{server} returned an unexpected public failure")
    verify.require(status.get("endpoint") == endpoint and status.get("stage") == expected["stage"]
                   and status.get("state") == expected["state"] and status.get("errorCode") == code
                   and status.get("externalJoin") == expected["external_join"],
                   f"{server} registration differs from the public failure")


def deny_workload(server, name):
    return {
        "apiVersion": "admissionregistration.k8s.io/v1", "kind": "ValidatingAdmissionPolicy",
        "metadata": {"name": name},
        "spec": {
            "failurePolicy": "Fail",
            "matchConstraints": {"resourceRules": [{
                "apiGroups": ["apps"], "apiVersions": ["v1"], "operations": ["CREATE"],
                "resources": ["statefulsets"],
            }]},
            "matchConditions": [{"name": "fixture-only", "expression":
                f"request.namespace == '{verify.WORLD_NS}' && object.metadata.name == '{server}'"
                " && request.userInfo.username == 'system:serviceaccount:astro-router:astro-api'"}],
            "validations": [{"expression": "false", "message": "Fixture denies one StatefulSet"}],
        },
    }


@contextmanager
def denied(command, server):
    name = "provisioning-denial-" + uuid.uuid4().hex[:12]
    policy = deny_workload(server, name)
    recovery.create(command, policy)
    try:
        recovery.create(command, {
            "apiVersion": policy["apiVersion"], "kind": "ValidatingAdmissionPolicyBinding",
            "metadata": {"name": name}, "spec": {"policyName": name, "validationActions": ["Deny"]},
        })
        try:
            yield
        finally:
            verify.kubectl(command, "delete", "validatingadmissionpolicybinding/" + name)
    finally:
        verify.kubectl(command, "delete", "validatingadmissionpolicy/" + name)


def exercise(client, command, server, scenario):
    ns = verify.WORLD_NS
    claim = f"saved-{server}-0"
    for kind, name in ((verify.REGISTRATION, server), ("pvc", claim), ("statefulset", server),
                       ("configmap", server + "-config"), ("pod", server + "-0"),
                       *(("service", f"{server}-{suffix}") for suffix in ("game", "pods", "checker"))):
        verify.require(verify.resource(command, ns, kind, name) is None, "Use a fresh fixture server")
    before = verify.inventory(command)
    verify.require(any("owner" not in slot for slot in before.values()), "No free slots")
    reject_invalid_creates(client, server)
    verify.require(verify.resource(command, ns, verify.REGISTRATION, server) is None,
                   "Rejected create registered the server")
    foreign = scenario == "foreign-pvc"
    if foreign:
        recovery.create(command, {
            "apiVersion": "v1", "kind": "PersistentVolumeClaim",
            "metadata": {"name": claim, "namespace": ns},
            "spec": {"accessModes": ["ReadWriteOnce"], "storageClassName": "",
                     "resources": {"requests": {"storage": "1Mi"}}, "volumeName": "absent-" + uuid.uuid4().hex},
        })
        foreign_uid = verify.resource(command, ns, "pvc", claim)["metadata"]["uid"]
    key = {"Idempotency-Key": "fixture-" + uuid.uuid4().hex}
    body = {"server_id": server}
    path = "/api/servers"
    deadline = time.monotonic() + 180

    def submit(status):
        return verify.retry(lambda: client.request("POST", path, status, client.operator, body=body, **key), deadline)

    with nullcontext() if foreign else denied(command, server):
        with recovery.hold_stage(command, server, "reserve_endpoint"):
            receipt, location = submit(202)
            op = receipt["operation_id"]
            verify.require(op.startswith("api-") and location == f"/api/{server}/operations/{op}",
                           "Invalid accepted operation")
            recovery.await_result(client, server, location, deadline, "reserve_endpoint",
                                  lambda _: recovery.stage_ready(command, server, "reserve_endpoint"))
            client.request("GET", location, 404, client.viewer)
            replay, same = submit(202)
            verify.require(same == location and replay["operation_id"] == op, "Active replay changed operation")
            for action in ("start", "stop"):
                client.request("POST", f"/api/{server}/{action}", 409, client.operator, **key)
            client.request("POST", path, 409, client.operator, body=body, **{"Idempotency-Key": uuid.uuid4().hex})
        result = recovery.await_result(client, server, location, deadline, "prepare_resources",
                                       lambda value: value["state"] == "failed")
    code = "resource_conflict" if foreign else "admission_denied"
    identity = recovery.durable_identity(command, server)
    verify.require(identity["slot"] in before and "owner" not in before[identity["slot"]]
                   and identity["api_operation_id"] == op and identity["router_operation_id"] is None,
                   "Failed request lost its reservation or started a game")
    check_failure(result, server, op, code, before[identity["slot"]], recovery.registration(command, server)["status"])
    if foreign:
        verify.require(identity["pvc"]["uid"] == foreign_uid and identity["pvc"]["owner_uid"] is None
                       and not identity["resources"], "Conflicting claim was replaced or adopted")
    else:
        verify.require(f"Service/{server}-game" in identity["resources"] and identity["pvc"] is None,
                       "Expected retained service and no claim")
    for kind, name in (("statefulset", server), ("pod", server + "-0")):
        verify.require(verify.resource(command, ns, kind, name) is None, "Unexpected game workload")
    verify.require(submit(200) == (result, location) and recovery.durable_identity(command, server) == identity,
                   "Failure or retained resources changed on replay")
    after = verify.inventory(command)
    verify.require({s for s in before.keys() | after.keys() if before.get(s) != after.get(s)} == {identity["slot"]},
                   "Unrelated inventory changed")
    return {"scenario": scenario, "error": code, "slot": identity["slot"], "retained": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--context", required=True)
    parser.add_argument("--kubeconfig", required=True)
    parser.add_argument("--kube-system-uid", required=True)
    parser.add_argument("--server", required=True)
    parser.add_argument("--scenario", choices=("deny", "foreign-pvc"), required=True)
    args = parser.parse_args()
    if not args.context.startswith("k3d-astroneer-provisioning-") or not re.fullmatch(
            r"provisioning-[a-z0-9](?:[a-z0-9-]{0,24}[a-z0-9])?", args.server):
        parser.error("Use a disposable cluster and a fresh provisioning- test server")
    command = ["kubectl", "--kubeconfig", args.kubeconfig, "--context", args.context]
    uid = verify.kubectl(command, "get", "ns", "kube-system", "-o", "jsonpath={.metadata.uid}")
    verify.require(uid and uid == args.kube_system_uid, "Unexpected cluster UID")
    with verify.forwarded_ingress(command) as port:
        print(json.dumps(exercise(Management(args, "127.0.0.1", port), command, args.server, args.scenario)))


if __name__ == "__main__":
    main()
