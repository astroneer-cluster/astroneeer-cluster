"""Render the static Rust game pair locally without contacting a cluster."""

import argparse
import json
import re
import subprocess
import sys
from ipaddress import IPv4Address
from pathlib import Path

import yaml


DEPLOY = Path(__file__).resolve().parents[2] / "deploy/k3s"
IMAGE = "ghcr.io/astroneer-cluster/astro-game-server"


def static_endpoints():
    registry = json.loads((DEPLOY / "base/management/registry.json").read_text())
    endpoints = {}
    for server in registry["servers"]:
        name = server["server_id"]
        endpoint = server["endpoint"]
        if not isinstance(endpoint, str):
            raise ValueError(f"{name} requires an IPv4:port endpoint")
        host, port = endpoint.split(":")
        address = IPv4Address(host)
        if address.is_unspecified or address.is_multicast or host == "255.255.255.255":
            raise ValueError(f"{name} requires a unicast address")
        if name in endpoints or (host, port) in endpoints.values():
            raise ValueError("duplicate server or endpoint")
        endpoints[name] = (host, port)
    if set(endpoints) != {"factory", "second"}:
        raise ValueError("expected the static factory and second registrations")
    return endpoints


def configure_world(workload, image, host, port):
    pod = workload["template"]["spec"]
    game, = [c for c in pod["containers"] if c["name"] == "game"]
    if game["ports"] != [dict(name="game", containerPort=8777, protocol="UDP")] or port != "8777":
        raise ValueError("expected the static game endpoint on 8777/UDP")
    if workload["replicas"] != 0 or "command" in game or "args" in game:
        raise ValueError("expected a stopped static workload with image defaults")

    game["image"] = image
    del game["lifecycle"]["preStop"]
    if not game["lifecycle"]:
        del game["lifecycle"]
    for items in (pod["volumes"], game["volumeMounts"]):
        hook, = [v for v in items if v["name"] == "game-stop"]
        items.remove(hook)
    pod["initContainers"].append({
        "name": "configure-game",
        "image": image,
        "command": ["/usr/local/bin/astro-game-launcher"],
        "args": ["configure", "--config-dir", "/saved/Config/WindowsServer",
                 "--public-ip", host, "--public-port", port, "--initialize-rcon"],
        "securityContext": {
            "runAsUser": 1000, "runAsGroup": 1000, "runAsNonRoot": True,
            "readOnlyRootFilesystem": True, "allowPrivilegeEscalation": False,
            "capabilities": {"drop": ["ALL"]},
        },
        "volumeMounts": [{"name": "saved", "mountPath": "/saved", "subPath": "world"}],
    })


def render(profile, image):
    endpoints = static_endpoints()
    source = subprocess.check_output(["kubectl", "kustomize", DEPLOY / "overlays" / profile])
    resources = list(yaml.safe_load_all(source))
    hook, = [obj for obj in resources if obj["kind"] == "ConfigMap"
             and obj["metadata"]["name"].startswith("astro-game-stop-")]
    resources.remove(hook)
    for obj in resources:
        if obj["kind"] == "StatefulSet":
            configure_world(obj["spec"], image, *endpoints.pop(obj["metadata"]["name"]))
    if endpoints:
        raise ValueError("missing static game workload")
    return yaml.safe_dump_all(resources, sort_keys=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=["single-node", "multi-node"])
    parser.add_argument("--digest", required=True, help=f"immutable sha256 digest of {IMAGE}")
    args = parser.parse_args()
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", args.digest):
        parser.error("expected sha256: followed by 64 lowercase hex digits")
    try:
        sys.stdout.write(render(args.profile, f"{IMAGE}@{args.digest}"))
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError, yaml.YAMLError) as error:
        parser.exit(1, f"Cannot render the Rust candidate: {error}\n")


if __name__ == "__main__":
    main()
