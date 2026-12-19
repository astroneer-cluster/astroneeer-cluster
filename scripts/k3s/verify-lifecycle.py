"""Start and stop factory and restart control on an isolated single-node test cluster."""

import argparse
import json
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

from management_client import Management, UnexpectedStatus, add_credentials


@contextmanager
def ingress(kubectl):
    """Keep all API calls and cluster assertions on the selected test context."""
    command = [*kubectl, "-n", "kube-system", "port-forward", "--address=127.0.0.1",
               "service/traefik", ":443"]
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as forward:
        try:
            line = forward.stdout.readline()
            if not line.startswith("Forwarding from 127.0.0.1:"):
                raise SystemExit("Unable to forward the test Ingress")
            yield int(line.split(":", 1)[1].split()[0])
        finally:
            forward.terminate()


def await_operation(client, path, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation, _ = client.request("GET", path, 200, client.operator)
        if operation["state"] == "succeeded":
            return
        if operation["state"] not in ("queued", "running"):
            raise SystemExit(f"{path} ended in {operation['state']}")
        time.sleep(2)
    raise SystemExit(f"Timed out polling {path}")


def exercise(client, kubectl):
    def get(namespace, resource):
        return json.loads(subprocess.check_output([*kubectl, "-n", namespace, "get", resource, "-o", "json"]))

    if get("astro-servers", "statefulset/factory")["spec"]["replicas"] != 0:
        raise SystemExit("Start this test with factory stopped")
    if get("astro-router", "deployment/astro-router-control")["spec"]["strategy"]["type"] != "Recreate":
        raise SystemExit("Select the single-controller lifecycle overlay")
    second, _ = client.request("GET", "/api/second/status", 200, client.operator)
    if second["server_id"] != "second" or second["local"]["state"] != "ready":
        raise SystemExit("Start this test with second ready")
    client.request("GET", "/api/factory/status", 503, client.operator)
    key = {"Idempotency-Key": str(uuid.uuid4())}
    client.request("POST", "/api/factory/start", 403, client.viewer, **key)

    def start():
        return client.request("POST", "/api/factory/start", 202, client.operator, **key)

    with ThreadPoolExecutor(max_workers=2) as executor:
        starts = [executor.submit(start) for _ in range(2)]
        first, duplicate = [job.result() for job in starts]
    operation, path = first
    if (operation["server_id"] != "factory" or not operation["operation_id"].startswith("router-")
            or path != "/api/factory/operations/" + operation["operation_id"]
            or path != duplicate[1]):
        raise SystemExit("Concurrent starts did not share a factory operation")
    client.request("GET", path, 404, client.viewer)
    await_operation(client, path, 930)
    status, _ = client.request("GET", "/api/factory/status", 200, client.operator)
    if status["server_id"] != "factory" or status["local"]["state"] != "ready":
        raise SystemExit("Startup completed without a ready factory checker")
    claim = get("astro-servers", "pvc/saved-factory-0")["metadata"]["uid"]
    stop_key = {"Idempotency-Key": str(uuid.uuid4())}
    _, stop_path = client.request("POST", "/api/factory/stop", 202, client.operator, **stop_key)
    await_operation(client, stop_path, 330)
    rollout = [*kubectl, "-n", "astro-router", "rollout"]
    subprocess.run([*rollout, "restart", "deployment/astro-router-control"], check=True)
    subprocess.run([*rollout, "status", "deployment/astro-router-control", "--timeout=120s"], check=True)
    # A Deployment can be available before kube-proxy has installed the new endpoint.
    deadline = time.monotonic() + 30
    while True:
        try:
            replay, replay_path = client.request("POST", "/api/factory/stop", 200, client.operator, **stop_key)
            break
        except UnexpectedStatus as error:
            if error.status != 503 or time.monotonic() >= deadline:
                raise
            time.sleep(1)
    if replay_path != stop_path or replay["state"] != "succeeded":
        raise SystemExit("Stop replay after controller restart lost its operation")
    if get("astro-servers", "statefulset/factory")["spec"]["replicas"] != 0:
        raise SystemExit("Controller restart lost the explicit stop")
    if get("astro-servers", "pvc/saved-factory-0")["metadata"]["uid"] != claim:
        raise SystemExit("The original factory PVC was replaced")
    current, _ = client.request("GET", "/api/second/status", 200, client.operator)
    if current["server_id"] != "second" or current["local"]["state"] != "ready":
        raise SystemExit("Second was not ready after factory shutdown")
    print("Verified concurrent start, stop replay, PVC retention and second server availability.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--context", required=True, help="Isolated test cluster context")
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("A test context is required")
    kubectl = ["kubectl", "--context", args.context]
    with ingress(kubectl) as port:
        exercise(Management(args, "127.0.0.1", port), kubectl)


if __name__ == "__main__":
    main()
