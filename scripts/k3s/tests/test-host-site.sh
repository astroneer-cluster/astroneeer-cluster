#!/usr/bin/env bash
# Only the host harness runs this on a disposable guest, from a clean git archive.
set -euo pipefail
[ -f /etc/astroneer-k3s-test ] && [ "$PWD" = /tmp/astro-source ] || exit 1
export ASTROCTL_LANG=en
unset KUBECONFIG
tmp=$(mktemp -d)
# shellcheck source=scripts/k3s/tests/ubuntu-test-site.sh
source scripts/k3s/tests/ubuntu-test-site.sh

k() { sudo k3s kubectl --cache-dir=/run/k3s/kubectl "$@"; }
install
[ "$(node -p process.arch)" = "$1" ] || { echo 'Wrong Node.js architecture' >&2; exit 1; }
expected=amd64
if [ "$1" = arm64 ]; then expected=arm64; fi
[ "$(k get nodes -o jsonpath='{.items[*].status.nodeInfo.architecture}')" = "$expected" ] ||
  { echo 'Wrong K3s node architecture' >&2; exit 1; }
k get nodes -o wide
k -n astro-servers get statefulsets -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'
astroctl list

snapshot() {
  k -n astro-servers get pvc saved-base-0 saved-moon-0 -o jsonpath='{range .items[*]}{.metadata.uid} {.spec.volumeName} {.status.phase}{"\n"}{end}'
  sha256sum "$HOME"/.astroneer/pki/*.crt "$HOME"/.astroneer/setup/servers.env
}
snapshot > "$tmp/before"
[ "$(grep -c ' Bound$' "$tmp/before")" = 2 ] || { echo 'Missing bound PVCs' >&2; exit 1; }
install
snapshot > "$tmp/after"
cmp "$tmp/before" "$tmp/after" || { echo 'PVCs, certificates or server settings changed' >&2; exit 1; }
echo 'PASS: installation, management access and rerun with retained PVCs and certificates.'
echo 'Synthetic Playit site only. No game, Steam join or external UDP test was run.'
