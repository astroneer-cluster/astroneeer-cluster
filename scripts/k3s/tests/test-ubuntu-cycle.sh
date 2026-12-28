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
# Another storage has to be there first. The run stops after K3s is up, and the same command goes on.
set +e; install 'STORAGE_CLASS=second' 2>&1 | tee "$tmp/log"; status=${PIPESTATUS[0]}; set -e
[ "$status" != 0 ] && grep -q 'has no storage class second' "$tmp/log" || fail 'a missing storage class does not stop the installation'
[ -z "$(k get namespaces -o name | grep astro)" ] || fail 'something was deployed without the storage'
k get storageclass local-path -o json | jq '{apiVersion, kind, provisioner, reclaimPolicy, volumeBindingMode, metadata: {name: "second"}}' | k apply -f -
install 'STORAGE_CLASS=second'
[ "$(k -n astro-servers get pvc,statefulset -o jsonpath='{.items[*].spec.storageClassName} {.items[*].spec.volumeClaimTemplates[0].spec.storageClassName}')" = 'second second second second' ] || fail 'the worlds are in another storage'
[ -d "$HOME/.astroneer/pki" ] && [ -x /usr/local/bin/astroctl ] && grep -q 'astro.cycle.test' /etc/hosts || fail 'the installation is incomplete'
[ "$(k -n astro-servers get pvc -o name | wc -l)" = 2 ] || fail 'the worlds are missing'
[ "$(ls "$HOME/.astroneer/storage" | sed 's/.*_saved-//' | sort | xargs)" = 'base-0 moon-0' ] || fail 'the worlds are not in ~/.astroneer/storage'

(cd "$HOME/.astroneer" && sha256sum --check --quiet .agents/astroctl.sha256 && [ -s .claude/skills/astroneer-monitor/SKILL.md ] && [ -s .agents/skills/astroneer-setup/SKILL.md ]) ||
  fail 'the files for coding assistants are missing'

only_answers() { [ "$(ls "$HOME/.astroneer/setup" | paste -sd' ')" = "$1" ] && [ -z "$(find "$tmp/runs" -name 'tmp.*')" ] || fail "working files are left: $(ls "$HOME/.astroneer/setup" "$tmp/runs")"; }
only_answers 'apply.log network.env servers.env'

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
only_answers 'apply.log network.env notes servers.env'
state | diff "$tmp/state" - || fail 'another run changes the worlds, certificates, IDs or ports'

echo '== Renew certificates that have ended while a game runs'
image=$(sed -n 's/^NODE_IMAGE=//p' scripts/k3s/ubuntu-setup.sh)
# A small program takes the place of the game, because nothing downloads it here. The checker beside it is the real one.
# It answers every datagram with the address that it sees, so a player who gets a new connection is noticed.
program='const s = require("dgram").createSocket("udp4"); s.on("message", (m, r) => s.send(`${process.pid} ${r.address}:${r.port}`, r.port, r.address)); s.bind(35769); process.on("SIGTERM", () => process.exit())'
k -n astro-servers patch statefulset base --type=strategic -p "$(jq -n --arg image "$image" --arg program "$program" \
  '{spec: {replicas: 1, template: {spec: {containers: [{name: "game", image: $image, command: ["node", "-e", $program], args: [], lifecycle: null}]}}}}')"
k -n astro-servers rollout status statefulset/base --timeout=180s
containers() { k -n astro-servers get pod base-0 -o jsonpath="{.metadata.uid} {.status.containerStatuses[?(@.name==\"$1\")].containerID} {.status.containerStatuses[?(@.name==\"$1\")].restartCount}"; }
game=$(containers game) checker=$(containers checker)
restarted_at() { k -n astro-router get deployment "$1" -o jsonpath='{.spec.template.metadata.annotations.kubectl\.kubernetes\.io/restartedAt}'; }
# The checker wants a certificate from its caller, so s_client reports an error after it got the one of the checker.
serves() {  # address file dns-name
  local got; got=$({ openssl s_client -connect "$1" -servername "$3" </dev/null 2>/dev/null || true; } | openssl x509 -noout -fingerprint -sha256)
  echo "$1 serves $got"
  [ "$got" = "$(openssl x509 -noout -fingerprint -sha256 -in "$HOME/.astroneer/pki/$2.crt")" ]
}
checker_address=$(k -n astro-servers get service base-checker -o jsonpath='{.spec.clusterIP}:8443')
kubectl_works() { kubectl --kubeconfig "$HOME/.kube/config" --context "$(kubectl config --kubeconfig "$HOME/.kube/config" current-context)" get nodes; }
# Everything ends now, in the files, in the cluster and in the kubeconfig. The functions of the installer keep the keys, as time would.
(
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source scripts/k3s/ubuntu-setup.sh
  export KUBECONFIG=$HOME/.kube/config
  # shellcheck disable=SC2034
  API_HOST=astro.cycle.test SERVERS=(base moon) PLAYIT_KEY_2='' LEAF_DAYS=0 CA_DAYS=1 RUNNING='base '
  openssl() { [ "$1" = verify ] || command openssl "$@"; }
  cd "$PKI"
  for name in "${AUTHORITIES[@]}"; do authority "$name"; done
  while read -r name ca usage dns; do leaf "$name" "$ca" "$usage" "$dns"; done < <(leaves "$API_HOST" "${SERVERS[@]}")
  ended() {  # key subject file extensions...
    local key=$1 subject=$2 file=$3; shift 3
    openssl req -new -key "$key" -subj "$subject" | openssl x509 -req -signkey "$key" -days 0 -out "$file" -extfile <(printf '%s\n' "$@") 2>/dev/null
  }
  for name in "${AUTHORITIES[@]}"; do ended "$name.key" "/CN=astro-$name" "$name.crt" basicConstraints=critical,CA:TRUE,pathlen:0 keyUsage=critical,keyCertSign,cRLSign; done
  sleep 1
  create_secrets; restart_services; restart_checkers
  k -n astro-router rollout status deployment/astro-api --timeout=120s
  k -n astro-router rollout status deployment/astro-router-control --timeout=120s
  user=$(context_user)
  ended ingress.key /O=system:masters/CN=system:admin "$tmp/admin.crt" basicConstraints=CA:FALSE
  kubectl config set-credentials "$user" --embed-certs=true --client-certificate="$tmp/admin.crt" --client-key=ingress.key
)
serves "$checker_address" base-checker base-checker.astro-servers.svc || fail 'the checker does not serve the certificate that has ended'
serves 127.0.0.1:443 ingress astro.cycle.test || fail 'the API is not served with the certificate that has ended'
if astroctl list; then fail 'astroctl accepts a certificate that has ended'; fi
if kubectl_works; then fail 'the copy of the kubeconfig still works'; fi
[ "$(containers game)" = "$game" ] && [ "$(containers checker)" != "$checker" ] || fail 'the preparation of the test is wrong'
tokens=$(cat "$HOME"/.astroneer/pki/*.{key,token} | sha256sum)
checker=$(containers checker) control=$(restarted_at astro-router-control) api=$(restarted_at astro-api)
# Like a player, this sends through the relay from one port during the whole run.
node -e 'const s = require("dgram").createSocket("udp4"); s.on("message", (m) => console.log(Date.now() + " " + m)); setInterval(() => s.send("x", 35769, "10.43.0.77"), 200)' > "$tmp/flow" &
player=$!
until [ -s "$tmp/flow" ]; do sleep 0.5; [ $((waited = ${waited:-0} + 1)) -lt 60 ] || fail 'the relay does not reach the game'; done
# K3s restarts too, as it does when its own certificates end soon.
k3s_start() { systemctl show k3s -p ActiveEnterTimestampMonotonic; }
k3s=$(k3s_start)
install "$again; k3s_ends() { true; }" | tee "$tmp/log"
[ "$(k3s_start)" != "$k3s" ] || fail 'K3s was not restarted'
sleep 2; kill "$player"
awk '{ if (last && $1 - last > gap) gap = $1 - last; last = $1; seen[$2 " " $3] } END { for (who in seen) n++; printf "%d replies, longest gap %d ms, %d connection\n", NR, gap, n; exit !(n == 1 && gap < 5000) }' "$tmp/flow" ||
  fail 'the renewal interrupts the connection of a player'
grep -q 'Renewing certificates' "$tmp/log" || fail 'the renewal is not reported'
grep -q "valid until $(date -u -d '365 days' +%Y)" "$tmp/log" || fail 'the end of the certificates is not named'
serves "$checker_address" base-checker base-checker.astro-servers.svc || fail 'the checker serves the old certificate'
serves 127.0.0.1:443 ingress astro.cycle.test || fail 'the API is served with the old certificate'
for name in ingress base-checker checker-server-ca; do openssl x509 -noout -checkend $((390 * 86400)) -in "$HOME/.astroneer/pki/$name.crt" || fail "$name was not renewed"; done
[ "$(containers game)" = "$game" ] || fail 'the renewal restarted the game'
[ "$(containers checker)" != "$checker" ] || fail 'the checker was not restarted'
[ "$(restarted_at astro-router-control)" != "$control" ] && [ "$(restarted_at astro-api)" != "$api" ] || fail 'the services were not restarted'
[ "$(cat "$HOME"/.astroneer/pki/*.{key,token} | sha256sum)" = "$tokens" ] || fail 'the renewal changed keys or tokens'
kubectl_works || fail 'the copy of the kubeconfig was not renewed'
astroctl list
astroctl status base
checker=$(containers checker)
state > "$tmp/state"
install "$again" > "$tmp/log"
state | diff "$tmp/state" - || fail 'a run with new certificates changes something'
[ "$(containers game) $(containers checker)" = "$game $checker" ] || fail 'a run without a renewal restarts the server'
# The API reaches the controller with the new certificates.
astroctl stop base --wait --timeout 240
[ "$(k -n astro-servers get statefulset base -o jsonpath='{.spec.replicas}')" = 0 ] || fail 'the controller did not stop the server'

echo '== Without Playit, reach the relay and the API from outside K3s'
here=$(ip -4 route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
install "$again; SERVER_1_CONNECTION=router SERVER_2_CONNECTION=router PLAYIT=no PUBLIC_IP=192.0.2.60"
[ -z "$(k -n astro-router get deployment,serviceaccount,secret,networkpolicy -o name | grep playit)" ] || fail 'something of Playit is left'
# The controller keeps base stopped after the request above, so the other server takes part.
k -n astro-servers patch statefulset moon --type=strategic -p "$(jq -n --arg image "$image" --arg program "${program/35769/35770}" \
  '{spec: {replicas: 1, template: {spec: {containers: [{name: "game", image: $image, command: ["node", "-e", $program], args: [], lifecycle: null}]}}}}')"
k -n astro-servers rollout status statefulset/moon --timeout=180s
asks='const s = require("dgram").createSocket("udp4"), [to, port] = process.argv.slice(1); s.on("message", (m, r) => { console.log(`${r.address}:${r.port} answers ${m}`); process.exit() })
  setInterval(() => s.send("x", port, to), 200); setTimeout(() => { console.log(`${to}:${port} does not answer`); process.exit(1) }, 15000)'
# Where the way to the game ends.
udp_report() {
  local relay game service
  relay=$(k -n astro-router get pod -l app.kubernetes.io/name=astro-router-relay -o jsonpath='{.items[*].status.podIP}') || true
  game=$(k -n astro-servers get pod moon-0 -o jsonpath='{.status.podIP}') || true
  service=$(k -n astro-servers get service moon-game -o jsonpath='{.spec.clusterIP}') || true
  echo "computer $here, relay $relay, service of the game $service, game $game"
  for to in "$here" $relay $service $game; do node -e "$asks" "$to" 35770 & done; wait
  k -n astro-router get pod,service,networkpolicy -o wide
  k -n astro-servers get pod,endpointslice -o wide
  k -n astro-router logs deployment/astro-router-relay --tail=30
  docker version --format 'Docker {{.Server.Version}}'
  sudo iptables-save | grep -E '35770|^-A (FORWARD|DOCKER)|^:FORWARD' || true
  sudo nft list ruleset 2>/dev/null | grep -E 'hook (forward|prerouting)' || true
  sudo grep 35770 /proc/net/nf_conntrack || true
}
# A container of Docker is another computer for K3s.
docker run --rm "$image" node -e "$asks" "$here" 35770 || { udp_report; fail 'the relay cannot be reached from outside'; }
[ "$(curl -sS -o /dev/null -w '%{http_code}' --cacert "$HOME/.astroneer/pki/ingress-ca.crt" "https://$here/api/me")" = 401 ] || fail 'the API cannot be reached at the address of the computer'
k -n astro-servers scale statefulset moon --replicas=0
k -n astro-servers wait --for=delete pod/moon-0 --timeout=60s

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
