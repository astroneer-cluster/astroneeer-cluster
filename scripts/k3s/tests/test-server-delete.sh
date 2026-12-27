#!/usr/bin/env bash
# Only the disposable runner, after the bootstrap checks and before seeding reservations.
# The sourced installer reads the shell variables that define the fixture.
# shellcheck disable=SC2034
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_TEMP:-} && ${KUBECONFIG:-} == "$RUNNER_TEMP/k3s.yaml" ]] || exit 1
cd "$(dirname "$0")/../../.."
source scripts/k3s/ubuntu-setup.sh
export ASTRONEER_HOME="$RUNNER_TEMP/delete-operator"
WORK="$ASTRONEER_HOME/setup"
SITE_HOME="$ASTRONEER_HOME/site"
RUN=$(mktemp -d)
mkdir -p "$WORK"
CTX=default
NODE1_NAME=$(hostname)
NODE2_NAME=''
API_HOST=astro.example.test
SERVER_COUNT=2
SERVERS=(factory second)
SERVER_1_IP=192.0.2.1 SERVER_1_PORT=35769 SERVER_1_ORIGIN=10.43.0.77
SERVER_2_IP=192.0.2.1 SERVER_2_PORT=35770 SERVER_2_ORIGIN=10.43.0.77
export SERVER_1_IP SERVER_1_PORT SERVER_1_ORIGIN SERVER_2_IP SERVER_2_PORT SERVER_2_ORIGIN
save_servers
stage_site
games() { k -n astro-servers "$@"; }
router() { k -n astro-router "$@"; }
# The preceding direct-profile check used 8777. Replace the list, since strategic
# merge uses the port number as its key and would otherwise keep both entries.
for name in factory second; do
  port_patch=$(jq -c --arg name "$name-game" '.items[] | select(.kind=="Service" and .metadata.name==$name) | {spec:{ports:.spec.ports}}' "$RUN/site.json")
  games patch "service/$name-game" --type=merge -p "$port_patch"
done
# The stopped bootstrap sets have no last-applied configuration. A strategic
# merge would retain their real init containers and checker alongside the fixture.
games delete statefulset factory second --wait=true
# Keep the rendered topology, identities, selectors and ports. Do not start actual services.
jq --arg image "$NODE_IMAGE" '
  .items |= map(
    select(.kind == "StatefulSet" or .kind == "Service" or .kind == "Role" or .kind == "ConfigMap" or
      (.kind == "Deployment" and (.metadata.name | startswith("astro-")))) |
    if .kind == "Deployment" then
      .spec.template.spec.volumes |= map(select(.configMap != null)) |
      .spec.template.spec.containers |= map({name,ports,image:$image,command:["sleep","3600"]})
    elif .kind == "StatefulSet" then
      .spec.template.spec.volumes = [] |
      .spec.template.spec.initContainers = [] |
      .spec.template.spec.containers = [{
        name:"game", image:$image, volumeMounts:[{name:"saved",mountPath:"/saved",subPath:"world"}],
        command:["sh","-ec","mkdir -p /saved/SaveGames; echo fixture > /saved/SaveGames/SAVE_1$2026.01.01-00.00.00.savegame; sleep 3600"]
      }] |
      .spec.template.spec.terminationGracePeriodSeconds = 1
    else . end)
' "$RUN/site.json" | k apply -f -
for name in astro-api astro-router-control astro-router-relay; do
  router rollout status "deployment/$name" --timeout=90s
done
for name in factory second; do
  games scale "statefulset/$name" --replicas=1
  games rollout status "statefulset/$name" --timeout=90s || {
    games describe "pod/$name-0"
    exit 1
  }
  games scale "statefulset/$name" --replicas=0
  games wait --for=delete "pod/$name-0" --timeout=90s
done
claim() { games get "pvc/saved-$1-0" -o jsonpath='{.metadata.uid} {.spec.volumeName}'; }
other=$(claim second)
target=$(claim factory)
astroctl --json delete factory --context "$CTX" | jq -e '.applied==false and .allowed==true'
[[ $(claim factory) == "$target" ]]
astroctl --json delete factory --context "$CTX" --apply --confirm factory --maintenance > "$RUN/deleted.json"
jq -e '.applied and .storage=="deleted"' "$RUN/deleted.json"
file=$(jq -r .file "$RUN/deleted.json")
[[ -s "$file" && $(sha256sum "$file" | cut -d' ' -f1) == "$(jq -r .sha256 "$RUN/deleted.json")" ]]
[[ $(claim second) == "$other" ]]
[[ -z $(games get statefulset/factory pvc/saved-factory-0 --ignore-not-found -o name) ]]
[[ -z $(k get "pv/${target#* }" --ignore-not-found -o name) ]]
router get service factory-relay -o json | jq -e '[.spec.ports[].port]==[35770]'
[[ -z $(router get configmap astroctl-deletion --ignore-not-found -o name) ]]
grep -qx 'RETIRED_factory=35769' "$WORK/servers.env"
echo 'Verified isolated server deletion and surviving world identity.'
