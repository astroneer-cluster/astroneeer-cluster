#!/usr/bin/env bash
# Render every layout the Ubuntu installer can produce and check its input handling.
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
# shellcheck source=scripts/k3s/ubuntu-setup.sh
source scripts/k3s/ubuntu-setup.sh

fail() { echo "FAIL: $*" >&2; exit 1; }
rejects() { if ("$@") >/dev/null 2>&1; then fail "accepted: $*"; fi; }

# Stage the site the way astroctl cluster install does.
cp -r deploy "$tmp/deploy"
overlays=$tmp/deploy/k3s/overlays
mkdir "$overlays/site"
node - "$tmp/deploy/k3s" <<'JS'
const fs = require('fs'), root = process.argv[2]
const site = { publicIp: '192.0.2.55', publicPort: '35769', originIp: '10.43.0.77' }
const template = fs.readFileSync(root + '/overlays/single-node-playit/site-template.yaml', 'utf8')
fs.writeFileSync(root + '/overlays/site/kustomization.yaml',
  template.replace(/\$\$|\$\{(\w+)\}/g, (m, key) => (m === '$$' ? '$' : site[key])))
const data = JSON.parse(fs.readFileSync(root + '/base/management/registry.json', 'utf8'))
Object.assign(data.servers[0], { endpoint: '192.0.2.55:35769', listener_port: 35769, game_service_port: 35769 })
fs.writeFileSync(root + '/overlays/site/registry.json', JSON.stringify(data))
JS

render() {
  kubectl kustomize "$overlays/site-setup" > "$tmp/$1.yaml"
  if grep -qE 'image: .*:local|@[A-Z_0-9]+@' "$tmp/$1.yaml"; then fail "$1 has placeholders"; fi
  kubectl patch --local --type=merge -p '{}' -f "$tmp/$1.yaml" -o json | jq -s '[.[] | if .kind == "List" then .items[] else . end]' > "$tmp/$1.json"
}
check() { jq -e "$2" "$tmp/$1.json" >/dev/null || fail "$1: $2"; }
fixed='[.[] | select(.kind == "StatefulSet") | .spec.template.spec.initContainers[] | select(.name == "stage-stop") | .command[2]] | length == 2 and all(startswith("cp -f "))'

final_overlay "$overlays" site node-1 ''
render one
check one "$fixed"
check one '[.[] | select(.kind == "Deployment") | .metadata.name] | index("playit-agent-2") == null'

second_overlay "$overlays" 192.0.2.56 35770 10.43.0.78
final_overlay "$overlays" site-two node-1 ''
render two
check two "$fixed"
check two '[.[] | select(.kind == "Service" and (.metadata.name | test("^second-(relay|game)$"))) | .spec.ports[0].port] == [35770, 35770]'
check two '.[] | select(.kind == "Service" and .metadata.name == "second-relay") | .spec.clusterIP == "10.43.0.78"'
check two '.[] | select(.kind == "Service" and .metadata.name == "factory-relay") | .spec.clusterIP == "10.43.0.77"'
check two '[.[] | select(.kind == "StatefulSet") | .spec.template.spec.containers[] | select(.name == "game") | .ports[].containerPort] | sort == [35769, 35770]'
check two '[.[] | select(.kind == "StatefulSet") | .spec.replicas] | all(. == 0)'
check two '.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-router-registry"))) | .data["registry.json"] | fromjson | [.servers[].endpoint] == ["192.0.2.55:35769", "192.0.2.56:35770"]'

final_overlay "$overlays" site-two node-1 node-2
render nodes
check nodes "$fixed"
check nodes '[.[] | select(.kind == "Deployment" and (.metadata.name | startswith("playit-agent"))) | {(.metadata.name): .spec.template.spec.nodeSelector["kubernetes.io/hostname"]}] | add == {"playit-agent": "node-1", "playit-agent-2": "node-2"}'
check nodes '.[] | select(.kind == "Deployment" and .metadata.name == "astro-router-relay") | .spec.replicas == 2 and .spec.template.spec.affinity.podAntiAffinity != null'

# A rerun must never touch the replica count of an existing game.
kept() { safe_documents "$tmp/nodes.yaml" "$@" | awk '/^kind: StatefulSet/{s=1} s && /^  name: /{print $2; s=0}' | sort | xargs; }
[ "$(kept)" = 'factory second' ] || fail 'fresh install lost a StatefulSet'
[ "$(kept factory)" = second ] || fail 'factory would be reapplied'
[ -z "$(kept factory second)" ] || fail 'existing games would be reapplied'

# Settings files accept CRLF and the dotted key names, and are never evaluated.
key=$(printf 'a%.0s' {1..64})
printf 'wsl.password = ignored\r\nplayit.agent.key.1= %s\r\nFACTORY_NAME=$(touch %s/pwned)\r\n' "$key" "$tmp" > "$tmp/config"
load_config "$tmp/config"
[ "$PLAYIT_KEY_1" = "$key" ] || fail 'key was not read'
[ "$FACTORY_NAME" = "\$(touch $tmp/pwned)" ] && [ ! -e "$tmp/pwned" ] || fail 'settings were evaluated'

# shellcheck disable=SC2034
API_HOST=astro.example.test FACTORY_IP=192.0.2.55 FACTORY_PORT=35769 FACTORY_ORIGIN=10.43.0.77
# shellcheck disable=SC2034
FACTORY_NAME=Test FACTORY_PASSWORD="" FACTORY_OWNER="" FACTORY_MAX_PLAYERS=8
check_values
rejects eval 'PLAYIT_KEY_1=short; check_values'
rejects eval 'FACTORY_PORT=70000; check_values'
rejects eval 'FACTORY_ORIGIN=192.168.0.2; check_values'
rejects eval 'FACTORY_MAX_PLAYERS=9; check_values'
rejects eval 'SECOND_IP=192.0.2.56 SECOND_PORT=35769 SECOND_ORIGIN=10.43.0.78; check_values'
rejects eval 'API_HOST="bad host"; check_values'
rejects use_tunnel FACTORY 'example.invalid 35769 10.43.0.77 8777'

# The environment check must pass on a clean host, where no port is in use.
check_host() (  # listening sockets
  listening=$1
  HOME=$tmp
  ps() { echo systemd; }
  systemctl() { return 3; }
  sudo() { :; }
  ss() { printf '%s' "$listening"; }
  preflight >/dev/null
)
check_host '' || fail 'clean host was refused'
rejects check_host $'LISTEN 0 4096 *:6443 *:*\n'

make_pki "$tmp/pki" astro.example.test >/dev/null
[ "$(stat -c %a "$tmp/pki")" = 700 ] && [ "$(stat -c %a "$tmp/pki/ingress.key")" = 600 ] || fail 'key files are readable'
openssl x509 -in "$tmp/pki/ingress.crt" -noout -checkhost astro.example.test | grep -q 'does match' || fail 'ingress name'
echo 'Ubuntu setup checks passed.'
