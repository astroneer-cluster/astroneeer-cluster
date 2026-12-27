#!/usr/bin/env bash
# Opt-in static multi-node deployment. Preview by default.
set -euo pipefail
export LC_ALL=C

usage() {
    echo "usage: $0 --context CONTEXT install VERSION MANIFEST [--apply]" >&2
    echo "       $0 --context CONTEXT select VERSION MANIFEST SERVER [--apply]" >&2
    exit 2
}

[[ $# -ge 5 && $1 == --context && $2 =~ ^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$ ]] || usage
k=(kubectl --context "$2" -n astro-servers)
action=$3 version=$4 manifest=$5
shift 5
[[ $version =~ ^[0-9]{1,9}(\.[0-9]{1,9}){1,3}$ && $manifest =~ ^[1-9][0-9]{0,19}$ ]] || usage
case "$action" in
    install) ;;
    select)
        [[ $# -ge 1 && $1 =~ ^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$ ]] || usage
        server=$1
        shift ;;
    *) usage ;;
esac
apply=false
if [[ $# == 1 && $1 == --apply ]]; then apply=true; shift; fi
[[ $# == 0 ]] || usage

cd "$(dirname "$0")/../.."
base=deploy/k3s/base
overlay=deploy/k3s/overlays/shared-builds
key=$version-$manifest
job=install-build-$manifest
image=ghcr.io/astroneer-cluster/astroneer-game-server@$(jq -er '.images["astroneer-game-server"]["0.1.0"] | select(test("^sha256:[a-f0-9]{64}$"))' cli/updates.json)
# A changed script or launcher config must not replace a running Pod's configuration.
config=$(jq -n --rawfile script "$overlay/prepare.sh" --rawfile launcher "$base/game-config/launcher.toml" \
    '{ "prepare.sh":$script, "launcher.toml":$launcher }')
hash=$(sha256sum <<< "$config")
map=astro-build-${hash:0:16}
plan=$(jq -n --arg image "$image" --arg version "$version" --arg manifest "$manifest" \
    --arg job "$job" --arg map "$map" --argjson data "$config" -f scripts/k3s/shared-builds.jq)

# Refuse stale or unrelated Jobs even if they have the expected name.
completed() {
    jq -e --argjson plan "$plan" '
    .spec.template.spec as $pod | $plan.items[1].spec.template.spec as $expected |
    (.status.conditions | any(.type == "Complete" and .status == "True")) and
    ($pod.containers | length == 1) and
    ($pod.containers[0] | [.image,.command,.args,.volumeMounts]) ==
    ($expected.containers[0] | [.image,.command,.args,.volumeMounts]) and
    ($pod.volumes | map({name,claim:.persistentVolumeClaim.claimName,map:.configMap.name})) ==
    ($expected.volumes | map({name,claim:.persistentVolumeClaim.claimName,map:.configMap.name}))
' > /dev/null || { echo 'Expected a completed matching installer Job' >&2; exit 1; }
}
check_config() {
    jq -e --argjson data "$config" '.immutable and .data == $data' > /dev/null ||
        { echo 'Build configuration does not match this checkout' >&2; exit 1; }
}
if [[ $action == install ]]; then
    if ! $apply; then echo "$plan"; exit; fi
    existing=$("${k[@]}" get configmap "$map" --ignore-not-found -o json)
    if [[ -z $existing ]]; then
        jq '.items[0]' <<< "$plan" | "${k[@]}" create -f -
    else
        check_config <<< "$existing"
    fi
    existing=$("${k[@]}" get job "$job" --ignore-not-found -o json)
    if [[ -n $existing ]]; then
        completed <<< "$existing"
        echo "Reusing completed Job $job"
    else
        jq '.items[1]' <<< "$plan" | "${k[@]}" create -f -
    fi
    exit
fi

"${k[@]}" get job "$job" -o json | completed
"${k[@]}" get configmap "$map" -o json | check_config
sts=$("${k[@]}" get statefulset "$server" -o json)
"${k[@]}" get pods -o json | jq -e --arg server "$server" '
    .items | all(.metadata.name != ($server + "-0") and
        (.spec.volumes // [] | all(.persistentVolumeClaim.claimName != ("saved-" + $server + "-0"))))
' > /dev/null || { echo 'Server Pod or world claim user still present' >&2; exit 1; }
patch=$(jq -e --arg server "$server" --arg key "$key" --argjson plan "$plan" \
    -f scripts/k3s/select-build.jq <<< "$sts")
if $apply; then
    "${k[@]}" patch statefulset "$server" --type=json --patch-file /dev/stdin <<< "$patch"
else
    echo "$patch"
fi
