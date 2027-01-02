#!/usr/bin/env bash
# Exercise the operator against disposable kubectl fixtures. No live context is used.
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export tmp
digest=$(jq -r '.images["astroneer-game-server"]["0.1.0"]' cli/updates.json)
bash scripts/k3s/render-rust-candidate.sh multi-node --digest "$digest" |
    jq '.items[] | select(.kind == "StatefulSet" and .metadata.name == "factory") |
        .metadata.resourceVersion = "17" | .spec.template.spec.containers[0].resources.requests.cpu = "500m"' > "$tmp/sts"
cp "$tmp/sts" "$tmp/original"
echo '{"items":[]}' > "$tmp/pods"
cat > "$tmp/kubectl" <<'EOF'
#!/bin/bash
set -eu
[[ $1 == --context && $2 == isolated && $3 == -n && $4 == astro-servers ]]
shift 4
case "$1 $2" in
    'get statefulset') cat "$tmp/sts" ;;
    'get pods') cat "$tmp/pods" ;;
    'get job') if [[ -e $tmp/job ]]; then cat "$tmp/job"; fi ;;
    'get configmap') if [[ -e $tmp/config ]]; then cat "$tmp/config"; fi ;;
    'create -f') cat > "$tmp/created" ;;
    'patch statefulset') cat > "$tmp/patched" ;;
    *) exit 1 ;;
esac
EOF
chmod +x "$tmp/kubectl"
export PATH="$tmp:$PATH"
op=(bash scripts/k3s/shared-builds.sh --context isolated)
build=(1.47.12.0 7449191566742934384)
select_build() { "${op[@]}" select "${build[@]}" factory "$@"; }
reject() {
    if "$@" > "$tmp/out" 2> "$tmp/err" || [[ -e "$tmp/patched" || -e "$tmp/created" ]]; then
        echo "unexpected success or mutation: $*" >&2
        exit 1
    fi
}
reject "${op[@]}" install ../bad 123 --apply
reject "${op[@]}" install 1.2 -1 --apply
reject "${op[@]}" select "${build[@]}" ../bad --apply
"${op[@]}" install "${build[@]}" > "$tmp/plan"
test ! -e "$tmp/created"
jq -e '.items[0].immutable and (.items[0].data["launcher.toml"] | contains("AutoUpdateServer = false"))' "$tmp/plan"
jq '.items[0]' "$tmp/plan" > "$tmp/config"
"${op[@]}" install "${build[@]}" --apply
jq -e '.kind == "Job"' "$tmp/created"
rm "$tmp/created"
jq '.items[1]' "$tmp/plan" > "$tmp/job"
jq -e '.kind == "Job" and .spec.parallelism == 1 and .spec.template.spec.automountServiceAccountToken == false
    and (.spec.template.spec.containers[0].args | .[-3:] == ["install","1.47.12.0","7449191566742934384"])
    and (.spec.template.spec.volumes | any(.persistentVolumeClaim.claimName == "astro-game-builds"))' "$tmp/job"
reject select_build --apply
jq '.status.conditions = [{"type":"Complete","status":"True"}]' "$tmp/job" > "$tmp/complete"
cp "$tmp/complete" "$tmp/job"
"${op[@]}" install "${build[@]}" --apply
test ! -e "$tmp/created"
game_digest=$(jq -er '.images["astroneer-game-server"]["0.1.1"]' cli/updates.json)
jq --arg digest "$game_digest" '.spec.template.spec.containers[0].image |= (split("@")[0] + "@" + $digest)' "$tmp/original" > "$tmp/sts"
reject select_build --apply
cp "$tmp/original" "$tmp/sts"
select_build > "$tmp/patch"
test ! -e "$tmp/patched"
jq -e '.[0] == {"op":"test","path":"/metadata/resourceVersion","value":"17"}' "$tmp/patch"
kubectl_real=$(type -ap kubectl | tail -1)
"$kubectl_real" patch --local --type=json --patch-file "$tmp/patch" -f "$tmp/sts" -o json > "$tmp/switched"
jq -e --slurpfile old "$tmp/original" '
    .spec as $s | .spec.template.spec as $p | $p.containers[0] as $g |
    ($s | del(.template)) == ($old[0].spec | del(.template)) and
    $p.containers[1] == $old[0].spec.template.spec.containers[1] and
    $g.resources.requests.cpu == "500m" and
    ($g.args == ["start","-c","/config/launcher.toml"]) and
    ($g.volumeMounts | map(.mountPath) | index("/astrotux/AstroneerServer") < index("/astrotux/AstroneerServer/Astro/Saved")) and
    ($g.volumeMounts | any(.name == "saved" and .subPath == "world" and .readOnly != true)) and
    ($g.volumeMounts | any(.name == "build-cache" and .readOnly and .subPath == "1.47.12.0-7449191566742934384")) and
    ($g.volumeMounts | all(.name != "build-source")) and
    ($p.volumes | any(.name == "build-source" and .persistentVolumeClaim.readOnly)) and
    ($p.initContainers[0].volumeMounts | any(.name == "build-source" and .readOnly)) and
    ($p.initContainers[0].volumeMounts | all(.name != "saved")) and
    ($p.initContainers[0].args[-3] == "cache")' "$tmp/switched"
jq '
    .spec.template.spec |= (
        .nodeSelector = {"kubernetes.io/hostname":"game-node"} |
        .containers[0].command = ["/bin/bash","-ec"] |
        .containers[0].args = ["cp /config/launcher.toml /astrotux/launcher.toml\nif [ -x /usr/local/bin/astro-game-launcher ]; then exec /usr/local/bin/astro-game-launcher serve; fi\nexec /entrypoint.sh\n"] |
        .containers[0].ports[0].containerPort = 45678 |
        .containers[0].volumeMounts += [{name:"playit-game-config",mountPath:"/config",readOnly:true}] |
        .initContainers[-1].volumeMounts += [{name:"playit-game-config",mountPath:"/config",readOnly:true}] |
        .volumes += [{name:"playit-game-config",configMap:{name:"site-settings"}}]
    )' "$tmp/original" > "$tmp/sts"
select_build > "$tmp/site-patch"
"$kubectl_real" patch --local --type=json --patch-file "$tmp/site-patch" -f "$tmp/sts" -o json |
    jq -e --slurpfile original "$tmp/sts" '.spec.template.spec as $p |
        $p.nodeSelector == $original[0].spec.template.spec.nodeSelector and
        $p.initContainers[1:] == $original[0].spec.template.spec.initContainers and
        $p.containers[0].ports[0].containerPort == 45678 and
        ($p.containers[0].volumeMounts | map(select(.mountPath == "/config")) | length == 1)'
jq '.spec.template.spec.containers[0].args[0] += "custom"' "$tmp/sts" > "$tmp/custom"
cp "$tmp/custom" "$tmp/sts"
reject select_build --apply
cp "$tmp/switched" "$tmp/sts"
select_build > "$tmp/second"
jq -e --slurpfile previous "$tmp/patch" '.[1:] == $previous[0][1:]' "$tmp/second"
for change in '.spec.replicas=1' '.metadata.ownerReferences=[{}]' '.spec.persistentVolumeClaimRetentionPolicy.whenDeleted="Delete"' '.metadata.labels.registration="x"' '.spec.template.spec.containers[0].image="other"' '.metadata.deletionTimestamp="now"'; do
    jq "$change" "$tmp/switched" > "$tmp/sts"
    reject select_build --apply
done
cp "$tmp/switched" "$tmp/sts"
echo '{"items":[{"metadata":{"name":"helper"},"spec":{"volumes":[{"persistentVolumeClaim":{"claimName":"saved-factory-0"}}]}}]}' > "$tmp/pods"
reject select_build --apply
echo '{"items":[]}' > "$tmp/pods"
jq '.spec.template.spec.containers[0].args[-1]="999"' "$tmp/complete" > "$tmp/job"
reject select_build --apply
cp "$tmp/complete" "$tmp/job"
select_build --apply > /dev/null
test -s "$tmp/patched"
echo 'Shared build switch checks passed'
