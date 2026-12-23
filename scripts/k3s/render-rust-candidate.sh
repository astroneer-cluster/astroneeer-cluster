#!/usr/bin/env bash
# Render locally. Buffer the entire static input before emitting a Kubernetes List.
set -euo pipefail
if [[ $# != 3 || ! $1 =~ ^(single-node|multi-node)$ || $2 != --digest || ! $3 =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "usage: $0 single-node|multi-node --digest sha256:<64 lowercase hex digits>" >&2
    exit 2
fi

cd "$(dirname "$0")/../.."
# An empty local merge patch converts each YAML document to JSON without discovery.
resources=$(kubectl kustomize "deploy/k3s/overlays/$1" |
    kubectl patch --local --type=merge -p '{}' -f - -o json)
jq -es --arg image "ghcr.io/astroneer-cluster/astroneer-game-server@$3" \
    --slurpfile registry deploy/k3s/base/management/registry.json \
    -f scripts/k3s/render-rust-candidate.jq <<< "$resources"
