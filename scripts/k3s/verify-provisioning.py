"""Exercise durable automatic provisioning against a disposable K3s fixture."""

import argparse
import http.client
import json
import re
import select
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

from management_client import Management, UnexpectedStatus, add_credentials

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/k3s/base/provisioning"))
from inventory import parse, revision, validate


WORLD_NS = "astro-servers"
ROUTER_NS = "astro-router"
REGISTRATION = "astroneerservers.games.astroneer-cluster.github.io"
UID_LABEL = "games.astroneer-cluster.github.io/registration-uid"
INSTANCE_LABEL = "app.kubernetes.io/instance"
ENVIRONMENT = "k3d-astroneer-provisioning-e2e"


def kubectl(command, *args):
    return subprocess.check_output([*command, "--request-timeout=20s", *args], text=True)


def resource(command, namespace, kind, name):
    output = kubectl(command, "-n", namespace, "get", f"{kind}/{name}",
                     "--ignore-not-found=true", "-o", "json")
    return json.loads(output) if output.strip() else None


def members(command, namespace, kinds, selector):
    output = kubectl(command, "-n", namespace, "get", kinds, "-l", selector, "-o", "json")
    return json.loads(output)["items"]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


@contextmanager
def forwarded_ingress(command):
    args = [*command, "-n", "kube-system", "port-forward", "--address=127.0.0.1",
            "service/traefik", ":443"]
    with subprocess.Popen(args, stdout=subprocess.PIPE, text=True) as forward:
        try:
            ready, _, _ = select.select([forward.stdout], [], [], 20)
            line = forward.stdout.readline() if ready else ""
            prefix = "Forwarding from 127.0.0.1:"
            require(line.startswith(prefix), "Isolated Ingress forwarding failed")
            yield int(line.removeprefix(prefix).split()[0])
        finally:
            forward.terminate()
            try:
                forward.wait(timeout=5)
            except subprocess.TimeoutExpired:
                forward.kill()
                forward.wait(timeout=5)


def retry(request, deadline):
    while True:
        try:
            return request()
        except UnexpectedStatus as error:
            if error.status not in (502, 503, 504) or time.monotonic() >= deadline:
                raise
        except (OSError, http.client.HTTPException):
            if time.monotonic() >= deadline:
                raise
        time.sleep(0.5)


def inventory(command):
    config = resource(command, WORLD_NS, "configmap", "astro-route-reservations")
    require(config is not None, "Missing isolated inventory")
    data = parse(config["data"]["reservations.json"])
    validate(data)
    return {slot["id"]: slot for slot in data["slots"]}


def profile(slot):
    return "direct-v1" if "ingress" not in slot else slot["ingress"]


def origin(slot):
    if profile(slot) == "direct-v1":
        return f"{slot['id']}-relay", slot["port"]
    return slot["originService"], slot["originServicePort"]


def verify_public_checker(client, server, deadline):
    for endpoint in ("status", "players"):
        path = f"/api/{server}/{endpoint}"
        client.request("GET", path, 401)
        client.request("GET", path, 403, client.viewer)
        body, _ = retry(lambda: client.request("GET", path, 200, client.operator), deadline)
        if endpoint == "status":
            require(body["server_id"] == server and body["server_name"] == server
                    and body["local"]["state"] == "ready", f"Invalid public checker status for {server}")
        else:
            require(body == [], f"Mock world {server} should have no players")


def check_results(scenario, operations):
    ready = [server for server, op in operations.items()
             if (op["state"], op["stage"]) == ("succeeded", "start_server")]
    if scenario == "two-worlds":
        outcomes = {server: (op["state"], op.get("error", {}).get("code"))
                    for server, op in operations.items()}
        require(len(ready) == 2, f"Two registrations must complete first start: {outcomes}")
        endpoints = {(operations[server]["endpoint"]["ipv4"], operations[server]["endpoint"]["port"])
                     for server in ready}
        require(len(endpoints) == 2, "Expected two distinct client endpoints")
    else:
        require(len(ready) == 1, "Only one registration can reserve the last slot")
        loser, = (op for server, op in operations.items() if server not in ready)
        require((loser["state"], loser["stage"], loser.get("error", {}).get("code"))
                == ("failed", "reserve_endpoint", "no_ingress_slot"),
                "Last-slot loser must fail before workload preparation")
        require("endpoint" not in loser, "Last-slot loser reported an endpoint")
    return ready


def proof(command, server, operation, allowed_slots):
    registration = resource(command, WORLD_NS, REGISTRATION, server)
    require(registration is not None, f"{server} registration missing")
    uid = registration["metadata"]["uid"]
    status = registration["status"]
    require(registration["spec"]["operationId"] == operation["operation_id"],
            f"{server} receipt does not match the registration")
    require((status["state"], status["stage"], status.get("errorCode")) ==
            (operation["state"], operation["stage"], operation.get("error", {}).get("code")),
            f"{server} public result differs from the registration")
    require(status.get("externalJoin", "unverified") == "unverified",
            f"{server} should have no external join in the mock fixture")
    selector = f"{UID_LABEL}={uid}"
    owned_slots = [slot for slot in inventory(command).values()
                   if slot.get("owner", {}).get("uid") == uid]
    kinds = "configmaps,statefulsets,services,persistentvolumeclaims,pods"
    owned_workloads = members(command, WORLD_NS, kinds, selector)
    if operation["state"] == "failed":
        require(not owned_slots and not owned_workloads, f"{server} loser acquired resources")
        for kind, name in (("statefulset", server), ("pvc", f"saved-{server}-0"),
                           ("configmap", f"{server}-config"), ("service", f"{server}-pods"),
                           ("service", f"{server}-game"), ("service", f"{server}-checker")):
            require(resource(command, WORLD_NS, kind, name) is None,
                    f"{server} has unexpected named {kind}/{name}")
        return {"registration_uid": uid}

    require(len(owned_slots) == 1, f"{server} did not acquire exactly one slot")
    slot, = owned_slots
    require(slot["id"] in allowed_slots and slot["owner"]["serverId"] == server,
            f"{server} slot has unexpected owner or origin")
    endpoint = {"ipv4": slot["ipv4"], "port": slot["port"]}
    require(endpoint == operation["endpoint"] == status["endpoint"], f"{server} endpoint mismatch")
    game = resource(command, WORLD_NS, "service", f"{server}-game")
    service_port = {"port": slot["gameServicePort"], "targetPort": "game", "protocol": "UDP"}
    require(game is not None and any(all(p.get(k) == v for k, v in service_port.items())
            for p in game["spec"]["ports"]), f"{server} game Service ports do not match its slot")
    require(status["resourcesPrepared"] and status["routeRevision"] == revision(slot),
            f"{server} did not record an approved route")
    operation_id = status.get("startupOperationId", "")
    require(operation_id.startswith("router-"), f"{server} first-start operation was not persisted")
    claim = resource(command, WORLD_NS, "pvc", f"saved-{server}-0")
    sts = resource(command, WORLD_NS, "statefulset", server)
    pods = [item for item in owned_workloads if item["kind"] == "Pod"]
    require(sts is not None and sts["spec"]["replicas"] == 1 and len(pods) == 1,
            f"{server} must run exactly one Pod")
    require(claim is not None and claim["status"]["phase"] == "Bound"
            and claim["metadata"]["labels"].get(UID_LABEL) == uid,
            f"{server} needs its own bound claim")
    pod, = pods
    require(any(v.get("persistentVolumeClaim", {}).get("claimName") == claim["metadata"]["name"]
                for v in pod["spec"]["volumes"]), f"{server} Pod is not using its claim")
    require(any(port.get("name") == "game" and port.get("protocol") == "UDP"
                and port.get("containerPort") == slot["port"]
                for container in pod["spec"]["containers"] for port in container.get("ports", [])),
            f"{server} game Pod port does not match its slot")
    return {
        "registration_uid": uid,
        "api_operation_id": operation["operation_id"],
        "router_operation_id": operation_id,
        "slot": slot["id"],
        "route_revision": status["routeRevision"],
        "statefulset_uid": sts["metadata"]["uid"],
        "pod_uid": pod["metadata"]["uid"],
        "pvc_uid": claim["metadata"]["uid"],
    }


def verify_udp(command, probe_pod, assignments, blocked=()):
    """Run the existing relay probe inside the isolated cluster's authorized probe Pod."""
    source = (Path(__file__).parent / "verify-relay.py").read_text()
    invocation = """
import json
import sys
targets, blocked = json.loads(sys.argv[1])
probe([(server, (socket.gethostbyname(host), port)) for server, host, port in targets], set(blocked))
"""
    slots = inventory(command)
    destinations = []
    for server, assignment in assignments.items():
        name, port = origin(slots[assignment["slot"]])
        destinations.append((server, f"{name}.{ROUTER_NS}.svc", port))
    subprocess.run([*command, "-n", ROUTER_NS, "exec", "-i", probe_pod, "--", "python3", "-",
                    json.dumps((destinations, blocked))],
                   input="__name__ = 'provisioning_udp_probe'\n" + source + invocation,
                   text=True, check=True, timeout=25)


def lifecycle_operation(client, server, action, deadline):
    key = {"Idempotency-Key": f"fixture-{uuid.uuid4()}"}
    _, location = retry(lambda: client.request("POST", f"/api/{server}/{action}", (202, 200),
                                                 client.operator, **key), deadline)
    require(location is not None and location.startswith(f"/api/{server}/operations/router-"),
            f"{server} lifecycle did not return a Router operation")
    while time.monotonic() < deadline:
        op, _ = retry(lambda: client.request("GET", location, 200, client.operator), deadline)
        if op["state"] == "succeeded":
            return
        require(op["state"] in ("queued", "running"), f"{server} {action} ended as {op['state']}")
        time.sleep(1)
    raise RuntimeError(f"{server} {action} exceeded the verification deadline")


def run(client, command, scenario, slots, servers, timeout, expected_profile="playit"):
    before = inventory(command)
    require(all(slot in before and "owner" not in before[slot] and profile(before[slot]) == expected_profile
                for slot in slots), f"Provide free, isolated {expected_profile} test slots")
    require(all(resource(command, WORLD_NS, REGISTRATION, server) is None
                and not members(command, WORLD_NS, "statefulsets,services,persistentvolumeclaims,pods",
                                f"{INSTANCE_LABEL}={server}") for server in servers),
            "Test server IDs must be unused")
    keys = {name: f"fixture-{uuid.uuid4()}" for name in servers}
    create_url = "/api/servers"
    body = {"server_id": servers[0]}
    key_header = {"Idempotency-Key": keys[servers[0]]}
    client.request("POST", create_url, 401, body=body, Cookie="fixture=unauthenticated", **key_header)
    client.request("POST", create_url, 403, client.viewer, body=body, **key_header)
    client.request("POST", create_url, 400, client.operator, body=body)
    client.request("POST", create_url, 400, client.operator,
                   body={"server_id": servers[0], "port": 8777}, **key_header)
    deadline = time.monotonic() + timeout

    def create(server):
        receipt, location = retry(
            lambda: client.request("POST", create_url, (202, 200), client.operator,
                                   body={"server_id": server}, **{"Idempotency-Key": keys[server]}),
            deadline,
        )
        operation_id = receipt["operation_id"]
        require(receipt["server_id"] == server and operation_id.startswith("api-")
                and location == f"/api/{server}/operations/{operation_id}",
                f"{server} returned an invalid receipt")
        return location

    with ThreadPoolExecutor(max_workers=3) as jobs:
        original, duplicate, other = [job.result() for job in (
            jobs.submit(create, servers[0]), jobs.submit(create, servers[0]), jobs.submit(create, servers[1]),
        )]
    require(original == duplicate and original != other, "Concurrent acceptance lost request identity")
    client.request("POST", create_url, 409, client.operator, body=body,
                   **{"Idempotency-Key": str(uuid.uuid4())})
    locations = dict(zip(servers, (original, other), strict=True))
    registration_uids = {server: resource(command, WORLD_NS, REGISTRATION, server)["metadata"]["uid"]
                         for server in servers}
    wrong_server = f"/api/{servers[1]}/operations/{original.rsplit('/', 1)[1]}"
    client.request("GET", wrong_server, 404, client.operator)

    kubectl(command, "-n", ROUTER_NS, "rollout", "restart", "deployment/astro-api")
    subprocess.run([*command, "-n", ROUTER_NS, "rollout", "status", "deployment/astro-api",
                    "--timeout=120s"], check=True, timeout=130)
    require([create(server) for server in servers] == list(locations.values()),
            "Replacing API lost an accepted request")
    operations = {}
    while len(operations) < len(servers):
        require(time.monotonic() < deadline, "Timed out waiting for a durable terminal result")
        for server in locations.keys() - operations.keys():
            op, _ = retry(lambda: client.request("GET", locations[server], 200, client.operator), deadline)
            require(op["external_join"] == "unverified" and op["server_id"] == server,
                    "Fixture must not report external readiness")
            if op["state"] in ("succeeded", "failed"):
                operations[server] = op
        if len(operations) < len(servers):
            time.sleep(1)

    ready = check_results(scenario, operations)
    evidence = {server: proof(command, server, op, slots) for server, op in operations.items()}
    require({server: entry["registration_uid"] for server, entry in evidence.items()} == registration_uids,
            "A registration UID changed during recovery")
    require(len({evidence[server]["pvc_uid"] for server in ready}) == len(ready), "Fixture claims overlap")
    for server in servers:
        replay, location = client.request("POST", create_url, 200, client.operator,
                                          body={"server_id": server}, **{"Idempotency-Key": keys[server]})
        require(location == locations[server] and replay == operations[server],
                "Terminal response changed on replay")
    after = inventory(command)
    require(all(after.get(slot) == value for slot, value in before.items() if slot not in slots),
            "Unrelated inventory slots changed")
    return {"scenario": scenario, "operations": operations, "resources": evidence}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--kubeconfig", type=Path, required=True)
    parser.add_argument("--context", required=True)
    parser.add_argument("--kube-system-uid", required=True)
    parser.add_argument("--scenario", choices=("last-slot", "two-worlds"), required=True)
    parser.add_argument("--profile", choices=("playit", "direct-v1"), default="playit")
    parser.add_argument("--slot", action="append", required=True)
    parser.add_argument("--server", action="append", help="Use these two authorized test server IDs")
    parser.add_argument("--probe-pod", help="Existing authorized UDP probe Pod in astro-router")
    parser.add_argument("--verify-lifecycle", action="store_true",
                        help="Stop/restart each ready mock world, requiring operate on both test IDs")
    parser.add_argument("--verify-checker", action="store_true",
                        help="Verify public checker reads, requiring an explicit grant on both test IDs")
    parser.add_argument("--timeout", type=int, default=1050)
    args = parser.parse_args()
    required_slots = 1 if args.scenario == "last-slot" else 2
    if len(args.slot) != required_slots or len(set(args.slot)) != required_slots or args.timeout < 1:
        parser.error(f"Select {required_slots} free isolated test slot(s) and a positive timeout")
    if not args.context.startswith("k3d-astroneer-provisioning-"):
        parser.error(f"Use a separate provisioning test context such as {ENVIRONMENT}")
    if args.server is not None and (len(args.server) != 2 or len(set(args.server)) != 2 or any(
            not re.fullmatch(r"provisioning-[a-z0-9](?:[a-z0-9-]{0,24}[a-z0-9])?", server)
            for server in args.server)):
        parser.error("Select two unused lowercase test IDs prefixed provisioning-")
    if args.verify_lifecycle and (not args.server or not args.probe_pod):
        parser.error("Lifecycle verification requires preauthorized --server IDs and an authorized UDP --probe-pod")
    if args.verify_checker and not args.server:
        parser.error("Checker verification requires preauthorized --server IDs")
    command = ["kubectl", "--kubeconfig", str(args.kubeconfig), "--context", args.context]
    actual_uid = kubectl(command, "get", "namespace", "kube-system", "-o", "jsonpath={.metadata.uid}")
    require(actual_uid == args.kube_system_uid, "Cluster UID does not match the disposable test context")
    servers = args.server or [f"provisioning-{uuid.uuid4().hex[:12]}" for _ in range(2)]
    with forwarded_ingress(command) as port:
        client = Management(args, "127.0.0.1", port)
        evidence = run(client, command, args.scenario, set(args.slot), servers, args.timeout, args.profile)
        routes = {server: result for server, result in evidence["resources"].items() if "slot" in result}
        if args.verify_checker:
            for server in routes:
                verify_public_checker(client, server, time.monotonic() + args.timeout)
            evidence["public_checker"] = "passed"
        if args.probe_pod:
            verify_udp(command, args.probe_pod, routes)
            evidence["mock_udp"] = "passed"
        if args.verify_lifecycle:
            evidence["mock_restarts"] = {}
            for server, before in routes.items():
                deadline = time.monotonic() + args.timeout
                lifecycle_operation(client, server, "stop", deadline)
                verify_udp(command, args.probe_pod, routes, blocked=(server,))
                lifecycle_operation(client, server, "start", deadline)
                after = proof(command, server, evidence["operations"][server], set(args.slot))
                require(after["pod_uid"] != before["pod_uid"], "Restart did not replace the stopped Pod")
                require(before | {"pod_uid": after["pod_uid"]} == after,
                        "Restart changed durable registration, route, operation or claim identity")
                verify_udp(command, args.probe_pod, routes)
                evidence["mock_restarts"][server] = {"replacement_pod_uid": after["pod_uid"]}
    print(json.dumps(evidence, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
