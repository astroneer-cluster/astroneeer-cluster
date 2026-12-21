"""Exercise Pod admission in a fresh disposable k3d cluster. Leave it held for inspection."""

import argparse
import json
import subprocess
import time
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[2] / "deploy/k3s/fixtures"
NAMESPACE = "astro-servers"
POLICY = "astro-world-reattachment-hold"
DENIAL = "world reattachment is held without an approved storage authority"
CLAIM = "saved-hold-probe-0"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    args = parser.parse_args()
    if not args.context.startswith("k3d-astroneer-exclusion-"):
        parser.error("Use a fresh k3d-astroneer-exclusion-* test context")
    kubectl = ["kubectl", "--context", args.context, "--request-timeout=15s"]

    def run(*arguments):
        result = subprocess.run([*kubectl, *arguments], capture_output=True, text=True)
        if result.returncode:
            raise SystemExit(result.stderr)
        return result.stdout

    def get(*resources):
        return json.loads(run("get", *resources, "-n", NAMESPACE, "-o", "json"))

    def denied(pod):
        result = subprocess.run(
            [*kubectl, "create", "--dry-run=server", "-f", "-"],
            input=json.dumps(pod), capture_output=True, text=True,
        )
        if result.returncode and (POLICY not in result.stderr or DENIAL not in result.stderr):
            raise SystemExit(result.stderr)
        return result.returncode != 0

    nodes = json.loads(run("get", "nodes", "-o", "json"))["items"]
    node_name = f"{args.context}-server-0"
    if [node["metadata"]["name"] for node in nodes] != [node_name]:
        raise SystemExit("Expected the disposable cluster's single k3d server node")
    # Creation fails if the namespace already exists. Never reuse an existing world.
    run("create", "namespace", NAMESPACE)
    run("create", "-f", FIXTURES / "world-reattachment-writer.yaml")
    run("rollout", "status", "statefulset/hold-probe", "-n", NAMESPACE, "--timeout=120s")
    original = get("statefulset", "hold-probe")
    uid = original["metadata"]["uid"]
    writer = get("pod", "hold-probe-0")
    claim = get("pvc", CLAIM)
    if claim["status"]["phase"] != "Bound" or claim["spec"]["storageClassName"] != "local-path":
        raise SystemExit("Expected a bound local-path test claim")
    claim_uid = claim["metadata"]["uid"]
    print(f"Ready writer {writer['metadata']['uid']} with PVC {claim_uid}", flush=True)

    manual = {
        "apiVersion": "v1", "kind": "Pod",
        "metadata": {"namespace": NAMESPACE, "name": "manual-probe"},
        "spec": {
            "containers": [{
                "name": "probe", "image": writer["spec"]["containers"][0]["image"],
                "volumeMounts": [{"name": "saved", "mountPath": "/saved"}],
            }],
            "volumes": [{"name": "saved", "persistentVolumeClaim": {"claimName": CLAIM}}],
        },
    }
    if denied(manual):
        raise SystemExit("Baseline unexpectedly held before policy installation")
    print("Baseline manual PVC dry run admitted", flush=True)
    run("create", "-f", FIXTURES / "world-reattachment-hold.yaml")
    deadline = time.monotonic() + 30
    while not denied(manual):
        if time.monotonic() >= deadline:
            raise SystemExit("Manual PVC dry run still admitted after policy installation")
        time.sleep(1)

    manual["metadata"]["annotations"] = {"astroneer-cluster.github.io/fenced": "true"}
    manual["spec"]["nodeName"] = node_name
    manual["spec"]["volumes"][0]["persistentVolumeClaim"]["readOnly"] = True
    if not denied(manual):
        raise SystemExit("Pinned Pod with a forged annotation bypassed the hold")
    manual["metadata"]["namespace"] = "default"
    if denied(manual):
        raise SystemExit("Unrelated namespace was held")
    manual["metadata"]["namespace"] = NAMESPACE
    template = {"spec": original["spec"]["volumeClaimTemplates"][0]["spec"]}
    manual["spec"]["volumes"] = [{"name": "saved", "ephemeral": {"volumeClaimTemplate": template}}]
    if not denied(manual):
        raise SystemExit("Generic ephemeral claim bypassed the hold")
    manual["spec"]["volumes"] = [{"name": "saved", "emptyDir": {}}]
    if denied(manual):
        raise SystemExit("Claim-free Pod was held")
    print("Manual, pinned, ephemeral, namespace and claim-free checks passed", flush=True)

    run("delete", "pod", "hold-probe-0", "-n", NAMESPACE, "--timeout=45s")
    deadline = time.monotonic() + 30
    while True:
        events = get("events", "--field-selector", f"involvedObject.uid={uid},reason=FailedCreate")
        if any(POLICY in e["message"] and DENIAL in e["message"] for e in events["items"]):
            break
        if time.monotonic() >= deadline:
            raise SystemExit("Missing matching StatefulSet FailedCreate event")
        time.sleep(1)
    current = get("statefulset", "hold-probe")
    if current["metadata"]["uid"] != uid or current["spec"]["replicas"] != 1:
        raise SystemExit("StatefulSet identity or desired replicas changed")
    retained = get("pvc", CLAIM)
    if retained["metadata"]["uid"] != claim_uid or retained["status"]["phase"] != "Bound":
        raise SystemExit("Original claim was replaced or unbound")
    if get("pods")["items"]:
        raise SystemExit("Unexpected Pod present after replacement denial")
    print(f"StatefulSet FailedCreate confirmed at replicas=1, no Pod, original PVC {claim_uid} bound")


if __name__ == "__main__":
    main()
