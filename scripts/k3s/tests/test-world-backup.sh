#!/usr/bin/env bash
# Back up and restore the world of a stand-in game and make a player an admin with astroctl on a disposable K3s.
# Usage: test-world-backup.sh CONTEXT, with the astroctl to test on PATH.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'Run this only in GitHub Actions. It creates and deletes a game server.' >&2; exit 1; }
cd "$(dirname "$0")/../../.."
context=$1 server=rehearsal
export ASTROCTL_LANG=en
tmp=$(mktemp -d)
export ASTRONEER_HOME=$tmp/home
fail() { echo "FAIL: $*" >&2; exit 1; }
k() { kubectl --context "$context" -n astro-servers "$@"; }
game() { k exec "$server-0" -c game -- sh -ec "cd /saved; $1"; }
start() { k scale statefulset "$server" --replicas=1; k rollout status "statefulset/$server" --timeout=120s; }
stop() {
  k scale statefulset "$server" --replicas=0
  timeout 60 bash -c "until [ \"\$(kubectl --context $context -n astro-servers get statefulset $server -o jsonpath='{.status.replicas}')\" = 0 ]; do sleep 1; done"
}
no_helper() { [ "$(k get pod "$server-world-copy" --ignore-not-found -o name)" = '' ] || fail 'a helper Pod is left'; }
# Content, owner and mode of everything that belongs to the world, as the game sees it.
state() { game 'find . -path ./Logs -prune -o -type f -exec sha256sum {} +; find . -path ./Logs -prune -o -exec stat -c "%n %u:%g %a" {} +' | sort; }

echo '== A game with the users and permissions of the real one'
sed "s|IMAGE|$(sed -n 's/^NODE_IMAGE=//p' scripts/k3s/ubuntu-setup.sh)|" <<'YAML' | k apply -f -
apiVersion: apps/v1
kind: StatefulSet
metadata: {name: rehearsal}
spec:
  serviceName: rehearsal
  selector: {matchLabels: &labels {app.kubernetes.io/name: astroneer-game, app.kubernetes.io/instance: rehearsal}}
  template:
    metadata: {labels: *labels}
    spec:
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 1
      securityContext: {fsGroup: 1000, fsGroupChangePolicy: OnRootMismatch}
      initContainers:
        - name: initialize-storage
          image: IMAGE
          command:
            - sh
            - -ec
            - |
              umask 007
              mkdir -p /storage/world/Config/WindowsServer /storage/checker
              cd /storage/world/Config/WindowsServer
              [ -e AstroServerSettings.ini ] ||
                printf '[/Script/Astro.AstroServerSettings]\r\nServerPassword=secret\r\nActiveSaveFileDescriptiveName=SAVE_1\r\n' > AstroServerSettings.ini
          securityContext: {runAsUser: 1000, runAsGroup: 1000, allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}
          volumeMounts: [{name: saved, mountPath: /storage}]
      containers:
        - name: game
          image: IMAGE
          command:
            - sh
            - -ec
            - |
              umask 002
              cd /saved
              if [ ! -d SaveGames ]; then
                mkdir SaveGames Logs
                head -c 30000000 /dev/urandom > 'SaveGames/SAVE_1$2026.12.25-06.10.27.savegame'
                echo small > 'SaveGames/My base$2026.12.24-10.00.00.savegame'
                echo log > Logs/Astro.log
              fi
              touch /tmp/ready
              exec sleep 3600
          readinessProbe: {exec: {command: [test, -e, /tmp/ready]}, periodSeconds: 1}
          securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}
          volumeMounts: [{name: saved, mountPath: /saved, subPath: world}]
  volumeClaimTemplates:
    - metadata: {name: saved}
      spec: {accessModes: [ReadWriteOnce], storageClassName: local-path, resources: {requests: {storage: 1Gi}}}
YAML
k scale statefulset "$server" --replicas=1
k rollout status "statefulset/$server" --timeout=180s
state | tee "$tmp/first"

echo '== Back up next to the running game'
astroctl backup "$server" --context "$context" --no-save
no_helper
file=$(ls "$ASTRONEER_HOME/backup/$server"-*.tar.gz)
[ "$(stat -c '%a %U' "$file")" = "600 $(id -un)" ] || fail 'the backup is not private'
tar -tzf "$file" | tee "$tmp/names"
if grep -E 'Astro.log|checker' "$tmp/names"; then fail 'the backup has logs or checker state'; fi
# The uninstaller archives the whole folder of the volume.
volume=$(k get pvc "saved-$server-0" -o jsonpath='{.spec.volumeName}')
folder=$(k get pv "$volume" -o jsonpath='{.spec.local.path}{.spec.hostPath.path}')
sudo tar -cz -C "$(dirname "$folder")" "$(basename "$folder")" | cat > "$tmp/worlds.tar.gz"

# Another world with another active save. The settings are changed in place, so that they keep their owner.
change() {
  game "umask 002
    rm SaveGames/*
    echo newer > 'SaveGames/OTHER\$2026.12.26-00.00.00.savegame'
    sed 's/=SAVE_1/=OTHER/' Config/WindowsServer/AstroServerSettings.ini > /tmp/settings
    cat /tmp/settings > Config/WindowsServer/AstroServerSettings.ini"
}
for archive in "$file" "$tmp/worlds.tar.gz"; do
  echo "== Restore $(basename "$archive")"
  change
  state > "$tmp/other"
  stop
  astroctl restore "$server" --context "$context" --file "$archive"
  start
  state | diff "$tmp/other" - || fail 'the preview changed the world'
  stop
  astroctl restore "$server" --context "$context" --file "$archive" --apply
  no_helper
  start
  state | diff "$tmp/first" - || fail 'the restored world differs'
done
[ "$(find "$ASTRONEER_HOME/backup" -name "$server-before-restore-*.tar.gz" | wc -l)" = 2 ] || fail 'the replaced worlds were not kept'

echo '== Interrupt a restore at different times'
change
state > "$tmp/other"
stop
# With job control a background command has its own process group, which gets the signal as from a terminal.
set -m
for seconds in 0.5 1.5 3 4.5 5.5; do
  astroctl restore "$server" --context "$context" --file "$file" --apply > "$tmp/log" 2>&1 &
  pid=$!
  sleep "$seconds"
  kill -INT -- "-$pid" 2>/dev/null || true
  if wait "$pid"; then echo 'It had finished.'; elif [ ! -s "$tmp/log" ]; then echo 'It had not started.'; elif grep -q interrupted "$tmp/log"; then echo 'It was interrupted.'; else cat "$tmp/log"; fail 'the interruption is not reported'; fi
  cat "$tmp/log"
  no_helper
  start
  state > "$tmp/now"
  cmp -s "$tmp/now" "$tmp/other" || diff "$tmp/first" "$tmp/now" || fail 'an interrupted restore left a mixed world'
  stop
done
set +m

echo '== Make a player an admin in the settings'
settings=$folder/world/Config/WindowsServer/AstroServerSettings.ini
sudo cat "$settings" | cat > "$tmp/settings"
owner=$(sudo stat -c '%u:%g %a' "$settings")
same() { sudo cat "$settings" | diff "$tmp/settings" -; }
number=76561198000000001
astroctl admin "$server" "$number" --context "$context"
same || fail 'the preview changed the settings'
astroctl admin "$server" "https://steamcommunity.com/profiles/$number/" --context "$context" --apply
no_helper
[ "$(same | grep '^[<>]' | tr -d '\r')" = '> PlayerProperties=(PlayerFirstJoinName="",PlayerCategory=Admin,PlayerGuid="18285086660854428731",PlayerRecentJoinName="")' ] || fail 'the entry is wrong'
astroctl admin "$server" "$number" --context "$context" --remove --apply
no_helper
sudo grep -q 'PlayerCategory=Unlisted' "$settings" || fail 'the rights were not taken back'
[ "$(sudo stat -c '%u:%g %a' "$settings")" = "$owner" ] || fail 'the settings have another owner or mode'

echo '== The game can use the restored files'
astroctl restore "$server" --context "$context" --file "$file" --apply
start
game "echo more >> 'SaveGames/My base\$2026.12.24-10.00.00.savegame'; echo new > SaveGames/NEXT.savegame; rm SaveGames/*; echo x >> Config/WindowsServer/AstroServerSettings.ini"

k delete statefulset "$server" --wait
k delete pvc "saved-$server-0" --wait
k wait --for=delete "pv/$volume" --timeout=60s
rm -r "$tmp"
echo 'Backup, restore and admin passed.'
