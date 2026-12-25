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
  out=$( (use_tunnel SERVER_1 'tunnel.test 35769 10.43.0.77 8777') 2>&1) || true; has 'tunnel\.test.*Local port ?\(8777\).*\(35769\)'
  out=$( (use_tunnel SERVER_1 'tunnel.test 35769 127.0.0.1 35769') 2>&1) || true; has 'tunnel\.test.*Local IP ?\(127\.0\.0\.1\).*10\.43\.0\.0/16'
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

# Everything lives in ~/.astroneer. Earlier installers kept three folders directly in the home folder,
# which a run moves together with the paths in the profile of astroctl.
old_home=$tmp/user new_home=$tmp/user/.astroneer
main_at() (  # user-id
  uid=$1 HOME=$old_home
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source "$script"
  id() { echo "$uid"; }
  preflight() { :; }
  collect() { echo "count=$(saved SERVER_COUNT) $WORK $PKI $SITE_HOME"; exit; }
  main
)
mkdir "$old_home"
rejects main_at 0
[ ! -e "$new_home" ] || fail 'a run as root creates folders'
[ "$(main_at 1000)" = "count= $new_home/setup $new_home/pki $new_home/site" ] || fail 'a new installation uses other folders'
[ "$(ls -A "$old_home")" = .astroneer ] || fail 'a new installation leaves files in the home folder'
[ "$(stat -c %a "$new_home")" = 700 ] || fail 'other users can read ~/.astroneer'
rm -r "$new_home"

mkdir -p "$old_home"/{astro-setup,astro-pki,astro-site/cluster}
echo SERVER_COUNT=3 > "$old_home/astro-setup/servers.env"
echo old > "$old_home/astro-pki/operator.token"
(umask 077; mkdir "$new_home")
profile() { printf '{"format":"astroctl/v1","url":"https://astro.example.test","tokenFile":"%s/operator.token","ca":"%s/ingress-ca.crt"}\n' "$1" "$1"; }
(umask 077; profile "$old_home/astro-pki" > "$new_home/auth.json")
out=$(main_at 1000)
[[ $out == *"Moved $old_home/astro-pki to $new_home/pki"* && $out == *'count=3 '* ]] || fail "the old folders are not used: $out"
[ "$(ls -A "$old_home")" = .astroneer ] || fail 'an old folder is left'
[ "$(cat "$new_home/pki/operator.token")" = old ] && [ -d "$new_home/site/cluster" ] || fail 'a moved folder is incomplete'
[ "$(cat "$new_home/auth.json")" = "$(profile "$new_home/pki")" ] || fail 'astroctl looks for its token in the old folder'
[ "$(stat -c %a "$new_home/auth.json")" = 600 ] || fail 'other users can read the profile'
[[ $(main_at 1000) == 'count=3 '* ]] || fail 'a rerun moves the folders again'
# An older script run later creates its folder again. The certificates in use stay.
mkdir "$old_home/astro-pki"; echo other > "$old_home/astro-pki/operator.token"
main_at 1000 >/dev/null
[ "$(cat "$new_home/pki/operator.token" "$old_home/astro-pki/operator.token" | xargs)" = 'old other' ] && [ ! -e "$new_home/pki/astro-pki" ] ||
  fail 'the certificates in use were replaced'

# Stage the site the way astroctl cluster install does.
SITE_HOME=$tmp/home WORK=$tmp/work
mkdir -p "$SITE_HOME/cluster" "$WORK"
cp -r deploy "$SITE_HOME/cluster/deploy"
overlays=$SITE_HOME/cluster/deploy/k3s/overlays
staged=
astroctl() {
  staged=$*
  [ ! -e "$overlays/site" ] || return 0
  mkdir "$overlays/site"
  node - "$SITE_HOME/cluster/deploy/k3s" "$8" "${10}" "${12}" <<'JS'
const fs = require('fs'), [root, publicIp, publicPort, originIp] = process.argv.slice(2)
const site = { publicIp, publicPort, originIp }
const template = fs.readFileSync(root + '/overlays/single-node-playit/site-template.yaml', 'utf8')
fs.writeFileSync(root + '/overlays/site/kustomization.yaml',
  template.replace(/\$\$|\$\{(\w+)\}/g, (m, key) => (m === '$$' ? '$' : site[key])))
const data = JSON.parse(fs.readFileSync(root + '/base/management/registry.json', 'utf8'))
Object.assign(data.servers[0], { endpoint: publicIp + ':' + publicPort, listener_port: Number(publicPort), game_service_port: Number(publicPort) })
fs.writeFileSync(root + '/overlays/site/registry.json', JSON.stringify(data))
fs.writeFileSync(root + '/overlays/site/settings.json', JSON.stringify({ ...site, publicPort: Number(publicPort) }))
JS
}

forget() { local v; for v in "${!SERVER_@}"; do [[ $v != SERVER_[0-9]* ]] || unset "$v"; done; }

# Choose servers as "id ip port origin".
choose() {
  local n=0 id ip port origin server
  forget
  SERVERS=()
  for server in "$@"; do
    n=$((n + 1)); read -r id ip port origin <<< "$server"
    SERVERS+=("$id")
    printf -v "SERVER_${n}_IP" %s "$ip"; printf -v "SERVER_${n}_PORT" %s "$port"; printf -v "SERVER_${n}_ORIGIN" %s "$origin"
  done
  SERVER_COUNT=$n
}
render() {  # name servers...
  local name=$1; shift
  choose "$@"
  stage_site > "$tmp/$name.log"
  if grep -qE 'image: .*:local|@[A-Z_0-9]+@' "$WORK/site.yaml"; then fail "$name has placeholders"; fi
  cp "$WORK/site.json" "$tmp/$name.json"
}
check() { jq -e ".items | ($2)" "$tmp/$1.json" >/dev/null || fail "$1: $2"; }
sets='[.[] | select(.kind == "StatefulSet")]'
relay_ports='[.[] | select(.kind == "Service" and (.metadata.name | endswith("-relay"))) | {name: .metadata.name, ip: .spec.clusterIP, ports: [.spec.ports[] | [.port, .targetPort]]}]'
registry='.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-router-registry"))) | .data["registry.json"] | fromjson | .servers'
config='.[] | select(.kind == "ConfigMap" and (.metadata.name | startswith("astro-api-config"))) | .data["config.json"] | fromjson'
API_HOST=astro.example.test NODE1_NAME=node-1 NODE2_NAME=
one='factory 192.0.2.55 35769 10.43.0.77' two='second 192.0.2.56 35770 10.43.0.78'

# One server, also when it takes the default ID of the second one.
render one "${one/factory/second}"
check one "$sets | [.[].metadata.name] == [\"second\"]"
check one "[${registry}[].server_id] == [\"second\"]"
check one "$config | [.servers[].id] == [\"second\"] and [.callers[].permissions] == [{second: \"operate\"}, {second: \"view\"}]"
check one '[.[] | select(.kind == "Deployment") | .metadata.name] | index("playit-agent-2") == null'
if grep -q factory "$tmp/one.json"; then fail 'a default ID is left'; fi

# Every server gets the same objects, whatever its number.
render two "$one" "$two"
check two "$sets | length == 2 and all(.spec.replicas == 0)"
check two "$sets"' | map(.spec.template.spec.initContainers[] | select(.name == "stage-stop") | .command[2]) | length == 2 and all(startswith("cp -f "))'
check two "$sets"' | map([.metadata.name, .spec.serviceName, .spec.selector.matchLabels["app.kubernetes.io/instance"], .spec.template.metadata.labels["app.kubernetes.io/instance"],
  (.spec.template.spec.volumes[] | select(.name == "checker-health-tls") | .secret.secretName),
  (.spec.template.spec.containers[] | select(.name == "game") | .ports[].containerPort),
  (.spec.template.spec.initContainers[] | select(.name == "configure-game") | .env[].value)]) ==
  [["factory", "factory-pods", "factory", "factory", "factory-checker-health-tls", 35769, "192.0.2.55", "35769"],
   ["second", "second-pods", "second", "second", "second-checker-health-tls", 35770, "192.0.2.56", "35770"]]'
check two '[.[] | select(.kind == "Service" and .metadata.namespace == "astro-servers") | [.metadata.name, .spec.selector["app.kubernetes.io/instance"], (.spec.ports // [] | map(.port))]] | sort ==
  [["factory-checker", "factory", [8443, 8444]], ["factory-game", "factory", [35769]], ["factory-pods", "factory", []],
   ["second-checker", "second", [8443, 8444]], ["second-game", "second", [35770]], ["second-pods", "second", []]]'
check two "$relay_ports"' == [{name: "factory-relay", ip: "10.43.0.77", ports: [[35769, "factory"]]}, {name: "second-relay", ip: "10.43.0.78", ports: [[35770, "second"]]}]'
check two "[${registry}[] | [.server_id, .policy, .endpoint, .listener_port, .game_service_port]] == [[\"factory\", \"on_demand\", \"192.0.2.55:35769\", 35769, 35769], [\"second\", \"on_demand\", \"192.0.2.56:35770\", 35770, 35770]]"

# A failure of kubectl stops the run, because its list of objects may be incomplete.
(
  kubectl() { command kubectl "$@"; return 1; }
  rejects place_servers "$WORK/site.yaml" "$tmp/partial.json" "$one"
)

# A rerun repeats the address the site was created with and still applies the new one.
render moved "factory 192.0.2.99 40000 10.43.0.99" "$two"
[[ $staged == *'--public-ip 192.0.2.55 --public-port 35769 --origin-ip 10.43.0.77' ]] || fail "the site is staged with: $staged"
check moved "$relay_ports"' | .[0] == {name: "factory-relay", ip: "10.43.0.99", ports: [[40000, "factory"]]}'

# IDs may be swapped. Host and node names that contain a default ID stay as they are.
API_HOST=factory.second.example.test NODE1_NAME=second NODE2_NAME=factory-pc
render custom "second ${one#* }" "factory ${two#* }"
check custom "[${registry}[] | [.server_id, .listener_port]] == [[\"second\", 35769], [\"factory\", 35770]]"
render custom "my-base-2 ${one#* }" "moon ${two#* }"
check custom '.[] | select(.kind == "Ingress") | [.spec.rules[0].host, .spec.tls[0].hosts[0]] == ["factory.second.example.test", "factory.second.example.test"]'
check custom '[.[] | select(.kind == "Deployment" and (.metadata.name | startswith("playit-agent"))) | {(.metadata.name): .spec.template.spec.nodeSelector["kubernetes.io/hostname"]}] | add == {"playit-agent": "second", "playit-agent-2": "factory-pc"}'
check custom '.[] | select(.kind == "Deployment" and .metadata.name == "astro-router-relay") | .spec.replicas == 2 and .spec.template.spec.affinity.podAntiAffinity != null'
check custom "$config | [.servers[].checker_url] == [\"https://my-base-2-checker.astro-servers.svc:8444\", \"https://moon-checker.astro-servers.svc:8444\"]"
if jq . "$tmp/custom.json" | grep -vE 'factory\.second\.example\.test|"kubernetes.io/hostname"' | grep -wE 'factory|second'; then fail 'a default ID is left'; fi
API_HOST=astro.example.test NODE1_NAME=node-1 NODE2_NAME=node-2

# Ports of one tunnel, and tunnels with the same Local IP, share one Service.
render shared "$one" 'second 192.0.2.55 35770 10.43.0.77' 'moon 192.0.2.56 4000 10.43.0.78' 'mars 192.0.2.56 4001 10.43.0.77'
check shared "$relay_ports"' == [{name: "factory-relay", ip: "10.43.0.77", ports: [[35769, "factory"], [35770, "second"], [4001, "mars"]]}, {name: "moon-relay", ip: "10.43.0.78", ports: [[4000, "moon"]]}]'
check shared '[.[] | select(.kind == "Service") | .spec.ports // [] | map(.name) | length == (unique | length)] | all'

# There is no fixed number of servers. Everything that lists servers lists all of them.
many=(); for ((n = 1; n <= ROUTER_LIMIT; n++)); do many+=("world-$n 192.0.2.$((n % 4 + 1)) $((30000 + n)) 10.43.7.$((n % 4 + 1))"); done
render many "${many[@]}"
all="([range(1; $ROUTER_LIMIT + 1) | \"world-\\(.)\"] | sort)"
check many "$sets | [.[].metadata.name] | sort == $all"
check many "[${registry}[].server_id] | sort == $all"
check many "$config | [.servers[].id] | sort == $all"
check many '[.[] | select(.kind == "Deployment" and .metadata.name == "astro-router-relay") | .spec.template.spec.containers[0].ports[].name] | sort == '"$all"
check many '[.[] | select(.kind == "Role") | .rules[].resourceNames // empty | select(any(test("world-1$")))] | length == 3 and all(length == '"$ROUTER_LIMIT)"
check many '[.[] | select(.kind == "Role") | .rules[].resourceNames // empty | select(any(test("world-1-0$")))] | length == 1 and all(length == '"$ROUTER_LIMIT)"
check many '[.[] | select(.kind == "NetworkPolicy") | (.spec.ingress // [], .spec.egress // [])[] | .ports // [] | map(.port) | select(index("world-1"))] | length == 5 and all(sort == '"$all)"
if grep -qwE 'factory|second' "$tmp/many.json"; then fail 'a default ID is left'; fi

# A rerun must never touch the replica count of a running game.
render nodes "$one" "$two"
kept() { drop_objects "$tmp/nodes.json" StatefulSet "$@" | jq -r '.items[] | select(.kind == "StatefulSet") | .metadata.name' | sort | xargs; }
[ "$(kept)" = 'factory second' ] || fail 'fresh install lost a StatefulSet'
[ "$(kept factory)" = second ] || fail 'factory would be reapplied'
[ -z "$(kept factory second)" ] || fail 'existing games would be reapplied'
[ "$(drop_objects "$tmp/nodes.json" StatefulSet factory second | jq '.items | length')" = "$(jq '.items | length - 2' "$tmp/nodes.json")" ] || fail 'other objects were dropped'

# A stopped game keeps the image it was upgraded to; the other one is left alone.
images() { keep_images "$tmp/nodes.json" "$@" | jq -r '.items[] | select(.kind == "StatefulSet") | .spec.template.spec.containers[] | select(.name == "game") | .image | sub("@.*"; "")' | xargs; }
[ "$(images)" = 'ghcr.io/birdhimself/astroneer-server ghcr.io/birdhimself/astroneer-server' ] || fail 'game images changed on a fresh install'
[ "$(images second=example.test/upgraded@sha256:1 factory=)" = 'ghcr.io/birdhimself/astroneer-server example.test/upgraded' ] ||
  fail 'an upgraded game image was reverted'
[ "$(keep_images "$tmp/nodes.json" x=y | cksum)" = "$(drop_objects "$tmp/nodes.json" StatefulSet | cksum)" ] || fail 'keep_images changed something else'

# Settings files accept CRLF and the dotted key names, and are never evaluated.
key=$(printf 'a%.0s' {1..64})
printf 'wsl.password = ignored\r\nplayit.agent.key.1= %s\r\nSERVER_1_NAME=$(touch %s/pwned)\r\n' "$key" "$tmp" > "$tmp/config"
load_config "$tmp/config"
[ "$PLAYIT_KEY_1" = "$key" ] || fail 'key was not read'
[ "$SERVER_1_NAME" = "\$(touch $tmp/pwned)" ] && [ ! -e "$tmp/pwned" ] || fail 'settings were evaluated'
for typo in FACTORY_PASWORD SERVER_1_PASWORD SERVER_0_NAME SERVER_01_NAME SERVER__NAME; do
  echo "$typo=typo" > "$tmp/typo"
  rejects load_config "$tmp/typo"
done
printf 'SERVER_100_PASSWORD="join me"\n' > "$tmp/quoted"
load_config "$tmp/quoted"
[ "$SERVER_100_PASSWORD" = 'join me' ] || fail 'quotes became part of the password'
unset SERVER_100_PASSWORD

# Settings files of earlier installers name the first two servers.
(
  forget
  printf 'FACTORY_NAME=Old\nFACTORY_MAX_PLAYERS=4\nSECOND_OWNER=me\nSERVER_1_MAX_PLAYERS=5\n' > "$tmp/old"
  load_config "$tmp/old"; use_old_names
  [ "$SERVER_1_NAME $SERVER_1_MAX_PLAYERS $SERVER_2_OWNER" = 'Old 5 me' ] || fail 'settings of an earlier installer were lost'
)

choose "$one"
# shellcheck disable=SC2034
check_values
rejects eval 'PLAYIT_KEY_1=short; check_values'
rejects eval 'SERVER_1_PORT=70000; check_values'
rejects eval 'SERVER_1_ORIGIN=192.168.0.2; check_values'
rejects eval 'choose "$one" "${two/35770/35769}"; check_values'
rejects eval 'choose "$one" "$two" "moon 192.0.2.57 35771 192.168.0.2"; check_values'
rejects eval 'API_HOST="bad host"; check_values'
rejects use_tunnel SERVER_1 'example.invalid 35769 10.43.0.77 8777'

for id in a my-base-2 abcdefghijklmno true n; do valid_id "$id" || fail "refused ID: $id"; done
for id in '' A 1a a- -a a--b a_b 'a b' abcdefghijklmnop; do rejects valid_id "$id"; done

# The number of servers and their IDs come from the answers, then from the last run.
servers_test() (  # expected settings...
  want=$1; shift
  forget; unset SERVER_COUNT SERVERS
  ASSUME_YES=yes
  k() { return 1; }
  kubectl() { :; }
  for setting in "$@"; do eval "$setting"; done
  ask_servers
  [ "${SERVERS[*]}" = "$want" ] || fail "servers are '${SERVERS[*]}', not '$want'"
)
servers_test factory
servers_test 'factory second' SERVER_COUNT=2
servers_test 'factory second' SERVER_2_NAME=Moon
servers_test 'factory second' 'k() { return 0; }'
servers_test 'factory second server-3 server-4' SERVER_4_NAME=Moon
servers_test 'second server-2' SERVER_COUNT=2 SERVER_1_ID=second
servers_test 'base moon mars' SERVER_COUNT=3 SERVER_1_ID=base SERVER_2_ID=moon SERVER_3_ID=mars
servers_test base SERVER_COUNT=1 SERVER_1_ID=base SERVER_2_ID=moon
servers_test "factory second $(seq -s ' ' -f 'server-%g' 3 100)" SERVER_COUNT=100
for count in 0 -1 01 1.5 two $((ROUTER_LIMIT + 1)) 99999999999999999999; do rejects servers_test x "SERVER_COUNT=$count"; done
rejects servers_test x SERVER_1_ID=Bad
rejects servers_test 'same same' SERVER_COUNT=2 SERVER_1_ID=same SERVER_2_ID=same
(choose "base ${one#* }" "moon ${two#* }" 'mars 192.0.2.56 4000 10.43.0.78'; save_servers)
servers_test 'base moon mars'
servers_test base SERVER_COUNT=1
servers_test 'base moon mars server-4' SERVER_COUNT=4
servers_test 'base moon mars venus' SERVER_4_ID=venus
rm "$WORK/servers.env"

# A wrong answer is asked again, a wrong setting stops the run.
answers_test() (  # expected answers...
  want=$1; shift
  answers=("$@")
  forget; unset SERVER_COUNT SERVERS
  ASSUME_YES=no
  k() { return 1; }
  ask() { [ -z "${!1:-}" ] || return 0; [ ${#answers[@]} -gt 0 ] || exit 3; printf -v "$1" %s "${answers[0]:-$3}"; answers=("${answers[@]:1}"); }
  ask_servers > /dev/null
  [ "${SERVERS[*]}" = "$want" ] || fail "servers are '${SERVERS[*]}', not '$want'"
)
answers_test 'base moon' two 2 Base game base base moon
answers_test 'factory second server-3' 3 '' '' ''
(
  SERVERS=(base)
  for id in servers game; do [[ $(id_problem "$id") == *" $id is reserved"* ]] || fail "the reserved ID $id is not explained"; done
  [[ $(id_problem moon-) == *'come last'* && $(id_problem base) == *'already used'* && -z $(id_problem moon) ]] || fail 'a wrong ID is not explained'
)
game_test() (  # expected-result given-settings answers...
  want=$1 given=$2; shift 2
  answers=("$@")
  forget; SERVERS=(factory) ASSUME_YES=no
  eval "$given"
  # Give the answers in order. An empty one takes the default.
  ask() { [ -z "${!1:-}" ] || return 0; [ ${#answers[@]} -gt 0 ] || exit 3; printf -v "$1" %s "${answers[0]:-$3}"; answers=("${answers[@]:1}"); }
  ask_game 1 > "$tmp/asked"
  got="$SERVER_1_NAME|$SERVER_1_PASSWORD|$SERVER_1_OWNER|$SERVER_1_MAX_PLAYERS"
  [ "$got" = "$want" ] && [ ${#answers[@]} = 0 ] || fail "the game settings are '$got', not '$want'"
)
game_test 'Astroneer factory|||8' '' '' '' '' ''
game_test 'Base|join me|me|4' '' '서버' Base '암호' 'join me' me 9 0 four 4
[ "$(grep -c SERVER_1_ "$tmp/asked")" = 5 ] || fail 'a wrong answer is not explained'
if grep -q '암호' "$tmp/asked"; then fail 'a password is shown'; fi
game_test 'Base|||4' 'SERVER_1_NAME=Base SERVER_1_MAX_PLAYERS=4' '' ''
rejects game_test '' SERVER_1_MAX_PLAYERS=9 '' '' '' 8
rejects game_test '' SERVER_1_NAME='서버' Base '' '' 8

# The questions already look at the cluster, also in a shell opened before the first installation.
found=$(unset KUBECONFIG; HOME=$tmp WORK=$tmp/main; preflight() { :; }; collect() { bash -c 'echo "$KUBECONFIG"'; exit; }; main)
[ "$found" = "$tmp/.kube/config" ] || fail "the questions use the kubeconfig '$found'"
# Without node 2 its tunnel is missing, so name the cause before asking for tunnels.
(
  k() { [[ $* == *'get deployment playit-agent-2'* ]]; }
  ask_servers() { :; }
  check_node2() { :; }
  PLAYIT_KEY_1=$key API_HOST=astro.example.test WSL=yes NODE2_DISTRO=
  [[ $( (ASSUME_YES=yes; collect) 2>&1) == *'NODE2_DISTRO and PLAYIT_KEY_2'* ]] || fail 'a run without questions does not name node 2'
  answers=('' node-2)
  ask() { printf -v "$1" %s "${answers[0]}"; answers=("${answers[@]:1}"); }
  ASSUME_YES=no
  ask_valid NODE2_DISTRO question '' node2_problem > "$tmp/node2"
  [ "$NODE2_DISTRO" = node-2 ] && grep -q 'NODE2_DISTRO and PLAYIT_KEY_2' "$tmp/node2" || fail 'node 2 is not asked again'
)
(k() { return 1; }; [ -z "$(node2_problem '')" ]) || fail 'a new installation needs node 2'

# Servers take UDP ports: from several tunnels, or from one tunnel with a range.
tunnel() { printf '{"port_type":"%s","port_count":%s,"display_address":"%s","agent_config":{"fields":[{"name":"local_ip","value":"%s"},{"name":"local_port","value":"%s"}]}}' "$@"; }
list() { printf '{"data":{"tunnels":[%s]}}' "$(IFS=,; echo "$*")"; }
tunnels_test() (  # expected ids tunnels...
  want=$1; read -ra SERVERS <<< "$2"; shift 2
  SERVER_COUNT=${#SERVERS[@]} json=$(list "$@")
  forget
  PLAYIT_KEY_1=1 PLAYIT_KEY_2=${second_agent:+2}
  curl() { if [ "$(cat)" = 'Authorization: Agent-Key 2' ]; then printf %s "$second_agent"; else printf %s "$json"; fi; }
  k() { [ -n "${live:-}" ] && [[ $* == *" ${live%=*}-game "* ]] && printf %s "${live#*=}"; }
  getent() { echo '192.0.2.55 STREAM'; }
  if [ -n "${preset:-}" ]; then eval "$preset"; fi
  find_tunnels
  got=$(for ((n = 1; n <= SERVER_COUNT; n++)); do setting "$n" PORT; printf ' '; setting "$n" ORIGIN; printf ' '; done)
  [ "$got" = "$want " ] || fail "ports are '$got', not '$want'"
)
second_agent=
range=$(tunnel udp 2 a.test:3000 10.43.0.3 3000) ranged=$(tunnel udp 2 a.test:3000-3001 10.43.0.3 3000)
single=$(tunnel udp 1 a.test:3000 10.43.0.3 3000) other=$(tunnel udp 1 b.test:4000 10.43.0.4 4000)
tunnels_test '3000 10.43.0.3 3001 10.43.0.3' 'a b' "$range"
tunnels_test '3000 10.43.0.3 3001 10.43.0.3' 'a b' "$ranged"
tunnels_test '3000 10.43.0.3 4000 10.43.0.4' 'a b' "$single" "$other"
tunnels_test '3000 10.43.0.3 4000 10.43.0.4 3001 10.43.0.3' 'a b c' "$range" "$other"
# Tunnels share the load by server and may use the same Local IP.
tunnels_test '3000 10.43.0.3 4000 10.43.0.3' 'a b' "$range" "$(tunnel udp 2 b.test:4000 10.43.0.3 4000)"
tunnels_test '3000 10.43.0.3' a "$single" "$other"
rejects tunnels_test '' 'a b' "$single"
rejects tunnels_test '' 'a b' "$single" "$(tunnel udp 1 b.test:3000 10.43.0.4 3000)"
rejects tunnels_test '' a "$(tunnel tcp 1 a.test:3000 10.43.0.3 3000)"
[[ $( (tunnels_test '' 'a b c' "$range") 2>&1) == *'3 UDP ports'*'has 2.'*SERVER_COUNT* ]] || fail 'the missing ports are not counted'
# A given address is used as it is, and its port is not given to another server.
preset='SERVER_2_IP=192.0.2.9 SERVER_2_PORT=3000 SERVER_2_ORIGIN=10.43.0.9' \
  tunnels_test '3001 10.43.0.3 3000 10.43.0.9' 'a b' "$range"
# With two agents, the servers alternate between them.
second_agent=$(list "$(tunnel udp 2 c.test:5000 10.43.0.5 5000)")
tunnels_test '3000 10.43.0.3 5000 10.43.0.5 3001 10.43.0.3' 'a b c' "$range"
tunnels_test '3000 10.43.0.3 5000 10.43.0.5 5001 10.43.0.5' 'a b c' "$single"
second_agent=
# A server keeps its port when tunnels or servers are added, also after an earlier installer.
(choose 'a 192.0.2.55 3000 10.43.0.3' 'b 192.0.2.55 3001 10.43.0.3'; save_servers)
tunnels_test '3000 10.43.0.3 3001 10.43.0.3 4000 10.43.0.4' 'a b c' "$other" "$range"
tunnels_test '3001 10.43.0.3 3000 10.43.0.3' 'b a' "$range"
rm "$WORK/servers.env"
live=second=4000 tunnels_test '3000 10.43.0.3 4000 10.43.0.4 3001 10.43.0.3' 'factory second c' "$range" "$other"
live=factory=4000 tunnels_test '4000 10.43.0.4 3000 10.43.0.3' 'factory c' "$range" "$other"

# A relay address is freed only when it is wrong or another server needs it.
relays() ( stale_relays "$tmp/$1.json" "${@:2}" | xargs )
render relays "base ${one#* }" "moon ${two#* }"
[ -z "$(relays relays base-relay=10.43.0.77 moon-relay=10.43.0.78 astro-api=10.43.0.9 old-relay=10.43.0.8)" ] || fail 'a correct relay would be deleted'
[ "$(relays relays factory-relay=10.43.0.77 moon-relay=10.43.0.5)" = 'factory-relay moon-relay' ] || fail 'an address stays taken'
[ "$(relays shared factory-relay=10.43.0.77 second-relay=10.43.0.79)" = second-relay ] || fail 'an unused relay stays'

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

# K3s has to allow more Pods only when there are many servers.
pods_test() (
  SERVER_COUNT=$1 NODE2_DISTRO='' HOME=$tmp
  k3s() { echo "$K3S_VERSION"; }
  put() { echo "$1 $2: $(cat)"; }
  sudo() { echo "$*"; }
  sync_kubeconfig() { :; }
  wait_for() { :; }
  install_k3s
)
touch "$tmp/.bashrc"
[[ $(pods_test 100) == *'config.yaml.d/astro-max-pods.yaml 644: kubelet-arg+: [max-pods=250]'*'systemctl restart k3s'* ]] || fail 'K3s does not allow enough Pods'
[[ $(pods_test 2) != *max-pods* ]] || fail 'K3s is restarted without need'

# Names must be accepted in locales where letters do not sort between space and tilde.
if locale -a | grep -qi '^en_US\.utf-\?8$'; then
  [ -z "$(LC_ALL=en_US.UTF-8 bash -c 'source scripts/k3s/ubuntu-setup.sh; text_problem "Astroneer factory" SERVER_1_NAME')" ] ||
    fail 'the default name was refused under en_US.UTF-8'
fi

# A rerun must refuse a layout that drops what is already deployed. k() stands in for the cluster.
deployed() (  # objects "running game args". An object pvc is the world of second, world=ID another one.
  objects=$1 live_args=$2
  k() {
    case "$*" in
      *'get namespace'*) echo namespace/astro-servers ;;
      *'get pvc'*)
        [[ $objects != *pvc* ]] || printf 'saved-second-0 '
        [[ $objects != *world=* ]] || printf 'saved-%s-0 ' "${objects##*world=}"
        printf 'saved-factory-0 other-data ' ;;
      *'get deployment'*) [[ $objects != *agent-2* ]] || echo deployment/playit-agent-2 ;;
      *'get statefulsets'*replicas*) [[ $objects != *running* ]] || printf 'second ' ;;
      *'get statefulset second'*) printf '%s' "$live_args" ;;
    esac
  }
  check_deployed
)
two() ( choose "$one" "$two"; deployed "$@" )
same='["--public-ip","192.0.2.56","--public-port","35770"]'
unset NODE2_DISTRO
choose "$one"
deployed none '' || fail 'an empty cluster was refused'
two 'pvc running' "$same" || fail 'an unchanged second server was refused'
two 'pvc running' '["--public-ip","$(PUBLIC_IP)"] [{"name":"PUBLIC_IP","value":"192.0.2.56"},{"name":"SERVER_PORT","value":"35770"}]' ||
  fail 'an address kept in env was refused'
rejects deployed pvc ''
rejects two 'pvc world=moon' ''
[[ $( (deployed world=my-base-2 '') 2>&1) == *'server my-base-2 is missing'* ]] || fail 'a world without a StatefulSet is not named'
rejects deployed agent-2 ''
rejects two 'pvc running' '["--public-ip","192.0.2.56","--public-port","8777"]'

# Applying a running game again would scale it to 0, so only the stopped one is applied.
(
  choose "$one" "$two"
  WORK=$tmp/deploy NODE2_NAME=''
  mkdir "$WORK"
  set_of() { printf '{"kind":"StatefulSet","metadata":{"name":"%s"},"spec":{"template":{"spec":{"containers":[{"name":"game","image":"new"}]}}}}' "$1"; }
  printf '{"items":[%s,%s]}' "$(set_of factory)" "$(set_of second)" > "$WORK/site.json"
  k() {
    case "$*" in
      *'get namespace'*) echo namespace/astro-servers ;;
      *'get statefulsets'*replicas*) printf 'second ' ;;
      *'get statefulsets'*) printf 'factory=upgraded second=upgraded ' ;;
      *'get statefulset second'*) printf '%s' "$same" ;;
      'apply -f '*) cp "$3" "$WORK/applied.json" ;;
    esac
  }
  deploy > "$WORK/log"
  [ "$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).items.map((o) => o.metadata.name + "=" + o.spec.template.spec.containers[0].image).join()' "$WORK/applied.json")" = factory=upgraded ] ||
    fail 'a running game is applied again or an upgraded image is lost'
  grep -q 'servers (second).*disconnected' "$WORK/log" || fail 'the players of a running game are not mentioned'
)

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

# An interrupted run may leave server certificates of a CA that is created again.
mkdir "$tmp/pki.tmp"; touch "$tmp/pki.tmp/base-checker.crt" "$tmp/pki.tmp/base-checker.key"
make_pki "$tmp/pki" astro.example.test >/dev/null
[ ! -e "$tmp/pki/base-checker.crt" ] || fail 'a certificate of an interrupted run is kept'
server_certificates "$tmp/pki" base >/dev/null
sum=$(cksum "$tmp/pki/base-checker.crt")
server_certificates "$tmp/pki" base moon >/dev/null
[ "$sum" = "$(cksum "$tmp/pki/base-checker.crt")" ] || fail 'an existing certificate was replaced'
openssl x509 -in "$tmp/pki/moon-checker.crt" -noout -checkhost moon-checker.astro-servers.svc | grep -q 'does match' || fail 'checker name'
[ "$(stat -c %a "$tmp/pki/moon-checker.key")" = 600 ] || fail 'a server key is readable'
[ "$(stat -c %a "$tmp/pki")" = 700 ] && [ "$(stat -c %a "$tmp/pki/ingress.key")" = 600 ] || fail 'key files are readable'
openssl x509 -in "$tmp/pki/ingress.crt" -noout -checkhost astro.example.test | grep -q 'does match' || fail 'ingress name'

# The first request after an update of the API may still go to the old Pod.
login_test() (  # number of failing requests
  left=$1 PKI=$tmp API_HOST=astro.example.test
  curl() { :; }
  sleep() { :; }
  astroctl() { [ "$1" = list ] || left=$((left - 1)); [ $left -lt 0 ]; }  # list works only after signing in
  login > /dev/null
)
login_test 0 && login_test 1 || fail 'one failed request stops the installation'
rejects login_test 2

# The final check reports every address, also when one of them is silent.
node -e 'const s = require("dgram").createSocket("udp4"); s.on("message", (m, r) => s.send(m, r.port, r.address)); s.bind(0, "127.0.0.1", () => console.log(s.address().port)); setTimeout(() => process.exit(), 15000)' > "$tmp/echo" &
until [ -s "$tmp/echo" ]; do sleep 0.1; done
[ "$(probe_public '127.0.0.1 9' "127.0.0.1 $(cat "$tmp/echo")" | xargs)" = '0 15' ] || fail 'replies are counted wrong'
kill $!
echo 'Ubuntu setup checks passed.'
