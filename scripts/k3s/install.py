"""Stage the Astroneer K3s deployment in a configurable installation home."""

import argparse
import errno
import ipaddress
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path


SOURCE = Path(__file__).resolve().parents[2]
BUNDLE_DIRECTORIES = (Path("deploy/k3s"), Path("docs"), Path("scripts/k3s"))
SITE = Path("deploy/k3s/overlays/site")
REGISTRY = Path("deploy/k3s/base/management/registry.json")
PRIVATE_NETWORKS = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
EXAMPLE_NETWORKS = ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24")
REQUIRED_FILES = (
    Path("deploy/k3s/overlays/single-node/kustomization.yaml"),
    Path("docs/SPEC.md"),
    Path("scripts/k3s/install.py"),
)


def choose_home(override):
    if override is not None:
        return Path(override).expanduser().resolve()
    configured = os.environ.get("ASTRONEER_HOME")
    if configured and configured.strip():
        return Path(configured).expanduser().resolve()

    default = Path.home() / ".astroneer"
    if sys.stdin.isatty():
        try:
            answer = input(f"Installation home [{default}]: ")
        except EOFError:
            answer = ""
        if answer.strip():
            return Path(answer).expanduser().resolve()
    return default.resolve()


def choose_site(args):
    values = (args.public_ip, args.public_port, args.origin_ip)
    if args.ingress != "playit":
        if any(value is not None for value in values):
            raise ValueError("tunnel settings require --ingress playit")
        return None
    if not all(values):
        raise ValueError("playit requires --public-ip, --public-port and --origin-ip")
    public = ipaddress.IPv4Address(args.public_ip)
    origin = ipaddress.IPv4Address(args.origin_ip)
    example = any(public in ipaddress.IPv4Network(n) for n in EXAMPLE_NETWORKS)
    if not example and (not public.is_global or public.is_multicast):
        raise ValueError("--public-ip must be a public unicast IPv4 or a documentation address")
    if not any(origin in ipaddress.IPv4Network(n) for n in PRIVATE_NETWORKS):
        raise ValueError("--origin-ip must be a private IPv4 in the K3s Service range")
    port = int(args.public_port)
    if not 1 <= port <= 65535 or str(port) != args.public_port:
        raise ValueError("--public-port must be a decimal UDP port from 1 to 65535")
    site = {"publicIp": str(public), "publicPort": port, "originIp": str(origin)}
    site_registry(site)
    return site


def site_registry(site):
    registry = json.loads((SOURCE / REGISTRY).read_text())
    endpoint = f"{site['publicIp']}:{site['publicPort']}"
    for server in registry["servers"]:
        if server["server_id"] == "factory":
            server["endpoint"] = endpoint
        elif server["endpoint"] == endpoint:
            raise ValueError("public endpoint conflicts with another static route")

    return registry


def stage_site(bundle, site):
    directory = bundle / SITE
    directory.mkdir()
    (directory / "settings.json").write_text(json.dumps(site, indent=2) + "\n")
    (directory / "registry.json").write_text(json.dumps(site_registry(site), indent=2) + "\n")
    (directory / "kustomization.yaml").write_text(f"""apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../single-node-playit
configMapGenerator:
  - name: astro-router-registry
    namespace: astro-router
    behavior: merge
    files:
      - registry.json
patches:
  - patch: |-
      apiVersion: v1
      kind: Service
      metadata:
        name: factory-relay
        namespace: astro-router
      spec:
        clusterIP: {site['originIp']}
  - patch: |-
      apiVersion: apps/v1
      kind: StatefulSet
      metadata:
        name: factory
        namespace: astro-servers
      spec:
        template:
          spec:
            containers:
              - name: game
                ports:
                  - $patch: replace
                  - name: game
                    protocol: UDP
                    containerPort: {site['publicPort']}
""")


def existing_bundle(path, site):
    if not path.exists() and not path.is_symlink():
        return False
    if path.is_symlink() or not all((path / file).is_file() for file in REQUIRED_FILES):
        raise ValueError(f"{path} already exists and is not an Astroneer installation")
    directory = path / SITE
    if directory.exists() or directory.is_symlink():
        if site is None or directory.is_symlink() or not (directory / "kustomization.yaml").is_file():
            raise ValueError("existing site configuration conflicts with this installation")
        if json.loads((directory / "settings.json").read_text()) != site:
            raise ValueError("existing Playit settings differ, use a fresh installation home")
    elif site is not None:
        raise ValueError("existing direct installation, use a fresh installation home for Playit")
    return True


def exclude_generated_site(directory, names):
    if Path(directory) == SOURCE / SITE.parent:
        return {SITE.name}
    return set()


def install(install_home, site=None):
    for relative in BUNDLE_DIRECTORIES:
        if install_home.is_relative_to((SOURCE / relative).resolve()):
            raise ValueError("installation home must be outside the files being copied")

    install_home.mkdir(mode=0o700, parents=True, exist_ok=True)
    destination = install_home / "cluster"
    if existing_bundle(destination, site):
        return destination, False

    with tempfile.TemporaryDirectory(prefix=".install-", dir=install_home) as temporary:
        bundle = Path(temporary) / "cluster"
        bundle.mkdir(mode=0o700)
        for relative in BUNDLE_DIRECTORIES:
            shutil.copytree(SOURCE / relative, bundle / relative, symlinks=True, ignore=exclude_generated_site)
        if site is not None:
            stage_site(bundle, site)
        try:
            bundle.rename(destination)
        except OSError as error:
            if error.errno in (errno.EEXIST, errno.ENOTEMPTY) and existing_bundle(destination, site):
                return destination, False
            raise
    return destination, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", metavar="PATH", help="installation home (default: ~/.astroneer)")
    parser.add_argument("--ingress", choices=("direct", "playit"), default="direct")
    parser.add_argument("--public-ip", help="Playit tunnel IPv4")
    parser.add_argument("--public-port", help="Playit public UDP port")
    parser.add_argument("--origin-ip", help="reserved factory-relay ClusterIP")
    args = parser.parse_args()
    if args.home is not None and not args.home.strip():
        parser.error("--home requires a nonempty path")
    os.umask(0o077)
    try:
        site = choose_site(args)
        destination, created = install(choose_home(args.home), site)
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"Astroneer installation failed: {error}\n")

    print(f"Installation home: {destination.parent}")
    print(f"{'Staged deployment files' if created else 'Preserved existing deployment files'}: {destination}")
    if site is not None:
        print(f"Playit site overlay: {destination / SITE}")
        print(f"Read before applying: {destination / 'docs/playit-pilot.md'}")


if __name__ == "__main__":
    main()
