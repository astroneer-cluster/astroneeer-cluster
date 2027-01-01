#!/usr/bin/env bash
# Exercise a local Router binary with the real lab provider and synthetic Kubernetes.
set -euo pipefail
[[ $# = 1 && -x $1 && $EUID != 0 ]] || { echo 'Usage: bash test-router.sh /path/to/astro-router' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
router=$(realpath "$1")
lab=$(mktemp -d)
trap 'rm -rf -- "$lab"' EXIT
cd "$lab"
mkdir -p run/secrets/kubernetes.io/serviceaccount
printf '%s\n' '127.0.0.1 localhost kubernetes.default.svc factory-checker.astro-servers.svc astro-router-control.astro-router.svc' >hosts
# Only the new namespaces see these synthetic mounts and network settings.
sudo -n unshare -mn --propagation private bash -ec '
    ip link set lo up
    ip addr add 10.42.0.23/32 dev lo
    sysctl -qw net.ipv4.ip_unprivileged_port_start=443
    mount --bind "$PWD/hosts" /etc/hosts
    mount --bind "$PWD/run" /run
    exec runuser -u "$1" -- python3 -u "$2/test_router.py" "$3"
' bash "$(id -un)" "$here" "$router"
