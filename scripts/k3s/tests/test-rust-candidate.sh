#!/usr/bin/env bash
# Compare the Rust render with both unmodified storage profiles.
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
digest=sha256:$(printf 'a%.0s' {1..64})
script=scripts/k3s/render-rust-candidate.sh

for profile in single-node multi-node; do
    kubectl kustomize "deploy/k3s/overlays/$profile" |
        kubectl patch --local --type=merge -p '{}' -f - -o json > "$tmp/pinned"
    bash "$script" "$profile" --digest "$digest" > "$tmp/candidate"
    jq -e --arg image "ghcr.io/astroneer-cluster/astroneer-game-server@$digest" \
        --slurpfile pinned "$tmp/pinned" '
        def expected:
            $pinned | map(select(.kind != "ConfigMap" or (.metadata.name | startswith("astro-game-stop-") | not)))
            | (.[] | select(.kind == "StatefulSet") | .spec.template.spec) |= (
                del(.initContainers[] | select(.name == "stage-stop"))
                | del(.volumes[] | select(.name == "game-stop" or .name == "game-stop-runtime"))
                | (.containers[] | select(.name == "game")) |= (
                    .image = $image | del(.lifecycle) | del(.volumeMounts[] | select(.name == "game-stop" or .name == "game-stop-runtime"))
                )
            );
        {factory:"192.0.2.1", second:"192.0.2.2"} as $ips
        | [.items[] | select(.kind == "StatefulSet")] as $worlds
        | .apiVersion == "v1" and .kind == "List"
        and (tostring | test("python|game-stop";"i") | not)
        and ([$worlds[].metadata.name] | sort) == ($ips | keys)
        and all($worlds[];
            $ips[.metadata.name] as $ip
            | .spec.template.spec.initContainers as $init
            | $init[-1] == {
                name:"configure-game", image:$image,
                command:["/usr/local/bin/astro-game-launcher"],
                args:["configure","--config-dir","/saved/Config/WindowsServer",
                      "--public-ip",$ip,"--public-port","8777","--initialize-rcon"],
                securityContext:($init[0].securityContext + {readOnlyRootFilesystem:true, runAsNonRoot:true}),
                volumeMounts:[{name:"saved", mountPath:"/saved", subPath:"world"}]
            })
        and (.items | del(.[] | select(.kind == "StatefulSet") | .spec.template.spec.initContainers[-1])) == expected
    ' "$tmp/candidate" > /dev/null
    echo "$profile preserves the pinned profile outside the intended game changes"
done

reject() {
    if bash "$script" "$@" > "$tmp/output" 2> "$tmp/error" || [[ -s "$tmp/output" || ! -s "$tmp/error" ]]; then
        echo "Expected rejection without manifests: $*" >&2
        exit 1
    fi
}

reject single-node-direct-provisioning --digest "$digest"
reject single-node --digest latest
reject multi-node --digest "${digest%?}"
reject multi-node --digest "${digest^^}"

mkdir -p "$tmp/scripts/k3s" "$tmp/deploy/k3s/overlays"
cp scripts/k3s/render-rust-candidate.* "$tmp/scripts/k3s/"
cp -R deploy/k3s/base "$tmp/deploy/k3s/"
cp -R deploy/k3s/overlays/{single-node,multi-node} "$tmp/deploy/k3s/overlays/"
registry=deploy/k3s/base/management/registry.json
script="$tmp/$script"
jq '.servers[1].endpoint = "203.0.113.55:8777"' "$registry" > "$tmp/$registry"
bash "$script" single-node --digest "$digest" | jq -e 'tostring | contains("203.0.113.55")' > /dev/null
for endpoint in 192.0.2.1:8777 192.0.2.2:35769 0.0.0.0:8777 01.2.3.4:8777 256.1.2.3:8777 224.1.2.3:8777; do
    jq --arg ep "$endpoint" '.servers[1].endpoint = $ep' "$registry" > "$tmp/$registry"
    reject single-node --digest "$digest"
done
jq '.servers[1].endpoint = null' "$registry" > "$tmp/$registry"
reject single-node --digest "$digest"
jq '.servers[1].server_id = "factory"' "$registry" > "$tmp/$registry"
reject single-node --digest "$digest"
cp "$registry" "$tmp/$registry"
pod=deploy/k3s/base/game-pod.yaml
sed 's/replicas: 0/replicas: 1/' "$pod" > "$tmp/$pod"
reject single-node --digest "$digest"
sed '/replicas: 0/d' "$pod" > "$tmp/$pod"
reject multi-node --digest "$digest"
sed 's/containerPort: 8777/containerPort: 35769/' "$pod" > "$tmp/$pod"
reject single-node --digest "$digest"
echo "Invalid digests, profiles, endpoints and replicas rejected without output"
