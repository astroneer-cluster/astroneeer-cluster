"""Validate the approved Direct v1 or Playit v2 pool and seed reservations and slot state once."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] /
                       "deploy/k3s/base/provisioning"))
import inventory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--registry", required=True, type=Path)
    parser.add_argument("--apply", action="store_true", help="commit changes with writers quiesced")
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("explicit context required")
    kubectl = ["kubectl", "--context", args.context]

    def read(namespace, name):
        data = subprocess.check_output([*kubectl, "-n", namespace, "get", "configmap",
                                        name, "--ignore-not-found", "-o", "json"])
        if data.strip():
            obj = json.loads(data)
            inventory.require(not obj["metadata"].get("deletionTimestamp"))
            return obj

    def save(namespace, name, key, value, obj=None):
        operation = "replace" if obj else "create"
        obj = obj or dict(apiVersion="v1", kind="ConfigMap", data={},
                          metadata=dict(name=name, namespace=namespace))
        obj["data"][key] = json.dumps(value, separators=(",", ":"))
        print(f"{namespace}/{name} {operation}")
        if args.apply:
            subprocess.run([*kubectl, operation, "-f", "-"], input=json.dumps(obj).encode(), check=True)
            confirmed = read(namespace, name)
            inventory.require(inventory.parse(confirmed["data"][key]) == value)

    cm = read("astro-servers", inventory.INVENTORY)
    live = inventory.parse(cm["data"]["reservations.json"]) if cm else None
    desired = inventory.parse(args.inventory.read_text())
    registry = inventory.parse(args.registry.read_text())
    merged = inventory.merge(live, desired, registry)
    for slot in merged["slots"]:
        if slot.get("ingress") == "direct" or slot.get("owner", {}).get("kind") == "legacy":
            continue
        name = "astro-router-slot-state-" + slot["id"]
        state = read("astro-router", name)
        if state:
            record = inventory.parse(state["data"]["state.json"])
            inventory.require(isinstance(record, dict))
            inventory.require(not record or "owner" in slot)
            print(f"Preserving {name}")
        else:
            inventory.require("owner" not in slot)
            save("astro-router", name, "state.json", {})
    if live != merged:
        save("astro-servers", inventory.INVENTORY, "reservations.json", merged, cm)
    print("Inventory checked. Existing bindings retained.")


if __name__ == "__main__":
    main()
