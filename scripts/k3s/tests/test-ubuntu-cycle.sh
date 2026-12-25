#!/usr/bin/env bash
# Install with ubuntu-setup.sh, back up and restore worlds with astroctl, remove everything with ubuntu-uninstall.sh and compare the system before and after.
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

echo '== Build astroctl from this checkout'
npm ci --ignore-scripts --no-fund --no-audit
npm run build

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
(
  export PLAYIT_KEY_1 API_HOST=astro.cycle.test SERVER_COUNT=2
  PLAYIT_KEY_1=$(openssl rand -hex 32)
  export SERVER_1_ID=base SERVER_1_NAME=Base SERVER_1_PASSWORD=secret SERVER_1_IP=192.0.2.55 SERVER_1_PORT=35769 SERVER_1_ORIGIN=10.43.0.77
  export SERVER_2_ID=moon SERVER_2_IP=192.0.2.55 SERVER_2_PORT=35770 SERVER_2_ORIGIN=10.43.0.77
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source scripts/k3s/ubuntu-setup.sh
  # No Playit account takes part, so its agent must never start.
  # shellcheck disable=SC2034
  PLAYIT_IMAGE=registry.invalid/playit-agent:none
  k() { [[ $* == *'rollout status deploy/playit-agent '* ]] || kubectl --context "$CTX" "$@"; }
  main --yes --no-start
)
[ -d "$HOME/.astroneer/pki" ] && [ -x /usr/local/bin/astroctl ] && grep -q 'astro.cycle.test' /etc/hosts || fail 'the installation is incomplete'
[ "$(k -n astro-servers get pvc -o name | wc -l)" = 2 ] || fail 'the worlds are missing'
[ "$(ls "$HOME/.astroneer/storage" | sed 's/.*_saved-//' | sort | xargs)" = 'base-0 moon-0' ] || fail 'the worlds are not in ~/.astroneer/storage'

echo '== Back up a stopped server and restore it'
cli() { KUBECONFIG=$HOME/.kube/config node dist/index.js "$@"; }
no_helper() { [ -z "$(k -n astro-servers get pods -o name | grep world-copy)" ] || fail 'a helper Pod is left'; }
world=$(ls -d "$HOME"/.astroneer/storage/*_saved-base-0/world)
settings=$world/Config/WindowsServer/AstroServerSettings.ini
save='SAVE_1$2026.12.25-06.10.27.savegame'
# Content, owner and mode of the settings and of the saves, which the game writes as root.
state() { sudo sh -c 'cd "$1" && find . -type f -exec sha256sum {} + && find . -exec stat -c "%n %u:%g %a" {} +' sh "$world" | sort; }
sudo install -d -m 2755 -o root -g "$(id -g)" "$world/SaveGames"
head -c 30000000 /dev/urandom | sudo tee "$world/SaveGames/$save" >/dev/null
sudo chmod 664 "$world/SaveGames/$save"
# The game adds this line when it starts for the first time.
sudo sed -i '/^\[.*AstroServerSettings\]/a ActiveSaveFileDescriptiveName=SAVE_1\r' "$settings"
state > "$tmp/world"
sudo install -d -m 2755 "$world/Logs"
echo log | sudo tee "$world/Logs/Astro.log" >/dev/null
cli backup base --context astroneer
no_helper
file=$(ls "$HOME"/.astroneer/backup/base-*.tar.gz)
[ "$(stat -c '%a %U' "$file")" = "600 $(id -un)" ] || fail 'the backup of astroctl is not private'
if tar -tzf "$file" | grep Astro.log; then fail 'the backup has logs'; fi
sudo rm -r "$world/Logs"
# The same world as the uninstaller archives it.
sudo tar -cz -C "$HOME/.astroneer/storage" "$(basename "$(dirname "$world")")" > "$tmp/worlds.tar.gz"
for archive in "$file" "$tmp/worlds.tar.gz"; do
  sudo find "$world/SaveGames" -type f -delete
  echo newer | sudo tee "$world/SaveGames/OTHER\$2026.12.26-00.00.00.savegame" >/dev/null
  sudo sed -i 's/^ActiveSaveFileDescriptiveName=.*/ActiveSaveFileDescriptiveName=OTHER\r/' "$settings"
  state > "$tmp/other"
  if cmp -s "$tmp/world" "$tmp/other"; then fail 'the test did not change the world'; fi
  cli restore base --context astroneer --file "$archive"
  state | diff "$tmp/other" - || fail 'the preview changed the world'
  cli restore base --context astroneer --file "$archive" --apply
  no_helper
  state | diff "$tmp/world" - || fail 'the restored world differs'
  sleep 1
done
[ "$(ls "$HOME"/.astroneer/backup/base-before-restore-*.tar.gz | wc -l)" = 2 ] || fail 'the replaced worlds were not kept'
rm -r "$HOME/.astroneer/backup"

echo '== A running game that saves when it stops'
image=$(sed -n 's/^NODE_IMAGE=//p' scripts/k3s/ubuntu-setup.sh)
k apply -f - <<YAML
apiVersion: apps/v1
kind: StatefulSet
metadata: {name: late, namespace: astro-servers}
spec:
  serviceName: late
  selector: {matchLabels: &labels {app.kubernetes.io/name: astroneer-game, app.kubernetes.io/instance: late}}
  template:
    metadata: {labels: *labels}
    spec:
      containers:
        - name: game
          image: $image
          command: [node, -e, "require('fs').mkdirSync('/storage/SaveGames', { recursive: true }); require('fs').writeFileSync('/storage/SaveGames/first.savegame', 'running'); process.on('SIGTERM', () => setTimeout(() => { require('fs').writeFileSync('/storage/SaveGames/last.savegame', 'saved on exit'); process.exit() }, 3000)); setInterval(() => {}, 1000)"]
          volumeMounts: [{name: saved, mountPath: /storage, subPath: world}]
  volumeClaimTemplates:
    - metadata: {name: saved}
      spec: {accessModes: [ReadWriteOnce], storageClassName: local-path, resources: {requests: {storage: 1Gi}}}
YAML
k -n astro-servers rollout status statefulset/late --timeout=120s
cli backup late --context astroneer --no-save --file "$tmp/late.tar.gz"
no_helper
tar -xzOf "$tmp/late.tar.gz" saved-late-0/world/SaveGames/first.savegame | grep -qx running || fail 'the backup next to a running game is incomplete'
[ "$(k -n astro-servers get statefulset late -o jsonpath='{.status.readyReplicas}')" = 1 ] || fail 'the backup stopped a game'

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
tar -xzOf "$file" --wildcards '*_astro-servers_saved-late-0/world/SaveGames/last.savegame' | grep -qx 'saved on exit' || fail 'the last save is not in the backup'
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
