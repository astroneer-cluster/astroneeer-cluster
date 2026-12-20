#!/bin/sh
set -eu

if [ -z "${1:-}" ] || [ "$#" -gt 2 ] || { [ "$#" -eq 2 ] && [ "$2" != "--provisioning" ]; }; then
    echo "usage: $0 <kube-context> [--provisioning]" >&2
    exit 2
fi

context=$1
controller=system:serviceaccount:astro-router:astro-router-control
game=system:serviceaccount:astro-servers:astro-game
relay=system:serviceaccount:astro-router:astro-router-relay
api=system:serviceaccount:astro-router:astro-api

check_access() {
    expected=$1
    identity=$2
    shift 2
    result=$(kubectl --context "$context" --as "$identity" -n astro-servers auth can-i "$@") || :
    if [ "$result" != "$expected" ]; then
        printf '%s: expected %s for %s, got %s\n' "$identity" "$expected" "$*" "$result" >&2
        exit 1
    fi
}

for server in factory second; do
    check_access yes "$controller" get "statefulsets.apps/$server"
    check_access yes "$controller" get "pods/$server-0"
    check_access yes "$controller" patch "statefulsets.apps/$server" --subresource=scale
    check_access no "$controller" patch "statefulsets.apps/$server"
done

if [ "${2:-}" = "--provisioning" ]; then
    # Dynamic scale is fenced by live admission after RBAC authorizes the request.
    issuer=system:serviceaccount:astro-router:astro-checker-issuer
    check_access yes "$api" create astroneerservers
    check_access yes "$api" patch astroneerservers --subresource=status
    check_access yes "$api" update configmaps/astro-route-reservations
    check_access no "$api" update configmaps/unrelated
    check_access no "$api" delete astroneerservers
    check_access no "$api" get secrets
    check_access no "$api" delete persistentvolumeclaims
    check_access no "$api" patch statefulsets.apps
    check_access no "$api" create rolebindings
    check_access no "$controller" create rolebindings
    check_access no "$controller" update configmaps/astro-route-reservations
    check_access yes "$issuer" create secrets
    check_access no "$issuer" list secrets
    check_access no "$issuer" patch secrets
    check_access no "$issuer" delete secrets
    check_access no "$issuer" update configmaps
    check_access no "$relay" get secrets
else
    check_access no "$controller" patch statefulsets.apps/unregistered --subresource=scale
fi
check_access no "$controller" delete persistentvolumeclaims
check_access no "$controller" get secrets
check_access no "$game" get pods/factory-0
check_access no "$relay" patch statefulsets.apps/factory --subresource=scale
check_access no "$api" patch statefulsets.apps/factory --subresource=scale

for replicas in 0 1; do
    kubectl --context "$context" --as "$controller" -n astro-servers patch statefulset factory \
        --subresource=scale --type=merge --dry-run=server \
        -p "{\"spec\":{\"replicas\":$replicas}}"
done

if denial=$(kubectl --context "$context" --as "$controller" -n astro-servers patch statefulset factory \
    --subresource=scale --type=merge --dry-run=server -p '{"spec":{"replicas":2}}' 2>&1); then
    echo "the API accepted an invalid replica count" >&2
    exit 1
fi

case $denial in
    *"Astroneer router may scale a game server to zero or one replica."*) ;;
    *) printf '%s\n' "$denial" >&2; exit 1 ;;
esac

echo "Registered workload and scale access verified."
