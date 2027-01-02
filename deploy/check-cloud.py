"""Check a fresh two-server overlay locally. Never contact a Kubernetes API."""

import argparse
import ipaddress
import json
import re
import subprocess
import sys

import yaml


def validate(resources, provider):
    errors = []

    def require(condition, message):
        if not condition:
            errors.append(message)

    def get(kind, namespace, name):
        return resources[kind, namespace, name]["spec"]

    router = "astro-router"
    games = "astro-servers"
    for (kind, _, name), resource in resources.items():
        if kind not in ("Deployment", "StatefulSet"):
            continue
        pod = resource["spec"]["template"]["spec"]
        require(not pod.get("hostNetwork"), f"{name}: remove hostNetwork")
        for container in pod.get("initContainers", []) + pod["containers"]:
            image = container["image"]
            require(re.search(r"@sha256:[0-9a-f]{64}$", image), f"{name}: pin {image} by digest")
            require(not any(p.get("hostPort") for p in container.get("ports", [])),
                    f"{name}: remove hostPort")

    api = resources["Ingress", router, "astro-api"]
    ingress = api["spec"]
    if provider == "gke":
        annotations = api["metadata"].get("annotations", {})
        require(annotations.get("kubernetes.io/ingress.class") == "gce",
                "astro-api: set the GKE ingress class annotation")
    else:
        require(ingress.get("ingressClassName") == "alb", "astro-api: select the ALB ingress class")
    require(all(rule.get("host") != "astro.example.test" for rule in ingress["rules"]),
            "astro-api: replace the example hostname")

    relay = get("Deployment", router, "astro-router-relay")["template"]["spec"]
    relay_container = next(c for c in relay["containers"] if c["name"] == "relay")
    ports = {p["name"]: p["containerPort"] for p in relay_container["ports"]
             if p.get("protocol") == "UDP"}
    registry_name = next(v["configMap"]["name"] for v in relay["volumes"] if v["name"] == "registry")
    registry = resources["ConfigMap", router, registry_name]["data"]["registry.json"]
    routes = {r["server_id"]: r for r in json.loads(registry)["servers"]}
    addresses = set()
    allocations = set()
    for name, listener in (("factory", 18777), ("second", 18778)):
        stateful = get("StatefulSet", games, name)
        require(stateful.get("replicas") == 0, f"{name}: fresh install must start at zero replicas")
        retention = stateful["persistentVolumeClaimRetentionPolicy"]
        require(retention["whenDeleted"] == retention["whenScaled"] == "Retain",
                f"{name}: retain the claim on deletion and scale-down")
        claim = stateful["volumeClaimTemplates"][0]["spec"]
        storage, mode = ("standard-rwo", "ReadWriteOnce") if provider == "gke" else ("astro-efs", "ReadWriteMany")
        require(claim.get("storageClassName") == storage, f"{name}: expected {storage}")
        require(claim.get("accessModes") == [mode], f"{name}: expected {mode}")
        game = next(c for c in stateful["template"]["spec"]["containers"] if c["name"] == "game")
        require(game["image"].startswith("ghcr.io/astroneer-cluster/astroneer-game-server@"),
                f"{name}: use the project game image")
        env = {v["name"]: v.get("value") for v in game.get("env", [])}
        address, port = routes[name]["endpoint"].split(":")
        ip = ipaddress.IPv4Address(address)
        require(ip.is_global and not ip.is_multicast and ip not in addresses,
                f"{name}: use a distinct public IPv4")
        addresses.add(ip)
        require(port == "8777" and env.get("ASTRO_PUBLIC_IP") == address
                and env.get("ASTRO_PORT") == port, f"{name}: align game and registry endpoints")
        service = get("Service", router, name + "-relay")
        require(service["type"] == "LoadBalancer", f"{name}: expose the relay through a load balancer")
        require(any(p.get("protocol") == "UDP" and p["port"] == 8777 and p["targetPort"] == name
                    for p in service["ports"]) and ports[name] == routes[name]["listener_port"] == listener,
                f"{name}: expected UDP 8777 to listener {listener}")
        if provider == "gke":
            require(service.get("loadBalancerIP") == address and service.get("externalTrafficPolicy") == "Local",
                    f"{name}: set the registered loadBalancerIP and Local traffic policy")
        else:
            annotations = resources["Service", router, name + "-relay"]["metadata"].get("annotations", {})
            require(annotations.get("service.beta.kubernetes.io/aws-load-balancer-nlb-target-type") == "ip",
                    f"{name}: use NLB IP targets")
            allocation = annotations.get("service.beta.kubernetes.io/aws-load-balancer-eip-allocations", "")
            require(re.fullmatch(r"eipalloc-[0-9a-f]+", allocation) and allocation not in allocations,
                    f"{name}: specify a distinct Elastic IP allocation for the single-subnet NLB")
            allocations.add(allocation)
            require(annotations.get("service.beta.kubernetes.io/aws-load-balancer-healthcheck-port"),
                    f"{name}: specify a non-UDP NLB health check port")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("provider", choices=["gke", "eks"])
    parser.add_argument("overlay")
    args = parser.parse_args()
    try:
        rendered = subprocess.check_output(["kubectl", "kustomize", args.overlay])
        resources = {}
        for resource in yaml.safe_load_all(rendered):
            if not resource:
                continue
            meta = resource["metadata"]
            key = resource["kind"], meta.get("namespace"), meta["name"]
            if key in resources:
                raise ValueError(f"duplicate resource: {key}")
            resources[key] = resource
        errors = validate(resources, args.provider)
    except (OSError, subprocess.CalledProcessError, yaml.YAMLError, ValueError, KeyError,
            TypeError, IndexError, StopIteration) as error:
        sys.exit(f"Cannot check overlay: {error}")
    if errors:
        sys.exit("\n".join(errors))
    print("Local overlay checks passed. Verify provider resources and live traffic separately.")


if __name__ == "__main__":
    main()
