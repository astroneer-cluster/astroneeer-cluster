"""Exercise the registration CRD in an isolated cluster without provisioning enabled."""

import argparse
import json
import subprocess
import uuid
from pathlib import Path

FIXTURE = Path(__file__).parent / "fixtures/registration.json"
RESOURCE = "astroneerservers.games.astroneer-cluster.github.io"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("An isolated test context is required")
    kubectl = ["kubectl", "--context", args.context, "-n", "astro-servers"]

    def write(verb, body, *flags, invalid=False):
        command = [*kubectl, verb, *flags, "-f", "-", "-o", "json"]
        if invalid:
            command.append("--dry-run=server")
        result = subprocess.run(command, input=json.dumps(body), capture_output=True, text=True)
        if invalid:
            if result.returncode == 0 or "invalid" not in result.stderr.lower():
                raise SystemExit(f"Expected a schema rejection from {verb}. {result.stderr}")
            return
        if result.returncode:
            raise SystemExit(result.stderr)
        return json.loads(result.stdout)

    registration = json.loads(FIXTURE.read_text())
    name = f"contract-{uuid.uuid4().hex[:16]}"
    registration["metadata"]["name"] = registration["spec"]["serverId"] = name
    registration["spec"]["operationId"] = f"api-{uuid.uuid4()}"
    spec = registration["spec"]
    for field, bad in [
        ("serverId", "different-name"), ("creator", "bad actor"),
        ("idempotencyKeyDigest", "not-a-digest"), ("templateRevision", ""),
        ("operationId", "api-123"), ("acceptedAt", "invalid"),
    ]:
        write("create", registration | {"spec": spec | {field: bad}}, invalid=True)
    for bad in ["servers", "1invalid", "a" * 41]:
        metadata = registration["metadata"] | {"name": bad}
        write("create", registration | {"metadata": metadata, "spec": spec | {"serverId": bad}}, invalid=True)

    pending = {"state": "pending", "stage": "reserve_endpoint", "deadline": "2026-12-19T12:15:00Z"}
    created = write("create", registration | {"status": pending})
    if "status" in created or not created["metadata"]["uid"]:
        raise SystemExit("Initial create must allocate a UID and discard status")
    print(f"Created isolated test registration {RESOURCE}/{name}")
    # The CRD compares RFC 3339 instants. This offset represents the original timestamp.
    offset = spec | {"acceptedAt": "2026-12-19T21:00:00+09:00"}
    write("replace", created | {"spec": offset}, "--dry-run=server")
    for field, change in [("creator", "other"), ("acceptedAt", "2026-12-19T21:00:01+09:00")]:
        write("replace", created | {"spec": spec | {field: change}}, invalid=True)
    updated = write("replace", created | {"status": pending}, "--subresource=status")
    expected = pending | {"externalJoin": "unverified", "resourcesPrepared": False}
    if updated["status"] != expected or updated["spec"] != spec:
        raise SystemExit("Status defaults or persisted request fields differ")
    for change in [
        {"stage": "install_route"}, {"state": "succeeded"}, {"state": "failed"},
        {"errorCode": "resource_conflict"}, {"resourcesPrepared": True},
        {"endpoint": {"ipv4": "999.0.0.1", "port": 8777}},
        {"endpoint": {"ipv4": "192.0.2.5", "port": 0}},
        {"endpoint": {"ipv4": "192.0.2.5", "port": 65536}},
    ]:
        write("replace", updated | {"status": pending | change}, "--subresource=status", invalid=True)
    ready = expected | {
        "state": "succeeded", "stage": "start_server", "resourcesPrepared": True,
        "endpoint": {"ipv4": "192.0.2.5", "port": 8777}, "routeRevision": "test-route-1",
    }
    updated = write("replace", updated | {"status": ready}, "--dry-run=server")
    if updated["status"] != expected:
        raise SystemExit("Ordinary writes changed the status subresource")
    ready_request = updated | {"status": ready, "spec": spec | {"creator": "other"}}
    result = write("replace", ready_request, "--subresource=status", "--dry-run=server")
    if result["status"] != ready or result["spec"] != spec:
        raise SystemExit("Status update changed the request or failed to record the route")
    for port in (1, 35769, 65535):
        endpoint = {"ipv4": "192.0.2.5", "port": port}
        status = ready | {"endpoint": endpoint}
        result = write("replace", updated | {"status": status}, "--subresource=status", "--dry-run=server")
        if result["status"] != status or result["spec"] != spec:
            raise SystemExit("Status update failed to record a valid UDP port")
    failed = pending | {"state": "failed", "errorCode": "no_ingress_slot"}
    write("replace", updated | {"status": failed}, "--subresource=status", "--dry-run=server")
    print("Verified request validation, immutable spec, status isolation, failure and route readiness.")


if __name__ == "__main__":
    main()
