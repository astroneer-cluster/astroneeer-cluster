#!/usr/bin/env bash
# Only the host harness runs this on a disposable guest, from a clean git archive.
set -euo pipefail
[ -f /etc/astroneer-k3s-test ] || exit 1
cd /tmp/astro-source
export ASTROCTL_LANG=en
unset KUBECONFIG
tmp=$(mktemp -d)
live_playit=no
claims=(saved-base-0 saved-moon-0)
if [ "${2:-}" = playit ]; then
  read -r PLAYIT_KEY_1
  [[ $PLAYIT_KEY_1 =~ ^[0-9a-f]{64}$ ]] || exit 1
  live_playit=yes
  claims=(saved-base-0)
fi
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
if [ "$live_playit" = no ]; then
  [ "$(k -n astro-router get deployment playit-agent -o jsonpath='{.spec.replicas}')" = 0 ] ||
    { echo 'Synthetic site started a Playit agent' >&2; exit 1; }
fi

snapshot() {
  k -n astro-servers get pvc "${claims[@]}" -o jsonpath='{range .items[*]}{.metadata.uid} {.spec.volumeName} {.status.phase}{"\n"}{end}'
  sha256sum "$HOME"/.astroneer/pki/*.crt "$HOME"/.astroneer/setup/servers.env
}
snapshot > "$tmp/before"
[ "$(grep -c ' Bound$' "$tmp/before")" = "${#claims[@]}" ] || { echo 'Missing bound PVCs' >&2; exit 1; }
install
snapshot > "$tmp/after"
cmp "$tmp/before" "$tmp/after" || { echo 'PVCs, certificates or server settings changed' >&2; exit 1; }
echo 'PASS: installation, management access and rerun with retained PVCs and certificates.'
if [ "$live_playit" = yes ]; then
  astroctl start base --wait --timeout 1500
  first=$(k -n astro-servers get pod base-0 -o jsonpath='{.metadata.uid}')
  astroctl stop base --wait --timeout 240
  astroctl start base --wait --timeout 1500
  second=$(k -n astro-servers get pod base-0 -o jsonpath='{.metadata.uid}')
  [ -n "$second" ] && [ "$first" != "$second" ] || { echo 'Pod was not replaced' >&2; exit 1; }
  snapshot > "$tmp/after"
  cmp "$tmp/before" "$tmp/after" || { echo 'PVCs, certificates or server settings changed' >&2; exit 1; }
  echo 'PASS: Playit world restarted on a new Pod with the original PVC.'
  echo 'The game is running. Verify Steam entry and saved progress separately.'
  exit
fi
echo 'Synthetic Playit site only. No game, Steam join or external UDP test was run.'
