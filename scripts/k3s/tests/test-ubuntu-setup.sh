#!/usr/bin/env bash
# Render every layout the Ubuntu installer can produce and check its input handling.
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
# Keep kubectl away from the cluster of this computer.
export ASTROCTL_LANG=en KUBECONFIG=/dev/null
# shellcheck source=scripts/k3s/ubuntu-setup.sh
source scripts/k3s/ubuntu-setup.sh

fail() { echo "FAIL: $*" >&2; exit 1; }
for tool in node jq kubectl openssl; do command -v $tool >/dev/null || fail "$tool is required"; done
rejects() { if ("$@") >/dev/null 2>&1; then fail "accepted: $*"; fi; }

# curl ... | bash: options arrive, and a download cut short runs nothing.
[[ $(bash -s -- --help < scripts/k3s/ubuntu-setup.sh 2>&1) == 'Usage:'* ]] || fail 'the script does not run from a pipe'
[ -z "$(head -n -1 scripts/k3s/ubuntu-setup.sh | bash -s -- --help 2>&1)" ] || fail 'a truncated script ran'

# The language follows astroctl's rules and never changes what a message refers to.
script=scripts/k3s/ubuntu-setup.sh
says() {  # expected-start variables...
  local start=$1; shift
  [[ $(env -u LC_ALL -u LC_MESSAGES -u LANG -u ASTROCTL_LANG "$@" bash -s -- --help < "$script" 2>/dev/null) == "$start"* ]] ||
    fail "the help for '$*' does not start with $start"
}
says 'Usage:'
says 'Usage:' LANG=C.UTF-8
says 'Usage:' LANG=de_DE.UTF-8
says '사용법:' LANG=ko_KR.UTF-8
says '使い方:' LANG=en_US.UTF-8 LC_MESSAGES=ja_JP.UTF-8
says '사용법:' LANG=ja_JP.UTF-8 LC_ALL=ko_KR.UTF-8
says '사용법:' LC_MESSAGES=ja_JP.UTF-8 LC_ALL=ko_KR.UTF-8
says 'Usage:' LANG=ko_KR.UTF-8 ASTROCTL_LANG=en
says '사용법:' LANG=ko_KR.UTF-8 ASTROCTL_LANG=' '
says 'Usage:' LANG=ko_KR.UTF-8 ASTROCTL_LANG='k o'
says '使い方:' LANG=ko_KR.UTF-8 ASTROCTL_LANG=JP
says '사용법:' ASTROCTL_LANG=KR
says 'Usage:' LANG=ko_KR.UTF-8 ASTROCTL_LANG=fr
[ "$(env -u ASTROCTL_LANG -u LC_ALL -u LC_MESSAGES LANG=ja_JP.UTF-8 bash -c "source $script 2>/dev/null; bash -c 'echo \$ASTROCTL_LANG'" 2>/dev/null)" = ja ] || fail 'astroctl does not get the language'

node - "$script" <<'JS' || fail 'messages differ between languages'
const text = require('fs').readFileSync(process.argv[2], 'utf8')
const problems = [], translated = /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const blocks = {}
let code = text
for (const lang of ['en', 'ko', 'ja']) {
  blocks[lang] = {}
  for (const name of ['usage', 'messages']) {
    const block = text.match(new RegExp(`^${name}_${lang}\\(\\) \\{\\n[^]*?^\\}\\n`, 'm'))[0]
    blocks[lang][name] = block
    code = code.replace(block, '')
  }
  blocks[lang].map = new Map([...blocks[lang].messages.matchAll(/^ {4}\[(\w+)\]='(.*)'$/gm)].map((m) => [m[1], m[2]]))
  if (blocks[lang].map.size !== blocks[lang].messages.match(/^ {4}\[/gm).length) problems.push(`${lang}: unreadable or repeated message`)
}
code.split('\n').forEach((line) => translated.test(line) && problems.push('text outside the messages: ' + line.trim()))
code = code.replace(/(^|\s)#.*$/gm, '')
if (translated.test(blocks.en.usage + blocks.en.messages)) problems.push('en: text in another language')
if (/\p{Script=Hangul}/u.test(blocks.ja.usage + blocks.ja.messages)) problems.push('ja: Korean text')
if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(blocks.ko.usage + blocks.ko.messages)) problems.push('ko: Japanese text')
// Placeholders, setting keys, options, commands, paths, addresses, limits and product names.
const facts = (s) => (s.match(/\{\d\}(?:-0)?|(?<!\w)-[a-z] [\w-]+|(?<!\w)--?[a-z][\w-]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+|_[A-Z_]+|[\w.\/-]*[\/.][\w.\/-]*\w|\d+-\d+|64|yes|KEY=|astroctl \w+|kubectl|logs|Steam|Playit|Local (?:port|IP)|WSL|Windows|K3s|UDP|PowerShell|second(?= (?:server|서버|サーバー))|factory/g) ?? []).sort()
for (const lang of ['ko', 'ja']) {
  for (const key of new Set([...blocks.en.map.keys(), ...blocks[lang].map.keys()])) {
    const [a, b] = [blocks.en.map.get(key), blocks[lang].map.get(key)]
    if (!a || !b) problems.push(`${lang}: ${key} is missing in one language`)
    else if (String(facts(a)) !== String(facts(b))) problems.push(`${lang}: ${key}: ${facts(a)} != ${facts(b)}`)
  }
  const keys = (s) => String(s.match(/^ {2}(?:--[a-z-]+(?: FILE)?|[A-Z][A-Z0-9_]+(?:, [A-Z0-9_]+)*)(?= {2}|$)/gm))
  if (keys(blocks.en.usage) !== keys(blocks[lang].usage)) problems.push(`${lang}: the help lists other settings`)
}
const used = new Set(code.match(/(?<=MESSAGES\[)\w+/g))
for (const [, key, args] of code.matchAll(/\b(?:msg|say|note|die|confirm) ([a-z][a-z0-9_]*)((?: (?:"(?:[^"]|"\$\{[^}]*\}")*"|'[^']*'))*)/g)) {
  used.add(key)
  const message = blocks.en.map.get(key)
  if (!message) { problems.push('undefined: ' + key); continue }
  const wanted = Math.max(0, ...[...message.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1])))
  const given = (args.match(/ (?:"(?:[^"]|"\$\{[^}]*\}")*"|'[^']*')/g) ?? []).length
  if (wanted !== given) problems.push(`${key} needs ${wanted} values and gets ${given}`)
}
for (const key of blocks.en.map.keys()) if (!used.has(key)) problems.push('unused: ' + key)
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
JS

# Values are printed as entered, whatever characters they contain.
[ "$(note config_key 'a&b \1 {2} $(id)')" = "    ${MESSAGES[config_key]%'{1}'}a&b \\1 {2} \$(id)" ] || fail 'a value was changed'
for lang in en ko ja; do
  out=$(ASTROCTL_LANG=$lang bash "$script" --config 2>&1) && fail 'a missing file name was accepted'
  [[ $out == *--config* && $out != *'line '* ]] || fail "$lang: unclear error for a missing file name"
  out=$(ASTROCTL_LANG=$lang bash "$script" --nope 2>&1) && fail 'an unknown option was accepted'
  [[ $out == *': --nope' ]] || fail "$lang: the unknown option is not named"
done
# Values stand where the reader needs them, whatever the word order.
for lang in en ko ja; do (
  "messages_$lang"
  has() { [[ $out =~ $1 ]] || fail "$lang: '$1' is not in: $out"; }
  getent() { echo '192.0.2.55 STREAM'; }
  out=$( (use_tunnel FACTORY 'tunnel.test 35769 10.43.0.77 8777') 2>&1) || true; has 'tunnel\.test.*Local port ?\(8777\).*\(35769\)'
  out=$( (use_tunnel FACTORY 'tunnel.test 35769 127.0.0.1 35769') 2>&1) || true; has 'tunnel\.test.*Local IP ?\(127\.0\.0\.1\).*10\.43\.0\.0/16'
  out=$(msg server_moved second 192.0.2.56:35770); has 'second.*\(192\.0\.2\.56:35770\).*astroctl stop second --wait'
  out=$(msg old_context /home/config astro-wsl)
  if [ "$lang" = en ]; then has 'astro-wsl settings in /home/config'; else has '/home/config (의|の) astro-wsl'; fi

  # The second node reports its errors in the same language. Only the lines of its checks run here.
  sudo() { echo token; }
  NODE2_DISTRO='Node "2"'
  node2_checks() { { echo "ps() { echo $1; }"; node2_input | grep -E '^(set -eu$|export PATH=|[A-Z0-9_]+=|\[ )' | sed "s|/etc/systemd/system/k3s\.service|$2|"; } | env -i "PATH=$PATH" bash -s 2>&1; }
  node2_checks systemd "$tmp/none" || fail "$lang: a ready second node was refused"
  out=$(node2_checks init "$tmp/none") && fail "$lang: a second node without systemd was accepted"
  [ "$out" = "$(msg node2_systemd "$NODE2_DISTRO")" ] || fail "$lang: the second node reports: $out"
  out=$(node2_checks systemd "$tmp") && fail "$lang: a second K3s server was accepted"
  [ "$out" = "$(msg node2_server "$NODE2_DISTRO")" ] || fail "$lang: the second node reports: $out"
); done
# A command that fails without its own message is reported with its line, also when this runs from a pipe.
line=$(grep -nF '; mkdir -p "$WORK")' "$script" | cut -d: -f1)
for run in "bash $script --yes" "cat $script | bash -s -- --yes"; do
  failure=$(env ASTROCTL_LANG=en HOME=/dev/null/x bash -o pipefail -c "$run" 2>&1) && fail 'a failed command was ignored'
  [[ $failure == *"Error: The command on line $line failed."* ]] || fail "wrong message for a failed command: $failure"
done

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

FACTORY_ID=factory SECOND_ID=second
render() {
  kubectl kustomize "$overlays/site-setup" > "$tmp/$1.yaml"
  rename_servers "$tmp/$1.yaml"
  if grep -qE 'image: .*:local|@[A-Z_0-9]+@' "$tmp/$1.yaml"; then fail "$1 has placeholders"; fi
  kubectl patch --local --type=merge -p '{}' -f "$tmp/$1.yaml" -o json | jq -s '[.[] | if .kind == "List" then .items[] else . end]' > "$tmp/$1.json"
}
check() { jq -e "$2" "$tmp/$1.json" >/dev/null || fail "$1: $2"; }
fixed='[.[] | select(.kind == "StatefulSet") | .spec.template.spec.initContainers[] | select(.name == "stage-stop") | .command[2]] | length == 2 and all(startswith("cp -f "))'

registry='.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-router-registry"))) | .data["registry.json"] | fromjson | .servers'
config='.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-api-config"))) | .data["config.json"] | fromjson'

# One server, also when it takes the default ID of the second one.
FACTORY_ID=second SECOND_ID=unused-server
one_overlay "$overlays"
final_overlay "$overlays" site-one node-1 ''
render one
check one "${fixed/length == 2/length == 1}"
check one '[.[] | select(.kind == "StatefulSet") | .metadata.name] == ["second"]'
check one '[.[] | select(.kind == "Service" and (.metadata.name | startswith("unused-server")))] == []'
check one "[${registry}[].server_id] == [\"second\"]"
check one "$config | [.servers[].id] == [\"second\"] and [.callers[].permissions] == [{second: \"operate\"}, {second: \"view\"}]"
if grep -q factory "$tmp/one.yaml"; then fail 'a default ID is left'; fi
FACTORY_ID=factory SECOND_ID=second
check one '[.[] | select(.kind == "Deployment") | .metadata.name] | index("playit-agent-2") == null'

second_overlay "$overlays" 192.0.2.56 35770 10.43.0.78 10.43.0.77
final_overlay "$overlays" site-two node-1 ''
render two
check two "$fixed"
check two '[.[] | select(.kind == "Service" and (.metadata.name | test("^second-(relay|game)$"))) | .spec.ports[0].port] == [35770, 35770]'
check two '.[] | select(.kind == "Service" and .metadata.name == "second-relay") | .spec.clusterIP == "10.43.0.78"'
check two '.[] | select(.kind == "Service" and .metadata.name == "factory-relay") | .spec.clusterIP == "10.43.0.77"'
check two '[.[] | select(.kind == "StatefulSet") | .spec.template.spec.containers[] | select(.name == "game") | .ports[].containerPort] | sort == [35769, 35770]'
check two '[.[] | select(.kind == "StatefulSet") | .spec.replicas] | all(. == 0)'
check two '.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-router-registry"))) | .data["registry.json"] | fromjson | [.servers[].endpoint] == ["192.0.2.55:35769", "192.0.2.56:35770"]'

# IDs may be swapped, and custom IDs reach every resource.
cp "$tmp/two.yaml" "$tmp/swapped.yaml"
(FACTORY_ID=second SECOND_ID=factory; rename_servers "$tmp/swapped.yaml"; rename_servers "$tmp/swapped.yaml")
cmp -s "$tmp/two.yaml" "$tmp/swapped.yaml" || fail 'swapped IDs were mixed up'
FACTORY_ID=my-base-2 SECOND_ID=moon
render custom
if grep -nwE 'factory|second' "$tmp/custom.yaml"; then fail 'a default ID is left'; fi
check custom '[.[] | select(.kind == "StatefulSet") | .metadata.name] | sort == ["moon", "my-base-2"]'
check custom "[${registry}[].server_id] == [\"my-base-2\", \"moon\"]"
check custom "$config | [.servers[].checker_url] == [\"https://my-base-2-checker.astro-servers.svc:8444\", \"https://moon-checker.astro-servers.svc:8444\"]"
FACTORY_ID=factory SECOND_ID=second

# One tunnel with two ports has one Local IP, so one Service serves both.
second_overlay "$overlays" 192.0.2.55 35770 10.43.0.77 10.43.0.77
render shared
check shared '[.[] | select(.kind == "Service" and (.metadata.name | endswith("-relay"))) | {name: .metadata.name, ip: .spec.clusterIP, ports: [.spec.ports[] | [.port, .targetPort]]}] == [{name: "factory-relay", ip: "10.43.0.77", ports: [[35769, "factory"], [35770, "second"]]}]'
check shared "[${registry}[] | [.endpoint, .listener_port]] == [[\"192.0.2.55:35769\", 35769], [\"192.0.2.55:35770\", 35770]]"
# Two tunnels with the same Local IP keep their own public addresses.
second_overlay "$overlays" 192.0.2.56 35770 10.43.0.77 10.43.0.77
render balanced
check balanced '.[] | select(.kind == "Service" and .metadata.name == "factory-relay") | [.spec.ports[].port] == [35769, 35770]'
check balanced "[${registry}[].endpoint] == [\"192.0.2.55:35769\", \"192.0.2.56:35770\"]"
second_overlay "$overlays" 192.0.2.56 35770 10.43.0.78 10.43.0.77

final_overlay "$overlays" site-two node-1 node-2
render nodes
check nodes "$fixed"
check nodes '[.[] | select(.kind == "Deployment" and (.metadata.name | startswith("playit-agent"))) | {(.metadata.name): .spec.template.spec.nodeSelector["kubernetes.io/hostname"]}] | add == {"playit-agent": "node-1", "playit-agent-2": "node-2"}'
check nodes '.[] | select(.kind == "Deployment" and .metadata.name == "astro-router-relay") | .spec.replicas == 2 and .spec.template.spec.affinity.podAntiAffinity != null'

# A rerun must never touch the replica count of a running game.
kept() { drop_documents "$tmp/nodes.yaml" StatefulSet "$@" | awk '/^kind: StatefulSet/{s=1} s && /^  name: /{print $2; s=0}' | sort | xargs; }
[ "$(kept)" = 'factory second' ] || fail 'fresh install lost a StatefulSet'
[ "$(kept factory)" = second ] || fail 'factory would be reapplied'
[ -z "$(kept factory second)" ] || fail 'existing games would be reapplied'

# A stopped game keeps the image it was upgraded to; the other one is left alone.
images() { keep_images "$tmp/nodes.yaml" "$@" | grep -oE 'image: [^ ]*/(astroneer-server|upgraded)@.*' | sort | uniq -c | awk '{print $1, $3}' | sed 's/@.*//' | xargs; }
[ "$(images)" = '2 ghcr.io/birdhimself/astroneer-server' ] || fail 'game images changed on a fresh install'
[ "$(images second=example.test/upgraded@sha256:1)" = '1 example.test/upgraded 1 ghcr.io/birdhimself/astroneer-server' ] ||
  fail 'an upgraded game image was reverted'
[ "$(keep_images "$tmp/nodes.yaml" x=y | cksum)" = "$(drop_documents "$tmp/nodes.yaml" StatefulSet | cksum)" ] || fail 'keep_images changed other text'

# Settings files accept CRLF and the dotted key names, and are never evaluated.
key=$(printf 'a%.0s' {1..64})
printf 'wsl.password = ignored\r\nplayit.agent.key.1= %s\r\nFACTORY_NAME=$(touch %s/pwned)\r\n' "$key" "$tmp" > "$tmp/config"
load_config "$tmp/config"
[ "$PLAYIT_KEY_1" = "$key" ] || fail 'key was not read'
[ "$FACTORY_NAME" = "\$(touch $tmp/pwned)" ] && [ ! -e "$tmp/pwned" ] || fail 'settings were evaluated'
printf 'FACTORY_PASWORD=typo\n' > "$tmp/typo"
rejects load_config "$tmp/typo"
printf 'FACTORY_PASSWORD="join me"\n' > "$tmp/quoted"
load_config "$tmp/quoted"
[ "$FACTORY_PASSWORD" = 'join me' ] || fail 'quotes became part of the password'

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

for id in a my-base-2 abcdefghijklmno; do valid_id "$id" || fail "refused ID: $id"; done
for id in '' A 1a a- -a a--b a_b 'a b' abcdefghijklmnop servers game true n; do rejects valid_id "$id"; done

# The number of servers and their IDs come from the answers, then from the last run.
servers_test() (  # expected settings...
  want=$1; shift
  unset SERVER_COUNT FACTORY_ID SECOND_ID SECOND_NAME SECOND_IP
  ASSUME_YES=yes
  k() { return 1; }
  for setting in "$@"; do eval "$setting"; done
  ask_servers
  [ "${SERVERS[*]}" = "$want" ] || fail "servers are '${SERVERS[*]}', not '$want'"
)
WORK=$tmp/work; mkdir "$WORK"
servers_test factory
servers_test 'factory second' SERVER_COUNT=2
servers_test 'factory second' SECOND_NAME=Moon
servers_test 'factory second' 'k() { return 0; }'
servers_test 'base moon' SERVER_COUNT=2 FACTORY_ID=base SECOND_ID=moon
servers_test base SERVER_COUNT=1 FACTORY_ID=base SECOND_ID=moon
rejects servers_test x SERVER_COUNT=3
rejects servers_test x FACTORY_ID=Bad
rejects servers_test 'same same' SERVER_COUNT=2 FACTORY_ID=same SECOND_ID=same
(SERVER_COUNT=2 FACTORY_ID=base SECOND_ID=moon; save_servers)
servers_test 'base moon'
servers_test base SERVER_COUNT=1
rm "$WORK/servers.env"

# Servers take UDP ports: from two tunnels, or from one tunnel with a range.
tunnel() { printf '{"port_type":"%s","port_count":%s,"display_address":"%s","agent_config":{"fields":[{"name":"local_ip","value":"%s"},{"name":"local_port","value":"%s"}]}}' "$@"; }
tunnels_test() (  # expected count tunnels...
  want=$1 SERVER_COUNT=$2; shift 2
  json="{\"data\":{\"tunnels\":[$(IFS=,; echo "$*")]}}"
  unset FACTORY_IP FACTORY_PORT SECOND_IP SECOND_PORT SECOND_ORIGIN PLAYIT_KEY_2
  curl() { cat >/dev/null; printf '%s' "$json"; }
  getent() { echo '192.0.2.55 STREAM'; }
  find_tunnels
  got="$FACTORY_PORT $FACTORY_ORIGIN${SECOND_PORT:+ $SECOND_PORT $SECOND_ORIGIN}"
  [ "$got" = "$want" ] || fail "ports are '$got', not '$want'"
)
range=$(tunnel udp 2 a.test:3000 10.43.0.3 3000) ranged=$(tunnel udp 2 a.test:3000-3001 10.43.0.3 3000)
single=$(tunnel udp 1 a.test:3000 10.43.0.3 3000) other=$(tunnel udp 1 b.test:4000 10.43.0.4 4000)
tunnels_test '3000 10.43.0.3 3001 10.43.0.3' 2 "$range"
tunnels_test '3000 10.43.0.3 3001 10.43.0.3' 2 "$ranged"
tunnels_test '3000 10.43.0.3 4000 10.43.0.4' 2 "$single" "$other"
tunnels_test '3000 10.43.0.3 4000 10.43.0.4' 2 "$range" "$other"
# Two tunnels share the load by server and may use the same Local IP.
tunnels_test '3000 10.43.0.3 4000 10.43.0.3' 2 "$range" "$(tunnel udp 2 b.test:4000 10.43.0.3 4000)"
tunnels_test '3000 10.43.0.3' 1 "$single" "$other"
rejects tunnels_test '' 2 "$single"
rejects tunnels_test '' 1 "$(tunnel tcp 1 a.test:3000 10.43.0.3 3000)"

# A relay address is freed only when it is wrong or another server needs it.
relays() ( FACTORY_ID=base SECOND_ID=moon FACTORY_ORIGIN=10.43.0.3 SECOND_ORIGIN=$1; shift; stale_relays "$@" | xargs )
[ -z "$(relays 10.43.0.4 base-relay=10.43.0.3 moon-relay=10.43.0.4 astro-api=10.43.0.9 old-relay=10.43.0.8)" ] || fail 'a correct relay would be deleted'
[ "$(relays 10.43.0.4 factory-relay=10.43.0.3 moon-relay=10.43.0.5)" = 'factory-relay moon-relay' ] || fail 'an address stays taken'
[ "$(relays 10.43.0.3 base-relay=10.43.0.3 moon-relay=10.43.0.4)" = moon-relay ] || fail 'an unused relay stays'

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

# Names must be accepted in locales where letters do not sort between space and tilde.
if locale -a | grep -qi '^en_US\.utf-\?8$'; then
  LC_ALL=en_US.UTF-8 bash -c 'source scripts/k3s/ubuntu-setup.sh; PLAYIT_KEY_1=$1 API_HOST=astro.example.test
    FACTORY_IP=192.0.2.55 FACTORY_PORT=35769 FACTORY_ORIGIN=10.43.0.77 FACTORY_NAME="Astroneer factory"; check_values' _ "$key" ||
    fail 'the default name was refused under en_US.UTF-8'
fi

# A rerun must refuse a layout that drops what is already deployed. k() stands in for the cluster.
deployed() (  # objects "running game args"
  objects=$1 live_args=$2
  k() {
    case "$*" in
      *'get namespace'*) echo namespace/astro-servers ;;
      *'get pvc saved-second-0'*) [[ $objects != *pvc* ]] || echo pvc/saved-second-0 ;;
      *'get pvc saved-moon-0'*) [[ $objects != *moon* ]] || echo pvc/saved-moon-0 ;;
      *'get deployment'*) [[ $objects != *agent-2* ]] || echo deployment/playit-agent-2 ;;
      *'get statefulsets'*replicas*) [[ $objects != *running* ]] || printf 'second ' ;;
      *'get statefulsets'*) printf 'factory second %s ' "${objects##*world=}" ;;
      *'get statefulset second'*) printf '%s' "$live_args" ;;
    esac
  }
  check_deployed
)
two() ( SERVERS=(factory second); SECOND_IP=192.0.2.56 SECOND_PORT=35770 SECOND_ORIGIN=10.43.0.78 deployed "$@" )
same='["--public-ip","192.0.2.56","--public-port","35770"]'
unset SECOND_IP SECOND_PORT NODE2_DISTRO
SERVERS=(factory)
deployed none '' || fail 'an empty cluster was refused'
two 'pvc running' "$same" || fail 'an unchanged second server was refused'
two 'pvc running' '["--public-ip","$(PUBLIC_IP)"] [{"name":"PUBLIC_IP","value":"192.0.2.56"},{"name":"SERVER_PORT","value":"35770"}]' ||
  fail 'an address kept in env was refused'
rejects deployed pvc ''
rejects two 'pvc world=moon' ''
rejects deployed agent-2 ''
rejects two 'pvc running' '["--public-ip","192.0.2.56","--public-port","8777"]'

# An unreachable API must not look like an empty cluster.
unreachable() { k() { return 1; }; check_deployed; }
rejects unreachable

# Entered settings survive a game that started before they were written.
ini=$tmp/pod/storage/world/Config/WindowsServer/AstroServerSettings.ini
mkdir -p "$tmp/pod/settings" "$(dirname "$ini")"
printf 'My Server' > "$tmp/pod/settings/name"; printf 8 > "$tmp/pod/settings/players"
printf 'join me' > "$tmp/pod/settings/password"; printf '' > "$tmp/pod/settings/owner"
settings() { node -e "$(settings_script)" "$tmp/pod"; paste -sd'|' "$ini"; }
[ "$(settings)" = '[/Script/Astro.AstroServerSettings]|ServerName=My Server|MaximumPlayerCount=8|ServerPassword=join me' ] || fail 'new settings are wrong'
printf '[/Script/Astro.AstroServerSettings]\r\nPublicIP=192.0.2.55\r\nServerPassword=\r\nConsolePort=1234\r\n[Other]\r\nServerName=x\r\n' > "$ini"
[ "$(settings)" = '[/Script/Astro.AstroServerSettings]|PublicIP=192.0.2.55|ServerPassword=join me|ConsolePort=1234|ServerName=My Server|MaximumPlayerCount=8|[Other]|ServerName=x' ] ||
  fail 'settings were not completed in an existing file'

make_pki "$tmp/pki" astro.example.test >/dev/null
server_certificates "$tmp/pki" base >/dev/null
sum=$(cksum "$tmp/pki/base-checker.crt")
server_certificates "$tmp/pki" base moon >/dev/null
[ "$sum" = "$(cksum "$tmp/pki/base-checker.crt")" ] || fail 'an existing certificate was replaced'
openssl x509 -in "$tmp/pki/moon-checker.crt" -noout -checkhost moon-checker.astro-servers.svc | grep -q 'does match' || fail 'checker name'
[ "$(stat -c %a "$tmp/pki/moon-checker.key")" = 600 ] || fail 'a server key is readable'
[ "$(stat -c %a "$tmp/pki")" = 700 ] && [ "$(stat -c %a "$tmp/pki/ingress.key")" = 600 ] || fail 'key files are readable'
openssl x509 -in "$tmp/pki/ingress.crt" -noout -checkhost astro.example.test | grep -q 'does match' || fail 'ingress name'
echo 'Ubuntu setup checks passed.'
