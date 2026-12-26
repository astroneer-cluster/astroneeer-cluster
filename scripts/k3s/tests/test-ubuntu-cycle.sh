#!/usr/bin/env bash
# Install with ubuntu-setup.sh, remove everything with ubuntu-uninstall.sh and compare the system before and after.
# This changes the whole computer, so it runs only on the disposable virtual machines of GitHub Actions.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'Run this only in GitHub Actions. It installs and removes K3s.' >&2; exit 1; }
cd "$(dirname "$0")/../../.."
export ASTROCTL_LANG=en
unset KUBECONFIG
tmp=$(mktemp -d)
fail() { echo "FAIL: $*" >&2; exit 1; }
k() { sudo k3s kubectl --cache-dir=/run/k3s/kubectl "$@"; }

echo '== Programs that listen'
sudo ss -lntp
# Some virtual machines of GitHub send their own traffic through this port. K3s would take it over, so the installer refuses.
if sudo ss -lntpH 'sport = :443' | grep -q outbound-proxy; then
  echo '::warning title=Install and uninstall cycle skipped::The network proxy of this virtual machine uses port 443. Run the job again to get another one.'
  exit 0
fi

echo '== An Ubuntu without the Node.js and network files of the runner image'
sudo rm -rf /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/lib/node_modules /usr/local/include/node /usr/local/share/doc/node /usr/local/share/man/man1/node.1 /root/.npm /var/lib/cni
hash -r
# Names of everything where the installation writes, and the content of the files that it only edits.
snapshot() {
  sudo find /etc /opt /root /usr/local /var/lib /var/log -xdev \
    \( -path /var/lib/apt -o -path /var/lib/dpkg -o -path /var/lib/docker -o -path /var/lib/containerd -o -path /var/lib/waagent -o -path /var/log/journal \) -prune -o -print
  find "$HOME" -maxdepth 2 -not -path "$HOME/work*" -not -path "$HOME/actions-runner*" -not -path "$HOME/runners*"
  sudo find /etc/hosts /etc/fstab /etc/sysctl.conf /etc/systemd/system "$HOME/.bashrc" "$HOME/.profile" -type f -exec sha256sum {} +
  ls /sys/class/net
}
snapshot | sort > "$tmp/before"

echo '== Install'
PLAYIT_KEY_1=$(openssl rand -hex 32)
mkdir "$tmp/runs"
install() (  # changes for this run
  export TMPDIR=$tmp/runs
  export PLAYIT_KEY_1 API_HOST=astro.cycle.test SERVER_COUNT=2
  export SERVER_1_ID=base SERVER_1_NAME=Base SERVER_1_PASSWORD=secret SERVER_1_IP=192.0.2.55 SERVER_1_PORT=35769 SERVER_1_ORIGIN=10.43.0.77
  export SERVER_2_ID=moon SERVER_2_IP=192.0.2.55 SERVER_2_PORT=35770 SERVER_2_ORIGIN=10.43.0.77
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source scripts/k3s/ubuntu-setup.sh
  # No Playit account takes part, so its agent must never start.
  # shellcheck disable=SC2034
  PLAYIT_IMAGE=registry.invalid/playit-agent:none
  k() { [[ $* == *'rollout status deploy/playit-agent '* ]] || kubectl --context "$CTX" "$@"; }
  # The package on npm is tested when it has the content of this checkout. Before a release the checkout takes its place.
  eval "published_$(declare -f install_astroctl)"
  install_astroctl() {
    if [ -x /usr/local/bin/astroctl ]; then return; fi
    local package=$tmp/mirolab-astroctl-$ASTROCTL_VERSION.tgz
    export npm_config_cache="$tmp/npm"
    npm ci --ignore-scripts --no-fund --no-audit --loglevel=error
    npm run build
    npm pack --ignore-scripts --pack-destination "$tmp"
    unset npm_config_cache
    if curl -fsS -o "$tmp/npm.tgz" "https://registry.npmjs.org/@mirolab/astroctl/-/astroctl-$ASTROCTL_VERSION.tgz" &&
      [ "$(tar -xzOf "$tmp/npm.tgz" | sha256sum)" = "$(tar -xzOf "$package" | sha256sum)" ]; then
      echo "Installing astroctl $ASTROCTL_VERSION from npm."
      published_install_astroctl
    else
      echo 'npm does not have this astroctl. Installing the package of this checkout.'
      sudo env PATH="$PATH" npm install -g "$package" --no-fund --no-audit --loglevel=error
    fi
  }
  eval "${1:-}"
  main --yes --no-start
)
install
[ -d "$HOME/.astroneer/pki" ] && [ -x /usr/local/bin/astroctl ] && grep -q 'astro.cycle.test' /etc/hosts || fail 'the installation is incomplete'
[ "$(k -n astro-servers get pvc -o name | wc -l)" = 2 ] || fail 'the worlds are missing'
[ "$(ls "$HOME/.astroneer/storage" | sed 's/.*_saved-//' | sort | xargs)" = 'base-0 moon-0' ] || fail 'the worlds are not in ~/.astroneer/storage'

(cd "$HOME/.astroneer" && sha256sum --check --quiet .agents/astroctl.sha256 && [ -s .claude/skills/astroneer-monitor/SKILL.md ] && [ -s .agents/skills/astroneer-manage/SKILL.md ]) ||
  fail 'the files for coding agents are missing'

only_answers() { [ "$(ls "$HOME/.astroneer/setup" | paste -sd' ')" = "$1" ] && [ -z "$(find "$tmp/runs" -name 'tmp.*')" ] || fail "working files are left: $(ls "$HOME/.astroneer/setup" "$tmp/runs")"; }
only_answers 'apply.log servers.env'

echo '== A run that fails, and the same command again'
echo mine > "$HOME/.astroneer/setup/notes"
state() {
  (cd "$HOME/.astroneer"; sha256sum setup/servers.env setup/notes pki/*; sudo find storage -name AstroServerSettings.ini -exec sha256sum {} + | sort)
  for namespace in astro-servers astro-router; do
    k -n $namespace get pvc,secret -o jsonpath='{range .items[*]}{.kind} {.metadata.name} {.metadata.uid} {.data}{"\n"}{end}' | sha256sum
    k -n $namespace get service -o jsonpath='{range .items[*]}{.metadata.name} {.spec.clusterIP} {.spec.ports[*].port}{"\n"}{end}'
  done
}
state > "$tmp/state"
# IDs and ports come from the last run now, although Playit lists the tunnels in another order.
again='unset SERVER_COUNT SERVER_{1,2}_{ID,IP,PORT,ORIGIN}
  list_tunnels() { printf "192.0.2.55 %s 10.43.0.77 %s\n" 35770 35770 35769 35769; }'
# Not in a condition, where bash ignores set -e.
set +e; install "$again; login() { false; }"; status=$?; set -e
[ "$status" != 0 ] && [ -s "$HOME/.astroneer/setup/failed-run/apply.json" ] || fail 'a failed run does not keep its working files'
install "$again"
only_answers 'apply.log notes servers.env'
state | diff "$tmp/state" - || fail 'another run changes the worlds, certificates, IDs or ports'

echo '== Renew certificates that have ended while a game runs'
image=$(sed -n 's/^NODE_IMAGE=//p' scripts/k3s/ubuntu-setup.sh)
# A small program takes the place of the game, because nothing downloads it here. The checker beside it is the real one.
program='process.on("SIGTERM", () => process.exit()); setInterval(() => {}, 1000)'
k -n astro-servers patch statefulset base --type=strategic -p "$(jq -n --arg image "$image" --arg program "$program" \
  '{spec: {replicas: 1, template: {spec: {containers: [{name: "game", image: $image, command: ["node", "-e", $program], args: [], lifecycle: null}]}}}}')"
k -n astro-servers rollout status statefulset/base --timeout=180s
containers() { k -n astro-servers get pod base-0 -o jsonpath="{.metadata.uid} {.status.containerStatuses[?(@.name==\"$1\")].containerID} {.status.containerStatuses[?(@.name==\"$1\")].restartCount}"; }
game=$(containers game) checker=$(containers checker)
control=$(k -n astro-router get pods -l app.kubernetes.io/name=astro-router-control -o jsonpath='{.items[*].metadata.uid}')
served() { openssl s_client -connect "$1" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout -enddate -checkend $((390 * 86400)); }  # address name
checker_address() { k -n astro-servers get service base-checker -o jsonpath='{.spec.clusterIP}:8443'; }
# Everything ends now, in the files and in the cluster. The functions of the installer keep the keys, as time would.
(
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source scripts/k3s/ubuntu-setup.sh
  export KUBECONFIG=$HOME/.kube/config
  API_HOST=astro.cycle.test SERVERS=(base moon) PLAYIT_KEY_2='' LEAF_DAYS=0 CA_DAYS=1 RUNNING='base '
  openssl() { [ "$1" = verify ] || command openssl "$@"; }
  cd "$PKI"
  for name in "${AUTHORITIES[@]}"; do authority "$name"; done
  while read -r name ca usage dns; do leaf "$name" "$ca" "$usage" "$dns"; done < <(leaves "$API_HOST" "${SERVERS[@]}")
  sleep 1
  create_secrets; restart_services; restart_checkers
  k -n astro-router rollout status deployment/astro-api --timeout=120s
  k -n astro-router rollout status deployment/astro-router-control --timeout=120s
)
if served "$(checker_address)" base-checker.astro-servers.svc; then fail 'the checker still has a valid certificate'; fi
if astroctl list; then fail 'astroctl accepts a certificate that has ended'; fi
[ "$(containers game)" = "$game" ] && [ "$(containers checker)" != "$checker" ] || fail 'the preparation of the test is wrong'
tokens=$(cat "$HOME"/.astroneer/pki/*.{key,token} | sha256sum)
checker=$(containers checker)
install "$again" | tee "$tmp/log"
grep -q 'Renewing certificates that end within' "$tmp/log" || fail 'the renewal is not reported'
served "$(checker_address)" base-checker.astro-servers.svc || fail 'the checker serves the old certificate'
served 127.0.0.1:443 astro.cycle.test || fail 'the API is served with the old certificate'
[ "$(containers game)" = "$game" ] || fail 'the renewal restarted the game'
[ "$(containers checker)" != "$checker" ] || fail 'the checker was not restarted'
[ "$(k -n astro-router get pods -l app.kubernetes.io/name=astro-router-control -o jsonpath='{.items[*].metadata.uid}')" != "$control" ] || fail 'the controller was not restarted'
[ "$(cat "$HOME"/.astroneer/pki/*.{key,token} | sha256sum)" = "$tokens" ] || fail 'the renewal changed keys or tokens'
astroctl list
astroctl status base
checker=$(containers checker)
state > "$tmp/state"
install "$again" > "$tmp/log"
state | diff "$tmp/state" - || fail 'a run with new certificates changes something'
[ "$(containers game) $(containers checker)" = "$game $checker" ] || fail 'a run without a renewal restarts the server'

echo '== A running game that saves when it stops'
k apply -f - <<YAML
apiVersion: apps/v1
kind: StatefulSet
metadata: {name: late, namespace: astro-servers}
spec:
  serviceName: late
  selector: {matchLabels: {app: late}}
  template:
    metadata: {labels: {app: late}}
    spec:
      containers:
        - name: game
          image: $image
          command: [node, -e, "process.on('SIGTERM', () => setTimeout(() => { require('fs').writeFileSync('/storage/last.savegame', 'saved on exit'); process.exit() }, 3000)); setInterval(() => {}, 1000)"]
          volumeMounts: [{name: saved, mountPath: /storage}]
  volumeClaimTemplates:
    - metadata: {name: saved}
      spec: {accessModes: [ReadWriteOnce], storageClassName: local-path, resources: {requests: {storage: 1Gi}}}
YAML
k -n astro-servers rollout status statefulset/late --timeout=120s

uninstall() { bash -s -- --yes < scripts/k3s/ubuntu-uninstall.sh; }

echo '== Refuse while K3s has programs of others'
k create namespace shop
k -n shop create deployment web --image="$image" --replicas=0
out=$(uninstall 2>&1) && fail 'a cluster with other programs was removed'
[[ $out == *'namespaces: shop.'*'Nothing was deleted.'* ]] || fail "wrong refusal: $out"
k delete namespace shop --timeout=60s
[ "$(k -n astro-servers get statefulset late -o jsonpath='{.status.readyReplicas}')" = 1 ] || fail 'the refusal stopped a game'

echo '== Remove'
REMOVE_NODE=yes uninstall 2>&1 | tee "$tmp/log"
if grep 'The command on line' "$tmp/log"; then fail 'the removal reports an error'; fi
file=$(find "$HOME/.astroneer/backup" -name 'worlds-*.tar.gz')
[ "$(stat -c '%a %U' "$file")" = "600 $(id -un)" ] || fail 'the backup is not private'
tar -tzf "$file"
tar -xzOf "$file" --wildcards '*_astro-servers_saved-late-0/last.savegame' | grep -qx 'saved on exit' || fail 'the last save is not in the backup'
tar -xzOf "$file" --wildcards '*_astro-servers_saved-base-0/world/Config/WindowsServer/AstroServerSettings.ini' | grep -q '^ServerName=Base' || fail 'the settings are not in the backup'
[ "$(ls -A "$HOME/.astroneer")" = backup ] || fail 'more than the backup is left in ~/.astroneer'
rm -r "$HOME/.astroneer"
hash -r
if pgrep -af '^/usr/local/bin/k3s|^k3s |/var/lib/rancher/k3s/data|-namespace k8s\.io'; then fail 'processes of K3s are left'; fi
if sudo iptables-save | grep -E 'KUBE-|CNI-|flannel'; then fail 'firewall rules of K3s are left'; fi
if grep -E '/k3s|/kubelet' /proc/mounts; then fail 'mounts of K3s are left'; fi

echo '== Compare with the time before the installation'
snapshot | sort > "$tmp/after"
diff "$tmp/before" "$tmp/after" > "$tmp/diff" || true
cat "$tmp/diff"
[ ! -s "$tmp/diff" ] || fail 'the system differs from before the installation'

echo '== Run it again'
out=$(uninstall 2>&1) || fail "a second run fails: $out"
[[ $out == *'Nothing of the installation was found.'* ]] || fail "a second run finds something: $out"
echo 'Install and uninstall cycle passed.'
