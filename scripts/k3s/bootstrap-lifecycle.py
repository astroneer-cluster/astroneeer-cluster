"""Create the initial router state once per static server, preserving later writes."""

import argparse
import json
import subprocess
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("A test or deployment context is required")
    kubectl = ["kubectl", "--context", args.context, "--namespace", "astro-router"]
    registry_path = Path(__file__).resolve().parents[2] / "deploy/k3s/base/management/registry.json"
    for registration in json.loads(registry_path.read_text())["servers"]:
        server = registration["server_id"]
        name = f"astro-router-state-{server}"
        existing = subprocess.check_output(
            [*kubectl, "get", "configmap", name, "--ignore-not-found", "-o", "json"],
            text=True,
        )
        if existing:
            state = json.loads(json.loads(existing)["data"]["state.json"])
            if state.get("server_id") != server:
                raise SystemExit(f"Unexpected registration in {name}. Check its ownership.")
            print(f"Preserving {name}")
            continue
        initial = {"server_id": server, "intent": "automatic", "operations": []}
        subprocess.run(
            [*kubectl, "create", "configmap", name, f"--from-literal=state.json={json.dumps(initial)}"],
            check=True,
        )


if __name__ == "__main__":
    main()
