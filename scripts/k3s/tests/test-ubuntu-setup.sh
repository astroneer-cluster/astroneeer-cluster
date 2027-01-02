#!/usr/bin/env bash
# Render every layout the Ubuntu installer can produce and check its input handling.
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
# Keep kubectl away from the cluster of this computer.
export ASTROCTL_LANG=en KUBECONFIG=/dev/null
unset XDG_CONFIG_HOME
# shellcheck source=scripts/k3s/ubuntu-setup.sh
source scripts/k3s/ubuntu-setup.sh

fail() { echo "FAIL: $*" >&2; exit 1; }
[[ $API_DIGEST == sha256:1ae957a51c54f62657fe7e057d24f1b042685aa0ab829851c76483d980f3559d ]] ||
  fail 'the installer must use the verified astro-api v0.3.0 image'
[[ $ROUTER_DIGEST == sha256:5b6372dbcb90da483dff7321945bca293700348ff89adfe917960982cc94055c ]] ||
  fail 'the installer must use the verified astro-router v0.4.0 image'
[[ $CHECKER_DIGEST == sha256:67ccfe3903904d111a91596b3a4dab2668f088aa2c66a649cc8c9a3afb9c67ff ]] ||
  fail 'the installer must use the verified astro-checker v0.3.0 image'
for tool in node jq kubectl openssl; do command -v $tool >/dev/null || fail "$tool is required"; done
rejects() { if ("$@") >/dev/null 2>&1; then fail "accepted: $*"; fi; }

# Publish a complete owner-only template once, even with competing creators.
(
  HOME=$tmp/env-user CONFIG='' API_HOST=from-shell.test
  settings=$HOME/.astroneer/.env
  mkdir -p "$HOME/.astroneer"
  main --help > /dev/null
  [ ! -e "$settings" ] || fail 'help created a settings file'
  (
    WORK=$HOME/.astroneer/setup
    id() { echo 1000; }
    move_old_folders() { :; }
    select_host() { :; }
    preflight() { exit 7; }
    main
  ) > /dev/null 2>&1 && fail 'failed preflight accepted'
  [ ! -e "$settings" ] || fail 'failed preflight created a settings file'
  jobs=()
  for _ in {1..8}; do
    create_settings &
    jobs+=("$!")
  done
  for pid in "${jobs[@]}"; do wait "$pid"; done
  [ "$(stat -c %a "$settings")" = 600 ] || fail 'wrong permissions on the settings template'
  printf 'SUDO_PASSWORD=\nAPI_HOST=\nASTROCTL_LANG=\n' | cmp - "$settings" || fail 'wrong settings template'
  read_settings > /dev/null
  [ "$API_HOST" = from-shell.test ] && [ "$ASTROCTL_LANG" = en ] || fail 'a blank setting replaced the environment'
  printf 'API_HOST=from-file.test\nASTROCTL_LANG=ja\n' > "$settings"
  create_settings
  read_settings > /dev/null
  [ "$API_HOST" = from-file.test ] && [ "$ASTROCTL_LANG" = en ] || fail 'the installer lost its settings or changed its own language'
  CONFIG=$tmp/selected
  echo API_HOST=selected.test > "$CONFIG"
  read_settings > /dev/null
  [ "$API_HOST" = selected.test ] || fail 'the template overrode --config'
  rm "$settings"
  ln -s "$HOME/missing" "$settings"
  create_settings
  [ -L "$settings" ] && [ ! -e "$HOME/missing" ] || fail 'the installer followed a dangling link'
  echo kept > "$HOME/missing"
  create_settings
  [ -L "$settings" ] && grep -qx kept "$HOME/missing" || fail 'the installer replaced a link or its target'
)

# An interactive create appends to the inventory. Older .env values cannot choose
# another endpoint for the new game or change the ID of a previous one.
(
  WORK=$tmp/add; mkdir "$WORK"
  printf 'SERVER_COUNT=1\nSERVER_1_ID=base\nPORT_base=8777\nRETIRED_old=8778\n' > "$WORK/servers.env"
  printf 'PLAYIT=no\nCONNECTION_base=server\nADDRESS_base=192.168.1.9\n' > "$WORK/network.env"
  ADD_SERVER=moon WSL=no SERVER_COUNT=1 SERVER_2_IP=203.0.113.99 SERVER_2_PORT=8888
  host_ip() { echo 192.168.1.9; }
  port_used() { return 1; }
  ask() {
    [ -z "${!1:-}" ] || return 0
    [ "${#answers[@]}" -gt 0 ] || fail "unexpected question: $2"
    printf -v "$1" %s "${answers[0]:-$3}"
    answers=("${answers[@]:1}")
  }
  list_tunnels() {
    echo 'wrong.test 9000 10.43.0.201 9000'
    echo 'right.test 9000 10.43.0.202 9000'
    echo 'right.test 8777 10.43.0.202 8777'
    echo 'right.test 8778 10.43.0.202 8778'
  }
  getent() { if [ "$2" = right.test ]; then echo '198.51.100.4 STREAM'; else echo '198.51.100.5 STREAM'; fi; }
  fake_key=$(printf '%064d' 1)
  second_key=$(printf '%064d' 2)
  k() {
    if [ "$4" = deployment ]; then
      if [ "${missing:-}" != deployment ]; then echo "$5"; fi
    elif [ "$4" = secret ] && [ "${missing:-}" != secret ]; then
      if [ "$5" = playit-agent ]; then printf %s "$fake_key" | base64
      else printf %s "$second_key" | base64; fi
    fi
  }
  (
    PLAYIT=yes NODE2_DISTRO=second
    unset PLAYIT_KEY_1 PLAYIT_KEY_2
    check_add_agents
    [[ $PLAYIT_KEY_1 = "$fake_key" && $PLAYIT_KEY_2 = "$second_key" ]] || fail 'installed agent credentials were not used'
    if env | grep -q '^PLAYIT_KEY_'; then fail 'agent key exported'; fi
    rejects eval 'PLAYIT_KEY_1=other; check_add_agents'
    rejects eval 'missing=deployment; check_add_agents'
    rejects eval 'missing=secret; check_add_agents'
  )
  PUBLIC_IP=198.51.100.1
  add_test() {
    answers=("$@")
    add_server
    select_connections
    if ! direct; then find_tunnels; fi
    find_ports
    [[ $SERVER_COUNT = 2 && ${SERVERS[*]} = 'base moon' && $SERVER_1_PORT = 8777 && $SERVER_1_IP = 192.168.1.9 ]] ||
      fail 'creating a server moved its neighbor'
    [[ ${#answers[@]} = 0 ]] || fail 'a connection question was skipped'
  }
  rejects eval 'ADD_SERVER=base; add_test 1'
  rejects eval 'ADD_SERVER=old; add_test 1'
  rejects eval 'SERVER_1_ID=another; add_test 1'
  rejects eval 'WSL=yes; add_test 2 ""'
  out=$(missing=deployment; answers=(1); add_server 2>&1) && fail 'accepted a missing Playit agent'
  [[ $out == *'Playit agent'*'try again'* ]] || fail 'missing agent guidance'
  out=$(list_tunnels() { :; }; add_test 1 198.51.100.4 9000 2>&1) && fail 'accepted missing Playit tunnel'
  [[ $out == *'UDP tunnel'*'try again'* ]] || fail 'missing tunnel guidance'
  rejects add_test 1 198.51.100.6 9000
  rejects add_test 1 198.51.100.4 8777
  rejects add_test 1 198.51.100.4 8778
  (
    add_test 1 198.51.100.4 9000
    [[ $SERVER_2_IP = 198.51.100.4 && $SERVER_2_PORT = 9000 && $SERVER_2_ORIGIN = 10.43.0.202 ]] ||
      fail 'wrong Playit tunnel'
    RUN=$tmp/add
    echo '{"servers":[{"server_id":"base","endpoint":"192.168.1.9:8777","listener_port":8777}]}' > "$RUN/acl-live.json"
    volume=storage
    k() {
      if [ "$4" = services ]; then
        echo '{"items":[{"spec":{"selector":{"app.kubernetes.io/name":"astro-router-relay"},"clusterIP":"10.43.0.203","ports":[{"protocol":"UDP","port":8777}]}}]}'
      else
        printf '{"items":[{"metadata":{"name":"base","labels":{"app.kubernetes.io/name":"astroneer-game"}},"spec":{"template":{"spec":{"volumes":[{"name":"%s"}]}}}}]}' "$volume"
      fi
    }
    check_add_inventory
    rejects eval 'volume=build-cache; check_add_inventory'
    rejects eval 'SERVER_1_PORT=8779; check_add_inventory'
    rejects eval 'SERVER_1_IP=192.168.1.10; check_add_inventory'
    rejects eval 'SERVER_1_ORIGIN=10.43.0.200; check_add_inventory'
    save_servers
    echo moon > "$WORK/pending-create"
    rejects eval 'ADD_SERVER=mars; add_server'
    TUNNEL_IP=''
    add_test
    [ "$SERVER_2_PORT" = 9000 ] || fail 'retry lost the selected tunnel'
    sed -i '/^CONNECTION_moon=/d' "$WORK/network.env"
    rejects add_server
    systemctl() { :; }
    sudo() { :; }
    k3s_value() { echo authority; }
    k() {
      case $* in
        *'config view'*) echo authority ;;
        *'get ingress'*) echo astro.example.test ;;
        *'get statefulset/moon'*) printf %s "$conflict" ;;
      esac
    }
    conflict=''
    check_add_site
    rejects eval 'conflict=pvc/saved-moon-0; check_add_site'
    rejects eval 'conflict=statefulset/moon; check_add_site'
  )
  printf 'SERVER_COUNT=1\nSERVER_1_ID=base\nPORT_base=8777\nRETIRED_old=8778\n' > "$WORK/servers.env"
  rm "$WORK/pending-create"
  for method in 2 3; do (
    add_test "$method" ''
    [[ $SERVER_2_PORT = 8779 && $SERVER_2_LAN = 192.168.1.9 && $SERVER_2_IP = "$PUBLIC_IP" ]] || fail 'wrong router endpoint'
    if [ "$method" = 2 ]; then
      [[ ${FORWARDING[moon]} = upnp ]] || fail 'UPnP was not selected'
      probe_public() { echo 1; }
      upnpc() { fail 'unexpected real gateway access'; }
      astroctl() { [[ $* = 'gateway --help' ]]; }
      offer_gateway() { echo "verified $1"; }
      [[ $(summary) == *'verified moon'*Steam* ]] || fail 'missing gateway verification or join address'
      offer_gateway() { return 1; }
      out=$(summary 2>&1) && fail 'a failed UPnP verification reported success'
      [[ $out == *'astroctl gateway moon --context'* && $out != *'add UDP'* ]] || fail 'uncertain gateway state lost'
    else
      [[ ${FORWARDING[moon]} = manual ]] || fail 'manual forwarding was not selected'
      check_sources() { [ "$1" = moon ]; }
      acl_applied() { [ "$1" = moon ]; }
      ACL_BINDING[moon]=binding
      probe_public() { echo 0; }
      out=$(summary)
      [[ $out == *'UDP 8779 → 192.168.1.9:8779'* && $out == *'198.51.100.1:8779'* && $out == *Steam* && $out != *base* ]] ||
        fail 'missing instructions or unrelated game in summary'
    fi
  ); done
)

# An older CLI already understands the hidden command but cannot parse this gateway.
(
  version=0.14.0
  SERVER_1_LAN=192.168.0.9 SERVER_1_IP=198.51.100.7 SERVER_1_PORT=8777
  upnpc() { fail 'the mock CLI should handle discovery'; }
  astroctl() {
    case $1 in
      --version) echo "$version" ;;
      gateway-sources) [[ $2 = --help || $version = "$ASTROCTL_VERSION" ]] || fail 'discovery used the old CLI' ;;
    esac
  }
  sudo() { version=$ASTROCTL_VERSION; }
  acl_sources 1
)

# Manual forwarding keeps physical discovery and both approvals without miniupnpc.
(
  WORK=$tmp/manual; mkdir "$WORK"
  SERVERS=(base) SERVER_COUNT=1 SERVER_1_CONNECTION=router WSL=no ASSUME_YES=no
  SERVER_1_IP=198.51.100.7 SERVER_1_PORT=8777 PUBLIC_IP=198.51.100.7
  unset STATIC_IP_ACL ACL_ROUTER_DIGEST ACL_API_DIGEST
  host_ip() { echo 192.168.0.9; }
  ask() {
    [ -z "${!1:-}" ] || return 0
    case $1 in
      SERVER_1_LAN|SERVER_2_LAN) printf -v "$1" %s "$3" ;;
      PUBLIC_IP) printf -v "$1" %s 198.51.100.7 ;;
      forwarding) [ "$3" = 1 ] || fail 'UPnP must be the default'; printf -v "$1" %s "${method_answer:-2}" ;;
      *) fail "unexpected question $1" ;;
    esac
  }
  confirm() { [[ $1 != "${denied:-}" ]]; }
  sudo() { fail 'manual mode installed miniupnpc'; }
  astroctl() {
    case $1 in
      --version) echo "$ASTROCTL_VERSION" ;;
      gateway-sources)
        [[ $* = 'gateway-sources 192.168.0.9 198.51.100.7 8777 --manual' ]] || fail 'unexpected IGD discovery'
        echo "192.168.0.9 198.51.100.7 192.168.0.0/${bits:-23} enp3s0 192.168.0.1" ;;
      *) fail 'unexpected gateway call' ;;
    esac
  }
  default_public_ip() { echo 198.51.100.8; }
  rejects eval 'PUBLIC_IP=; select_connections'
  (
    SERVERS+=(moon) SERVER_COUNT=2 SERVER_2_CONNECTION=router
    select_connections
    [ "${FORWARDING[moon]}" = manual ] || fail 'second forwarding method missing'
    method_answer=1
    select_forwarding moon
    [[ ${FORWARDING[base]} = manual && ${FORWARDING[moon]} = upnp ]] || fail 'methods not per server'
  )
  select_connections
  rejects eval 'denied=manual_confirm; acl_plan'
  rejects eval 'denied=acl_confirm; acl_plan'
  rejects eval 'ASSUME_YES=yes; acl_plan'
  rejects eval 'WSL=yes; acl_plan'
  rejects eval 'STATIC_IP_ACL=no; acl_plan'
  rejects eval 'PUBLIC_IP=198.51.100.8; acl_plan'
  acl_plan
  [ "${ACL_PATH[base]}" = managed ] || fail 'manual mode skipped ACL'
  k() { [ "$4" = configmap ] && printf '%s' "${6#*=acl.json=}" > "$tmp/manual-policy"; }
  save_acl
  rejects eval 'bits=24; select_connections; acl_plan'
  save_servers
  seed_acl
  jq -e '.mode=="allowlist" and .desired_revision==1 and [.entries[].cidr]==["198.51.100.7/32","192.168.0.0/23"]' "$tmp/manual-policy" >/dev/null
  grep -qx 'FORWARD_base=manual' "$WORK/network.env" || fail 'manual mode missing'
  grep -qx 'FORWARD_base=manual' "$WORK/acl.env" || fail 'manual ACL mode missing'
  FORWARDING=()
  ask() { [ -n "${!1:-}" ] || fail 'unexpected question on rerun'; }
  select_connections
  rejects eval 'denied=manual_confirm; acl_plan'
  acl_plan
  check_sources base
  rejects eval 'bits=24; check_sources base'
  PKI=$WORK START=yes
  first_end() { :; }
  probe_public() { echo 1; }
  acl_applied() { return "${stale:-0}"; }
  rejects eval 'stale=1; summary'
  [[ $(summary) = *'UDP 8777 → 192.168.0.9:8777'* ]] || fail 'manual UDP guidance missing'
  rejects eval 'SERVER_1_CONNECTION=server; select_connections'
  sed -i 's/FORWARD_base=manual/FORWARD_base=upnp/' "$WORK/network.env"
  rejects select_connections
)

# Only a fresh native router assignment may be initialized from confirmed network facts.
(
  WORK=$tmp/first; mkdir "$WORK"
  SERVERS=(base) SERVER_COUNT=1 SERVER_1_CONNECTION=router
  export SERVER_1_LAN=192.168.0.9
  SERVER_1_PORT=8777 SERVER_1_IP=198.51.100.7 WSL=no ASSUME_YES=no
  unset STATIC_IP_ACL ACL_ROUTER_DIGEST ACL_API_DIGEST
  bundled_api=$API_DIGEST bundled_router=$ROUTER_DIGEST
  sample_sources='192.168.0.9 198.51.100.7 192.168.0.0/23 enp3s0 192.168.0.1'
  acl_sources() { echo "$sample_sources"; }
  confirm() { [ "$1" = acl_confirm ] && [ "${yes:-yes}" = yes ]; }
  k() { [ "$4" = configmap ] && printf '%s' "${6#*=acl.json=}" > "$tmp/initial"; }
  rejects eval 'WSL=yes; acl_plan'
  rejects eval 'ACL_API_DIGEST=$bundled_api; acl_plan'
  rejects eval 'ACL_ROUTER_DIGEST=$bundled_router; acl_plan'
  rejects eval 'ACL_API_DIGEST= ACL_ROUTER_DIGEST=; acl_plan'
  rejects eval 'ACL_API_DIGEST=$bundled_api ACL_ROUTER_DIGEST=unsafe; acl_plan'
  rejects eval 'NODE2_NAME=second; acl_plan'
  rejects eval 'STATIC_IP_ACL=no; acl_plan'
  rejects eval 'SERVER_1_IP_ACL_PATH=legacy; acl_plan'
  rejects eval 'SERVER_1_IP_ACL_PATH=upstream; acl_plan'
  rejects eval 'ASSUME_YES=yes; acl_plan'
  rejects eval 'yes=no; acl_plan'
  rejects eval 'acl_sources() { return 1; }; acl_plan'
  acl_plan
  acl_enabled || fail 'fresh router listener omitted the static ACL profile'
  [[ $API_DIGEST = "$bundled_api" && $ROUTER_DIGEST = "$bundled_router" ]] || fail 'router setup changed the bundled image pair'
  [ "${ACL_PATH[base]}" = managed ] || fail 'router default not managed'
  rejects eval 'sample_sources="${sample_sources/23/24}"; seed_acl'
  [ ! -e "$tmp/initial" ] || fail 'changed route created a policy'
  seed_acl
  jq -e '.mode=="allowlist" and .desired_revision==1 and [.entries[].cidr]==["198.51.100.7/32","192.168.0.0/23"] and ([.entries[].entry_id]|unique|length)==2 and all(.entries[];.expires_at==null)' "$tmp/initial" >/dev/null
  API_HOST=astro.example.test PKI=$tmp/first
  touch "$PKI/operator.token"
  curl() { jq ".status=\"applied\"|.applied_revision=1|${edit:-.}" "$tmp/initial"; }
  acl_applied base 8777 "${ACL_BINDING[base]}"
  rejects eval 'edit=".mode=\"open\""; acl_applied base 8777 "${ACL_BINDING[base]}"'
  rejects eval 'edit=".entries=[]"; acl_applied base 8777 "${ACL_BINDING[base]}"'
  rejects eval 'edit=".applied_revision=2"; start_games base'
  rejects eval 'sample_sources="${sample_sources/23/24}"; start_games base'
  save_servers
  unset STATIC_IP_ACL ACL_ROUTER_DIGEST ACL_API_DIGEST
  acl_sources() { fail 'reseeded existing assignment'; }
  acl_plan
  [[ $API_DIGEST = "$bundled_api" && $ROUTER_DIGEST = "$bundled_router" ]] || fail 'router rerun changed the bundled image pair'
  [ "${ACL_NEW[base]}" = no ] || fail 'reset assignment on rerun'
  # A retry has no in-memory copy of the newly allocated entry IDs.
  ACL_INITIAL=()
  acl_applied base 8777 "${ACL_BINDING[base]}"
  rejects eval 'edit=".entries=[]"; acl_applied base 8777 "${ACL_BINDING[base]}"'
  (edit='.entries=[] | .desired_revision=2 | .applied_revision=2'; acl_applied base 8777 "${ACL_BINDING[base]}")
)

# Retired IDs and ports survive an installer rerun, including removal of the last server.
(
  WORK=$tmp/retired
  mkdir "$WORK"
  printf 'SERVER_COUNT=0\nRETIRED_factory=37727\n' > "$WORK/servers.env"
  [ "$(default_count)" = 1 ] || fail 'cannot propose a new server after deleting the last one'
  [ "$(default_id 1)" != factory ] || fail 'reused a retired ID by default'
  [ -n "$(id_problem factory)" ] || fail 'accepted a retired ID'
  SERVER_COUNT=1 SERVERS=(moon) SERVER_1_PORT=64419
  save_servers
  grep -qx 'RETIRED_factory=37727' "$WORK/servers.env" || fail 'lost a retired port'
  PLAYIT_KEY_1=$(printf '%064d' 1) API_HOST=example.test WSL=no
  export SERVER_1_IP=192.0.2.1 SERVER_1_ORIGIN=10.43.0.1 SERVER_1_PORT=37727
  rejects check_values
  export SERVER_1_IP='' SERVER_1_PORT=''
  list_tunnels() { printf 'example.test 37727 10.43.0.1 37727\n' ; }
  rejects find_tunnels
)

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

node scripts/k3s/tests/script-messages.mjs "$script" || fail 'messages differ between languages'

mkdir -p "$tmp/host/sys/devices/system/cpu/cpu0/thermal_throttle" "$tmp/host/proc"
echo '1000 0' > "$tmp/host/proc/uptime"
echo 11000 > "$tmp/host/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_total_time_ms"
printf 'SwapTotal: 128 kB\nSwapFree: 64 kB\n' > "$tmp/host/proc/meminfo"
warnings=$(docker() { echo container; }; host_warnings "$tmp/host")
for warning in heat swap docker; do
  [[ $warnings == *"${MESSAGES[$warning]}"* ]] || fail "missing $warning warning"
done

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
# Run both node 2 checks against a disposable filesystem. Stop at the first
# write so even the unpatched installer cannot touch the host.
(
  WSL=yes NODE2_DISTRO=second
  root=$tmp/second
  units=$root/etc/systemd/system
  token=$root/etc/rancher/node/join-token
  ca=$(printf '%064d' 1)
  server_token() { printf 'K10%s::server:fake\n' "$ca"; }
  sudo() { server_token; }
  hostname() { echo first; }
  wsl.exe() { :; }
  in_node2() {
    case $1 in
      hostname) echo second ;;
      ps) echo systemd ;;
      test) test "$2" "$root$3" ;;
      bash) guest ;;
      *) fail "unexpected guest command: $1" ;;
    esac
  }
  guest() {
    {
      echo 'ps() { echo systemd; }'
      echo 'install() { touch "$root/write"; exit 0; }'
      echo 'systemctl() { touch "$root/service"; exit 1; }'
      echo 'ip() { touch "$root/network"; exit 1; }'
      sed -e "s|/etc/|$root/etc/|g" -e "s|/usr/local/|$root/usr/local/|g" \
          -e "s|/var/lib/|$root/var/lib/|g" -e "s|/run/netns/|$root/run/netns/|g"
    } | root=$root bash -s
  }
  mkdir -p "$units" "$(dirname "$token")"
  check_node2
  node2_input | guest
  [[ -f $root/write ]] || fail 'fresh node did not reach installation'
  rm "$root/write"
  printf 'ExecStart=%s/usr/local/bin/k3s agent\n' "$root" > "$units/k3s-agent.service"
  printf "K3S_URL='https://other.test:6443'\nK3S_TOKEN_FILE='/etc/rancher/node/join-token'\n" > "$units/k3s-agent.service.env"
  reject_agent() {
    local output
    output=$( (check_node2) 2>&1) && fail "$1 passed preflight"
    [[ $output == *"$(msg node2_agent second)"* ]] || fail "$1: $output"
    output=$(node2_input | guest 2>&1) && fail "$1 passed the write guard"
    [[ $output == *"$(msg node2_agent second)"* ]] || fail "$1: $output"
    [[ ! -e $root/write && ! -e $root/service && ! -e $root/network ]] || fail "$1 changed node 2"
  }
  reject_agent foreign
  touch "$units/astro-node-net.service"
  server_token > "$token"
  reject_agent 'foreign agent with a stale marker'
  sed -i 's/other.test/10.77.0.1/' "$units/k3s-agent.service.env"
  printf 'K10%064d::server:other\n' 2 > "$token"
  reject_agent 'unknown cluster'
  server_token > "$token"
  sed -i "s|/etc/rancher/node/join-token|$token|" "$units/k3s-agent.service.env"
  mv "$units/k3s-agent.service" "$tmp/agent"
  mv "$units/k3s-agent.service.env" "$tmp/agent.env"
  check_node2
  node2_input | guest
  [[ -f $root/write ]] || fail 'interrupted installation cannot resume'
  rm "$root/write"
  mv "$tmp/agent.env" "$units/k3s-agent.service.env"
  check_node2
  node2_input | guest
  [[ -f $root/write ]] || fail 'interrupted installation after writing the agent environment cannot resume'
  rm "$root/write"
  mv "$tmp/agent" "$units/k3s-agent.service"
  printf "ExecStart=%s/usr/local/bin/k3s agent '-s' 'https://other.test:6443'\n" "$root" > "$units/k3s-agent.service"
  reject_agent 'agent server override'
  printf 'ExecStart=%s/usr/local/bin/k3s \\\n    agent\n' "$root" > "$units/k3s-agent.service"
  mkdir -p "$units/k3s-agent.service.d" "$root/etc/rancher/k3s/config.yaml.d"
  echo 'Environment=K3S_URL=https://other.test:6443' > "$units/k3s-agent.service.d/override.conf"
  reject_agent 'agent drop-in'
  rm "$units/k3s-agent.service.d/override.conf"
  echo 'server: https://other.test:6443' > "$root/etc/rancher/k3s/config.yaml.d/other.yaml"
  reject_agent 'agent config override'
  rm "$root/etc/rancher/k3s/config.yaml.d/other.yaml"
  echo '"server": https://other.test:6443' > "$root/etc/rancher/k3s/config.yaml"
  reject_agent 'quoted agent config'
  printf 'node-ip: 10.77.0.2\nflannel-iface: eth0\n' > "$root/etc/rancher/k3s/config.yaml"
  check_node2
  node_ready() { return 1; }
  wait_for() { :; }
  join_node2
  [[ -f $root/write ]] || fail 'NotReady node did not reach installation'
)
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

# A run writes its working files to a private folder of its own. They go when it succeeds and stay for the operator when it fails.
setup=$tmp/user/.astroneer/setup
run_as() (  # what the steps do
  exec 2>&1
  export HOME=$tmp/user TMPDIR=$tmp/runs
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source "$script"
  for step in preflight collect install_node find_tunnels ask_game check_values install_k3s check_deployed check_placement check_acl_site install_astroctl persist_host stage_site make_pki \
    server_certificates renew_certificates create_secrets restart_services join_node2 deploy restart_checkers login write_agent_files configure_game start_games autostart summary; do eval "$step() { :; }"; done
  id() { echo 1000; }
  stage_site() { echo site > "$RUN/site.yaml"; [ "$(stat -c %a "$RUN")" = 700 ] || fail 'other users can read the working files'; }
  SERVER_COUNT=0 NODE1_NAME=node-1 NODE2_NAME='' API_HOST=astro.example.test
  eval "$1"
  main --yes
)
# Not behind && or ||, where bash ignores set -e. The end of a command that fails is part of this test.
try_run() { set +e; out=$(run_as "$1"); status=$?; set -e; }
no_runs() { [ -z "$(ls -A "$tmp/runs")" ] || fail "$1 leaves files: $(find "$tmp/runs")"; }
mkdir "$tmp/runs"; mkdir -p "$setup"
echo mine | tee "$setup/notes" > "$setup/site.yaml"
try_run ''
[ "$status" = 0 ] || fail "a run without a problem fails: $out"
no_runs 'a finished run'
[ "$(ls "$setup" | paste -sd' ')" = 'network.env notes servers.env site.yaml' ] && [ "$(cat "$setup/notes" "$setup/site.yaml" | xargs)" = 'mine mine' ] || fail "a run changes other files: $(ls "$setup")"
for problem in 'deploy() { die games_changed; }' 'deploy() { false; }' 'deploy() { echo "$NO_SUCH_VALUE"; }' 'deploy() { kill -'{TERM,HUP}' "$BASHPID"; sleep 1; }'; do
  mkdir -p "$setup/failed-run"; echo old > "$setup/failed-run/old.json"
  try_run "$problem"
  [ "$status" != 0 ] || fail "a failed run is reported as finished: $problem"
  no_runs "a failed run ($problem)"
  [[ $out == *"in $setup/failed-run."* && $(ls "$setup/failed-run") = site.yaml && $(stat -c %a "$setup/failed-run") = 700 ]] || fail "the working files are missing after $problem: $out"
done
try_run 'deploy() { false; }; mv() { if [ "${!#}" = "$WORK/failed-run" ]; then echo partial > "$WORK/failed-run"; return 1; fi; command mv "$@"; }'
[[ $out == *"in $tmp/runs/"*'until the computer restarts.'* && -e $(find "$tmp/runs" -name site.yaml) && ! -e $setup/failed-run ]] || fail "wrong end of a run on a full disk: $out"
rm -r "$tmp/runs"; mkdir "$tmp/runs"
try_run 'deploy() { false; }'
# A run that ends before it writes anything has nothing to show and leaves the files of the failed one.
try_run 'confirm() { return 1; }'
[ "$status" = 1 ] || fail 'a cancelled run is reported as finished'
no_runs 'a cancelled run'
[[ $out != *"$setup/failed-run"* && -e $setup/failed-run/site.yaml ]] || fail "wrong end of a cancelled run: $out"
try_run ''
[ "$status" = 0 ] && [ ! -e "$setup/failed-run" ] && [ -e "$setup/notes" ] || fail 'the files of the failed run stay after a finished one'

# Select the host before moving existing files or installing packages.
(
  WSL=no NODE2_DISTRO='' CPU=aarch64
  uname() { echo "$CPU"; }
  id() { echo 1000; }
  move_old_folders() { touch "$tmp/moved"; }
  preflight() { touch "$tmp/moved"; exit 1; }
  WORK=$tmp/unsupported
  HOME=$tmp/unsupported-home
  rejects eval 'CPU=armv7l; main --yes'
  rejects eval 'WSL=yes; main --yes'
  [ ! -e "$tmp/moved" ] || fail 'an unsupported host reached installation'
  printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$tmp/os-release"
  select_host "$tmp/os-release"
  rejects eval 'NODE2_DISTRO=second; select_host "$tmp/os-release"'
  CONFIG=$tmp/arm.env
  echo NODE2_DISTRO=second > "$CONFIG"
  rejects read_settings
  printf 'ID=ubuntu\nVERSION_ID="26.04"\n' > "$tmp/os-release"
  rejects select_host "$tmp/os-release"
)

# Only the selected Node.js archive may be downloaded and extracted.
(
  RUN=$tmp/runs WSL=no NODE2_DISTRO='' CPU=x86_64
  uname() { echo "$CPU"; }
  node() { return 0; }
  sudo() {
    [ "$1" = tar ] && [ -s "$3" ] || fail "wrong installation of Node.js: $*"
    basename "$3" >> "$tmp/extracted"
  }
  curl() {
    case $2 in
      */SHASUMS256.txt) cat "$tmp/checksums" ;;
      *) echo "${2##*/}" >> "$tmp/downloads"; echo node ;;
    esac > "$4"
  }
  select_host "$tmp/os-release"
  install_node > /dev/null
  [ -z "$(ls -A "$RUN")" ] && [ ! -e "$tmp/extracted" ] || fail 'compatible Node.js was replaced'
  node() { return 1; }
  hash=$(echo node | sha256sum | cut -d' ' -f1)
  x64='node-v24.0.0-linux-x64.tar.xz'
  arm64='node-v24.0.0-linux-arm64.tar.xz'
  printf '%s  %s\n' "$hash" "$arm64" "$hash" "$x64" > "$tmp/checksums"
  install_node > /dev/null
  CPU=aarch64
  printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$tmp/os-release"
  select_host "$tmp/os-release"
  install_node > /dev/null
  printf '%s\n' "$x64" "$arm64" > "$tmp/expected"
  cmp "$tmp/expected" "$tmp/downloads" && cmp "$tmp/expected" "$tmp/extracted" || fail 'wrong Node.js architecture'
  no_runs 'the installation of Node.js'

  printf '%s  %s\n' "$hash" "$x64" > "$tmp/checksums"
  rejects install_node
  printf '%s  %s\n' "$hash" "$arm64" "$hash" "$arm64" > "$tmp/checksums"
  rejects install_node
  printf '%s  %s\n' "$hash" "../$arm64" > "$tmp/checksums"
  rejects install_node
  printf '%s  %s\n' invalid "$arm64" > "$tmp/checksums"
  rejects install_node
  cmp "$tmp/expected" "$tmp/downloads" || fail 'downloaded an invalid Node.js archive'
  printf '%064d  %s\n' 0 "$arm64" > "$tmp/checksums"
  rejects install_node
  cmp "$tmp/expected" "$tmp/extracted" || fail 'extracted an unverified Node.js archive'
)

# Stage the site the way astroctl cluster install does.
SITE_HOME=$tmp/home WORK=$tmp/work RUN=$tmp/run
mkdir -p "$SITE_HOME/cluster" "$WORK" "$RUN"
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
  if grep -qE 'image: .*:local|@[A-Z_0-9]+@' "$RUN/site.yaml"; then fail "$name has placeholders"; fi
  cp "$RUN/site.json" "$tmp/$name.json"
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
check one "$sets | .[0].spec.template.spec.containers[] | select(.name == \"game\") | .image == \"$GAME_IMAGE@$GAME_DIGEST\""
check one "[${registry}[].server_id] == [\"second\"]"
check one "$config | [.servers[].id] == [\"second\"] and [.callers[].permissions] == [{second: \"operate\"}, {second: \"view\"}]"
check one '[.[] | select(.kind == "Deployment") | .metadata.name] | index("playit-agent-2") == null'
if grep -q factory "$tmp/one.json"; then fail 'a default ID is left'; fi

# Every server gets the same objects, whatever its number.
(
  WORK=$tmp/retired
  printf 'SERVER_COUNT=1\nSERVER_1_ID=second\nPORT_second=35770\nVIEWER_ID=factory\nRETIRED_factory=35769\n' > "$WORK/servers.env"
  render retired "$two"
  check retired "$config | [.callers[].permissions] == [{second: \"operate\"}, {}]"
)
render two "$one" "$two"
check two "$sets | length == 2 and all(.spec.replicas == 0)"
check two "$sets"' | map(.spec.template.spec.initContainers[] | select(.name == "stage-stop") | .command[2]) | length == 2 and all(startswith("cp -f "))'
# New servers get our own game image. The command also starts the earlier image, which a server may keep.
check two "$sets"' | map(.spec.template.spec.containers[] | select(.name == "game")) | length == 2 and all(
  (.image | startswith("ghcr.io/astroneer-cluster/astroneer-game-server@sha256:")) and .command == ["/bin/bash", "-ec"] and
  (.args | length == 1 and (.[0] | test("^cp /config/launcher.toml .*\nif \\[ -x /usr/local/bin/astro-game-launcher \\]; then exec /usr/local/bin/astro-game-launcher serve; fi\nexec /entrypoint.sh\n?$"))))'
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
  rejects place_servers "$RUN/site.yaml" "$tmp/partial.json" "$one"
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

# The management API also answers under the addresses of the computer, always with TLS.
check two '[.[] | select(.kind == "Ingress")] | length == 1 and (.[0].spec | (.rules | map([.host, .http.paths[].path, .http.paths[].backend.service.name])) == [["astro.example.test", "/api", "astro-api"], [null, "/api", "astro-api"]] and .tls[0].secretName == "astro-api-ingress-tls")'
check two '[.[] | select(.kind == "TLSStore") | [.metadata.name, .metadata.namespace, .spec.defaultCertificate.secretName]] == [["default", "astro-router", "astro-api-ingress-tls"]]'
# With Playit the game ports stay inside the cluster, because an open port would bypass the firewall of Playit.
if grep -qE 'hostPort|relay-from-outside' "$tmp/two.json"; then fail 'Playit opens ports of the computer'; fi

# Without Playit, the relay takes the ports of node 1, and nothing of Playit is left.
PLAYIT=no NODE2_NAME=
render direct 'base 192.168.0.9 8777 10.43.0.203' 'moon 192.168.0.9 8778 10.43.0.203'
check direct '.[] | select(.kind == "Deployment" and .metadata.name == "astro-router-relay") | .spec.replicas == 1 and .spec.template.spec.nodeSelector == {"kubernetes.io/hostname": "node-1"} and
  .spec.template.spec.containers[0].ports == [{name: "base", containerPort: 8777, hostPort: 8777, protocol: "UDP"}, {name: "moon", containerPort: 8778, hostPort: 8778, protocol: "UDP"}]'
check direct '[.[] | select(.kind == "NetworkPolicy" and .metadata.name == "relay-from-outside") | .spec] | length == 1 and .[0].podSelector.matchLabels == {"app.kubernetes.io/name": "astro-router-relay"} and
  .[0].ingress == [{from: [{ipBlock: {cidr: "0.0.0.0/0"}}], ports: [{protocol: "UDP", port: "base"}, {protocol: "UDP", port: "moon"}]}]'
check direct '[.[] | .. | objects | select(has("hostPort"))] | length == 2'
check direct "$relay_ports"' == [{name: "base-relay", ip: "10.43.0.203", ports: [[8777, "base"], [8778, "moon"]]}]'
check direct '[.[] | select(.kind == "Service") | .spec.type // "ClusterIP"] | unique == ["ClusterIP"]'
check direct "[${registry}[].endpoint] == [\"192.168.0.9:8777\", \"192.168.0.9:8778\"]"
if grep -q playit-agent "$tmp/direct.json"; then fail 'an agent of Playit is left'; fi
(
  WORK=$tmp/mixed; mkdir "$WORK"
  choose "$one" 'moon 192.168.0.9 8778 10.43.0.203' 'mars 198.51.100.20 8779 10.43.0.203'
  export SERVER_1_CONNECTION=playit SERVER_2_CONNECTION=server SERVER_3_CONNECTION=router
  WSL=no ASSUME_YES=yes PLAYIT='' PLAYIT_KEY_1=$(printf '%064d' 1) PUBLIC_IP=198.51.100.20
  k() { return 1; }
  curl() { fail 'unexpected lookup'; }
  select_connections
  rejects eval 'unset SERVER_1_PORT; find_tunnels; find_ports; API_HOST=astro.example.test; check_values'
  rejects eval 'unset SERVER_1_ORIGIN; find_tunnels; find_ports; API_HOST=astro.example.test; check_values'
  save_servers
  grep -qx 'CONNECTION_moon=server' "$WORK/network.env" || fail 'server-only mode lost'
  if grep -q CONNECTION "$WORK/servers.env"; then fail 'connection in strict inventory'; fi
  unset SERVER_1_CONNECTION SERVER_2_CONNECTION SERVER_3_CONNECTION
  select_connections
  [ "$(connection 2)" = server ] || fail 'existing mixed mode lost'
  (PLAYIT=no; select_connections; [ "$(connection 1)" = playit ] && [ "$(connection 2)" = server ]) || fail 'legacy defaults changed a recorded choice'
  (SERVER_1_CONNECTION=router; select_connections; direct && [ "$(connection 2)" = server ]) || fail 'explicit transition changed another server'
  stage_site > "$tmp/mixed.log"; cp "$RUN/site.json" "$tmp/mixed.json"
  check mixed '[.[] | .. | objects | select(has("hostPort")) | .hostPort] == [8778,8779]'
  check mixed '[.[] | select(.kind == "NetworkPolicy" and .metadata.name == "relay-from-outside") | .spec.ingress[].ports[].port] == ["moon","mars"]'
  check mixed '[.[] | select(.kind == "NetworkPolicy" and .metadata.name == "relay-from-playit") | .spec.ingress[].ports[].port] == ["factory"]'
  check mixed '[.[] | select(.kind == "NetworkPolicy" and .metadata.name == "playit-egress") | .spec.egress[0].ports[].port] == ["factory"]'
  rejects eval 'NODE2_DISTRO=two; select_connections'
  STATIC_IP_ACL=yes ACL_ROUTER_DIGEST=sha256:$(printf '%064d' 2) ACL_API_DIGEST=sha256:$(printf '%064d' 3)
  rejects check_acl_cli
  (astroctl() { [ "$1" = capabilities ] && echo static-ip-acl/v1; }; check_acl_cli)
  export SERVER_2_IP_ACL_PATH=managed SERVER_3_IP_ACL_PATH=managed SERVER_3_EDGE_CIDR=198.51.100.0/24
  rejects eval 'ACL_API_DIGEST=unsafe; acl_plan'
  rejects eval 'SERVER_1_IP_ACL_PATH=managed; acl_plan'
  rejects eval 'SERVER_3_EDGE_CIDR=0.0.0.0/0; acl_plan'
  acl_plan
  [[ $API_DIGEST = "$ACL_API_DIGEST" && $ROUTER_DIGEST = "$ACL_ROUTER_DIGEST" ]] || fail 'ignored the explicit image pair'
  stage_site > "$tmp/acl.log"; cp "$RUN/site.json" "$tmp/acl.json"
  check acl "[${registry}[].ip_acl_path] == [\"upstream\",\"managed\",\"managed\"]"
  check acl '[.[] | select(.kind=="Role" and .metadata.name=="astro-router-acl") | .rules[]] == [{apiGroups:[""],resources:["configmaps"],resourceNames:["astro-router-acl-moon","astro-router-acl-mars"],verbs:["get","update"]}]'
  check acl '[.[] | select(.kind=="Service" and .metadata.name=="astro-router-control") | .spec.ports[].port] == [8443,8445]'
  check acl '[.[] | select(.kind=="NetworkPolicy" and .metadata.name=="relay-from-game-ingress") | .spec.ingress[]?] == []'
  check acl '[.[] | select(.kind=="NetworkPolicy" and .metadata.name=="relay-from-outside") | .spec.ingress[] | [.ports[0].port,.from[0].ipBlock.cidr]] == [["moon","0.0.0.0/0"],["mars","198.51.100.0/24"]]'
  check acl '[.[] | select(.kind=="Deployment") | .spec.template.spec.containers[].env[]? | select(.name=="ROUTER_STATIC_IP_ACL_ENABLED") | .value] == ["true","true"]'
  check acl '[.[] | select(.kind=="Deployment" and .metadata.name=="astro-router-relay") | .spec.template.spec | .automountServiceAccountToken==false and ([.containers[].env[].name] | contains(["ROUTER_POD_UID","ROUTER_POD_NAME","ROUTER_RELAY_CLIENT_CERT_FILE"]))] == [true]'
  check acl '[.[] | select(.kind=="ConfigMap" and (.metadata.name|startswith("astro-router-acl-")))] == []'
  check acl '[.[]|select(.kind=="Deployment" and .metadata.name=="astro-router-relay") | .spec.replicas] == [0]'
  check acl '[.[]|select(.kind=="NetworkPolicy" and .metadata.name=="control-from-relay")|.spec.ingress[].ports[]] == [{protocol:"TCP",port:8445}]'
  check acl '[.[]|select(.kind=="Role" and .metadata.name=="astro-router-relay-identity")|.rules[]] == [{apiGroups:[""],resources:["pods"],verbs:["get"]}]'
  check acl '[.[]|select(.kind=="Deployment")|.spec.template.spec.containers[].image|select(contains("astro-router@"))] | length==2'
  # Synthetic Kubernetes state is private to this render. Never use the host context here.
  k() {
    case $* in
      *'get networkpolicies'*) jq --arg ns "$2" '{items:[.items[] | select(.kind=="NetworkPolicy" and .metadata.namespace==$ns)]}' "$tmp/live-policies" ;;
      *'get deployment astro-router-relay'*) echo astro-router-registry-hash ;;
      *'get configmap astro-router-registry-hash'*) cat "$tmp/live-registry" ;;
      *'get configmap astroctl-retired-'*) : ;;
      *'get configmap astro-router-acl-'*) if [ -s "$tmp/$5" ]; then jq -Rs '{metadata:{},data:{"acl.json":.}}' "$tmp/$5"; fi ;;
      *'create configmap astro-router-acl-'*) [ ! -e "$tmp/$5" ] || fail 'ACL overwrite'; printf '%s' "${6#*=}" | sed 's/^acl.json=//' > "$tmp/$5" ;;
      *'run acl-check-'*|*'wait --for='*|*'delete --ignore-not-found pod/acl-check-'*) : ;;
      *'logs acl-check-'*) echo "${capability:-static-ip-acl/v1}" ;;
      *) fail "unexpected cluster call $*" ;;
    esac
  }
  cp "$tmp/acl.json" "$tmp/live-policies"
  jq ".items | $registry | {servers:.}" "$tmp/mixed.json" > "$tmp/live-registry"
  check_acl_image
  rejects eval 'capability=old; check_acl_image'
  check_acl_site
  save_acl
  # Simulate a crash before the first create and recover the exact previewed binding.
  first_binding=${ACL_BINDING[moon]}
  unset SERVER_2_IP_ACL_PATH
  acl_plan
  [ "${ACL_BINDING[moon]}" = "$first_binding" ] || fail 'binding changed on initial retry'
  seed_acl
  jq -e '.server_id=="mars" and .listener_port==8779 and .mode=="allowlist" and .entries==[] and .desired_revision==1 and .replays==[]' "$tmp/astro-router-acl-mars" >/dev/null
  [ "$(stat -c %a "$WORK/acl.env")" = 600 ] || fail 'ACL assignments readable'
  jq ".items | $registry | {servers:.}" "$tmp/acl.json" > "$tmp/live-registry"
  # An API policy edit must survive reinstall and an interrupted seed response.
  jq '.desired_revision=7 | .mode="open"' "$tmp/astro-router-acl-moon" > "$tmp/changed"
  cp "$tmp/changed" "$tmp/astro-router-acl-moon"
  sed -i 's/^NEW_moon=no/NEW_moon=yes/' "$WORK/acl.env"
  unset SERVER_2_IP_ACL_PATH SERVER_3_IP_ACL_PATH SERVER_3_EDGE_CIDR
  acl_plan
  [ "${ACL_EDGE[mars]}" = 198.51.100.0/24 ] || fail 'edge silently broadened'
  check_acl_site
  seed_acl
  cmp "$tmp/changed" "$tmp/astro-router-acl-moon" || fail 'operator edit replaced'
  rejects eval 'STATIC_IP_ACL=no; acl_plan'
  rejects eval 'SERVER_2_IP_ACL_PATH=legacy; acl_plan'
  rejects eval 'SERVER_3_EDGE_CIDR=198.51.0.0/16; acl_plan'
  audit_acl_ingress
  jq '(.items[] | select(.metadata.name=="relay-from-playit").spec.ingress[0].ports) += [{"protocol":"UDP","port":"mars"}]' "$tmp/acl.json" > "$tmp/live-policies"
  rejects audit_acl_ingress
  jq '.items+=[{kind:"NetworkPolicy",metadata:{name:"other",namespace:"astro-router"},spec:{ingress:[{}]}}]' "$tmp/acl.json" > "$tmp/live-policies"
  rejects check_acl_site
  cp "$tmp/acl.json" "$tmp/live-policies"
  mv "$tmp/astro-router-acl-mars" "$tmp/mars-missing"
  rejects check_acl_site
  cp "$tmp/changed" "$tmp/astro-router-acl-mars"
  rejects check_acl_site
  # Fresh certificates and the upgrade path use a CA that cannot authorize an API caller.
  make_pki "$tmp/acl-pki" astro.example.test >/dev/null
  (cd "$tmp/acl-pki"; own_certificate router-relay relay-client-ca; ! own_certificate router-relay control-client-ca) || fail 'relay CA not isolated'
  PKI=$tmp/acl-pki
  curl() { printf '{"server_id":"moon","binding_id":"%s","listener_port":8778,"status":"applied","desired_revision":7,"applied_revision":%s}' "${ACL_BINDING[moon]}" "${revision:-7}"; }
  acl_applied moon 8778 "${ACL_BINDING[moon]}"
  rejects eval 'revision=6; acl_applied moon 8778 "${ACL_BINDING[moon]}"'
)
(
  WORK=$tmp/local; mkdir "$WORK"
  forget; SERVERS=(base); SERVER_COUNT=1 PLAYIT='' PUBLIC_IP='' WSL=no ASSUME_YES=yes
  export SERVER_1_CONNECTION=server
  k() { return 1; }
  host_ip() { echo 192.168.0.9; }
  curl() { touch "$tmp/lookup"; }
  ss() { :; }
  select_connections; find_ports
  [ "$SERVER_1_IP:$SERVER_1_PORT" = 192.168.0.9:8777 ] && [ ! -e "$tmp/lookup" ] || fail 'local-only discovery'
  START=no PKI=$tmp/local/empty; mkdir "$PKI"
  output=$(summary)
  [[ $output == *192.168.0.9:8777* && $output != *forward* && $output != *Playit* ]] || fail 'local-only summary'
  rejects eval 'SERVER_1_CONNECTION=invalid; select_connections'
)
(
  WORK=$tmp/interactive; mkdir "$WORK"
  forget; SERVERS=(lake moon); SERVER_COUNT=2 PLAYIT='' PUBLIC_IP='' WSL=no ASSUME_YES=no
  unset PLAYIT_KEY_1
  host_ip() { echo 192.168.0.9; }
  ask() {
    [ -z "${!1:-}" ] || return 0
    case $1 in
      SERVER_1_CONNECTION) [[ $2 == *lake*'1 Playit'*'2 router'*'3 server only'* ]] || fail 'missing setup choice'; printf -v "$1" %s 1 ;;
      SERVER_2_CONNECTION) printf -v "$1" %s 3 ;;
      SERVER_2_IP) [[ $2 != *router* ]] || fail 'router in local prompt'; printf -v "$1" %s "$3" ;;
      port) printf -v "$1" %s 3001 ;;
      *) fail "unexpected prompt for $1" ;;
    esac
  }
  select_connections
  list_tunnels() { printf 'one.test 3000 10.43.0.1 3000\ntwo.test 3001 10.43.0.2 3001\n'; }
  k() { return 1; }
  ss() { :; }
  getent() { echo '192.0.2.5 STREAM'; }
  PLAYIT_KEY_1=mock
  find_tunnels; find_ports
  [ "$SERVER_1_PORT/$SERVER_2_PORT" = 3001/8777 ] || fail 'interactive tunnel selection'
)
PLAYIT='' NODE2_NAME=node-2

# A rerun must never touch the replica count of a running game.
render nodes "$one" "$two"
kept() { drop_objects "$tmp/nodes.json" StatefulSet "$@" | jq -r '.items[] | select(.kind == "StatefulSet") | .metadata.name' | sort | xargs; }
[ "$(kept)" = 'factory second' ] || fail 'fresh install lost a StatefulSet'
[ "$(kept factory)" = second ] || fail 'factory would be reapplied'
[ -z "$(kept factory second)" ] || fail 'existing games would be reapplied'
[ "$(drop_objects "$tmp/nodes.json" StatefulSet factory second | jq '.items | length')" = "$(jq '.items | length - 2' "$tmp/nodes.json")" ] || fail 'other objects were dropped'

# Only a new static world receives the current game image.
images() { keep_images "$tmp/nodes.json" "$@" | jq -r '.items[] | select(.kind == "StatefulSet") | .spec.template.spec.containers[] | select(.name == "game") | .image' | xargs; }
current_game=$GAME_IMAGE@$GAME_DIGEST
previous_game=$GAME_IMAGE@$(jq -er '.images["astroneer-game-server"]["0.1.1"]' cli/updates.json)
[ "$GAME_DIGEST" = "$(jq -er '.images["astroneer-game-server"]["0.1.2"]' cli/updates.json)" ] || fail 'wrong game release'
[ "$(images)" = "$current_game $current_game" ] || fail 'game images changed on a fresh install'
[ "$(images "factory=$previous_game")" = "$previous_game $current_game" ] || fail 'an existing game was upgraded'
[ "$(images second=example.test/upgraded@sha256:1 factory=)" = "$current_game example.test/upgraded@sha256:1" ] ||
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

# A coding assistant has no terminal, so everything comes from ~/.astroneer/.env. Only sudo gets the password in it.
(
  HOME=$tmp/assistant RUN=$tmp/assistant/run CONFIG='' SERVER_COUNT='' settings=$tmp/assistant/.astroneer/.env secret="a 'b' \$c=\\d"
  mkdir -p "$HOME/.astroneer" "$HOME/bin" "$RUN"
  # shellcheck disable=SC2016
  printf '#!/bin/bash\necho "$*" >> "$HOME/asked"\n[ "$1" = -A ] && "$SUDO_ASKPASS" prompt > "$HOME/given" && [ "$(cat "$HOME/given")" = "$(cat "$HOME/right")" ]\n' > "$HOME/bin/sudo"
  chmod +x "$HOME/bin/sudo"
  PATH=$HOME/bin:$PATH
  printf %s "$secret" > "$HOME/right"
  read_settings > /dev/null
  [ -z "$CONFIG" ] && [ ! -e "$HOME/given" ] || fail 'a password was used without a settings file'
  (umask 077; printf 'SERVER_COUNT=2\nSUDO_PASSWORD=%s\r\n' "$secret" > "$settings")
  read_settings > "$tmp/said"
  [ "$SERVER_COUNT" = 2 ] && grep -qF "$settings" "$tmp/said" || fail 'the settings of the assistant were not used'
  [ "$(cat "$HOME/given")" = "$secret" ] || fail 'sudo did not get the password'
  [ "$(cat "$HOME/asked")" = '-A -k -v' ] || fail "a password that sudo remembers hides a wrong one: $(cat "$HOME/asked")"
  sudo true || fail 'a later call of sudo asks again'
  [ -z "${SUDO_PASSWORD:-}" ] && ! grep -qF "$secret" "$tmp/said" "$RUN/askpass" || fail 'the password is in a second place'
  ! "$RUN/askpass" prompt > "$tmp/said" && [ ! -s "$tmp/said" ] || fail 'another program than sudo got the password'
  chmod 644 "$settings"; rejects read_settings
  chmod 600 "$settings"; echo other > "$HOME/right"; rejects read_settings
  printf %s "$secret" > "$HOME/right"
  for line in 'PLAYIT_KEY_1=<key>' 'SERVER_1_PASSWORD="<password to join>"' 'SUDO_PASSWORD=<password>'; do
    echo "$line" > "$settings"; printf '<password>' > "$HOME/right"
    out=$( (read_settings) 2>&1) && fail "a placeholder was accepted: $line"
    [[ $out == *"${line%%=*} still has the placeholder"* ]] || fail "the placeholder is not explained: $out"
  done
  # Spaces around the equals sign are fine for the other settings, so say that this line is different.
  printf x > "$HOME/right"
  for line in 'SUDO_PASSWORD = x' 'SUDO_PASSWORD= x' ' SUDO_PASSWORD=x'; do
    echo "$line" > "$settings"
    out=$( (read_settings) 2>&1) && fail "accepted: '$line'"
    [[ $out == *'without spaces'* ]] || fail "'$line' is not explained: $out"
  done
  rm "$HOME/given"; printf 'SUDO_PASSWORD=\r\n' > "$settings"; read_settings > /dev/null
  [ ! -e "$HOME/given" ] || fail 'an empty password was used'
  mv "$settings" "$HOME/linked"; ln -s "$HOME/linked" "$settings"; echo SUDO_PASSWORD=x > "$settings"
  (read_settings) > /dev/null || fail 'a link to a private file was refused'
  echo SERVER_COUNT=3 > "$tmp/own"; CONFIG=$tmp/own; read_settings > /dev/null
  [ "$SERVER_COUNT" = 3 ] || fail '--config was ignored'
)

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
rejects eval 'API_HOST=192.168.0.9; check_values'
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
  ask_servers() { SERVER_COUNT=1 SERVERS=(factory); }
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

# Playit is a choice. Whoever has it keeps it, and a key in the settings is enough.
answers_in() { WORK=$tmp/$1; mkdir "$WORK"; }  # a folder of its own for the last answers
used_work=$WORK
answers_in no-answers
collect_test() (  # expected settings...
  want=$1; shift
  forget; unset PLAYIT PUBLIC_IP PLAYIT_KEY_1 PLAYIT_KEY_2 NODE2_DISTRO API_HOST
  ASSUME_YES=yes WSL=no lookup=198.51.100.7
  k() { return 1; }
  curl() { [ -n "$lookup" ] && echo "$lookup"; }
  ask_servers() { SERVER_COUNT=1 SERVERS=(factory); }
  check_node2() { :; }
  for setting in "$@"; do eval "$setting"; done
  collect > "$tmp/collected"
  [ "$PLAYIT|$PUBLIC_IP|$PLAYIT_KEY_1" = "$want" ] || fail "the answers are '$PLAYIT|$PUBLIC_IP|$PLAYIT_KEY_1', not '$want'"
)
collect_test 'no|198.51.100.7|'
collect_test "yes||$key" PUBLIC_IP= "PLAYIT_KEY_1=$key"
collect_test 'no|198.51.100.7|' PLAYIT=no "PLAYIT_KEY_1=$key"
collect_test 'no|192.168.0.9|' PUBLIC_IP=192.168.0.9
# Without a key these runs stop instead of leaving Playit.
rejects collect_test '' 'k() { [[ $* == *"get deployment playit-agent"* ]]; }'
rejects collect_test '' WSL=yes
rejects collect_test '' lookup=
rejects collect_test '' PLAYIT=maybe
rejects collect_test '' PLAYIT=no NODE2_DISTRO=node-2
for ip in 0.0.0.0 127.0.0.1 224.0.0.1 256.1.1.1 1.2.3 host; do rejects collect_test '' "PUBLIC_IP=$ip"; done
collect_test 'no|198.51.100.7|' PLAYIT=no WSL=yes; grep -q 'cannot reach servers in WSL' "$tmp/collected" || fail 'the limit of WSL is not mentioned'
answers_in earlier-installer
echo SERVER_COUNT=1 > "$WORK/servers.env"; rejects collect_test ''
# The last answers count. astroctl delete refuses unknown lines in servers.env.
(choose "$one"; PLAYIT=no PUBLIC_IP=192.168.0.9; save_servers)
if grep -vE '^(SERVER|PORT)_' "$WORK/servers.env"; then fail 'astroctl delete cannot read servers.env'; fi
collect_test 'no|192.168.0.9|'
(choose "$one"; PLAYIT=no PUBLIC_IP=203.0.113.5; save_servers)
collect_test 'no|198.51.100.7|'
collect_test 'no|203.0.113.5|' lookup=
answers_in no-ports

# Without Playit, servers get ports of this computer that nobody uses.
ports_test() (  # expected ids settings...
  want=$1; read -ra SERVERS <<< "$2"; shift 2
  forget; SERVER_COUNT=${#SERVERS[@]} PLAYIT=no PUBLIC_IP=198.51.100.7 API_HOST=a.test WSL=no used=
  k() { return 1; }
  ss() { for port in $used; do echo "UNCONN 0 0 0.0.0.0:$port 0.0.0.0:*"; done; }
  for setting in "$@"; do eval "$setting"; done
  PLAYIT_KEY_1='' PLAYIT_KEY_2=''  # as collect leaves them
  find_ports; check_values
  got=$(for ((n = 1; n <= SERVER_COUNT; n++)); do setting "$n" IP; printf ' '; setting "$n" PORT; printf ' '; done)
  [ "$got" = "$want " ] || fail "addresses are '$got', not '$want'"
)
ports_test '198.51.100.7 8777 198.51.100.7 8778' 'a b'
ports_test '198.51.100.7 8778 198.51.100.7 8780' 'a b' 'used="8777 8779"'
ports_test '198.51.100.7 8778 192.0.2.9 8777' 'a b' SERVER_2_IP=192.0.2.9 SERVER_2_PORT=8777
rejects ports_test '' a SERVER_1_PORT=8777 used=8777
rejects ports_test '' a SERVER_1_PORT=8472
rejects ports_test '' 'a b' SERVER_1_PORT=8777 SERVER_2_PORT=8777
answers_in ports
(choose 'b 192.0.2.55 8777 10.43.0.3' 'c 192.0.2.55 35769 10.43.0.3'; save_servers); echo 'RETIRED_old=8778' >> "$WORK/servers.env"
ports_test '198.51.100.7 8779 198.51.100.7 8777 198.51.100.7 35769' 'a b c'
rejects ports_test '' 'a b c' SERVER_1_PORT=8777
WORK=$used_work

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
check_host() (  # listening sockets, WSL, network links, K3s unit
  listening=$1 WSL=${2:-no} links=${3:-} unit=${4:-}
  HOME=$tmp
  ps() { echo systemd; }
  systemctl() { [ "$1 $unit" = 'cat installed' ]; }
  # OrbStack permits commands but sudo -v still requires a password.
  sudo() { [[ $1 != -v && ${deny_sudo:-no} = no ]]; }
  ss() { printf '%s' "$listening"; }
  ip() { [[ " $links " == *" ${!#} "* ]]; }
  preflight >/dev/null
)
check_host '' || fail 'clean host was refused'
deny_sudo=yes rejects check_host ''
rejects check_host $'LISTEN 0 4096 *:6443 *:*\n'
# A WSL distribution deleted with its K3s leaves rules that send port 443 to a Pod that is gone.
check_host '' yes 'lo eth0' || fail 'a clean WSL distribution was refused'
[[ $(check_host '' yes 'lo eth0 cni0' 2>&1) == *'wsl.exe --shutdown'* ]] || fail 'the network of a deleted distribution is not found'
check_host '' yes 'lo eth0 cni0' installed || fail 'a stopped K3s cannot be started again'
check_host '' no 'lo eth0 cni0' || fail 'the check for deleted distributions runs outside WSL'

# K3s has to allow more Pods only when there are many servers, and to keep new worlds in ~/.astroneer/storage.
k3s_test() (  # number of servers, folder that K3s uses now
  SERVER_COUNT=$1 NODE1_NAME=node-1 NODE2_DISTRO='' HOME=$tmp STORAGE=$tmp/.astroneer/storage stored=$2
  k() { case "$*" in *local-path-config*) printf '{"nodePathMap":[{"paths":["%s"]}]}' "$stored" ;; *) echo "kubectl $*" ;; esac; }
  k3s() { echo "$K3S_VERSION"; }
  put() { echo "$1 $2: $(cat)"; }
  sudo() { echo "$*"; }
  sync_kubeconfig() { :; }
  wait_for() { :; }
  own=${3:-lasts}
  k3s_ends() { [ "$own" = ends ]; }
  install_k3s
)
touch "$tmp/.bashrc"
storage=$tmp/.astroneer/storage
[[ $(k3s_test 100 "$storage") == *'config.yaml.d/astro-max-pods.yaml 644: kubelet-arg+: [max-pods=250]'*'systemctl restart k3s'* ]] || fail 'K3s does not allow enough Pods'
out=$(k3s_test 2 "$storage")
[[ $out == *'systemctl start k3s'* && $out != *max-pods* && $out != *restart* && $out != *provisioner* ]] || fail 'K3s is restarted without need'
[[ $(k3s_test 2 "$storage" ends) == *'systemctl restart k3s'* ]] || fail 'K3s does not renew its certificates'
out=$(k3s_test 2 /var/lib/rancher/k3s/storage)
[[ $out == *"config.yaml.d/astro-storage.yaml 644: default-local-storage-path: $storage"*'systemctl restart k3s'*'rollout status deploy/local-path-provisioner'* && -d $storage ]] ||
  fail 'new worlds are not kept in ~/.astroneer/storage'

# Every shell in use gets the kubeconfig, and a setting of the user stays.
shell_test() ( HOME=$tmp/shells; mkdir -p "$HOME"; set_kubeconfig; set_kubeconfig; cd "$HOME"; find . -type f | LC_ALL=C sort | xargs )
line='export KUBECONFIG=~/.kube/config' fish=$tmp/shells/.config/fish
[ "$(shell_test)" = ./.bashrc ] && [ "$(cat "$tmp/shells/.bashrc")" = "$line" ] || fail 'bash does not get the kubeconfig'
printf 'alias a=b' > "$tmp/shells/.zshrc"; mkdir -p "$fish"
[ "$(shell_test)" = './.bashrc ./.config/fish/conf.d/astroctl.fish ./.zshrc' ] || fail "wrong files for the shells: $(shell_test)"
[ "$(cat "$tmp/shells/.zshrc")" = "alias a=b"$'\n'"$line" ] || fail 'zsh does not get the kubeconfig'
grep -qx 'set -q KUBECONFIG; or set -gx KUBECONFIG ~/.kube/config' "$fish/conf.d/astroctl.fish" || fail 'fish does not get the kubeconfig'
for shell in bash zsh fish; do
  if command -v "$shell" >/dev/null; then
    out=$(env -u KUBECONFIG HOME="$tmp/shells" "$shell" -ic 'echo "$KUBECONFIG"' 2>/dev/null) || true
    [ "$out" = "$tmp/shells/.kube/config" ] || fail "$shell does not read the setting: $out"
    echo "$shell reads the kubeconfig setting."
  fi
done
echo 'export KUBECONFIG=/mine' | tee "$tmp/shells/.zshrc" > "$tmp/shells/.bashrc"
shell_test >/dev/null
[ "$(cat "$tmp/shells/.bashrc" "$tmp/shells/.zshrc" | sort -u)" = 'export KUBECONFIG=/mine' ] || fail 'a setting of the user was changed'
echo 'export KUBECONFIG=/mine' > "$tmp/shells/.zshenv"; echo 'alias a=b' > "$tmp/shells/.zshrc"
echo 'set -q KUBECONFIG; or set -gx KUBECONFIG /mine' > "$fish/config.fish"; rm "$fish/conf.d/astroctl.fish"
[ "$(shell_test)" = './.bashrc ./.config/fish/config.fish ./.zshenv ./.zshrc' ] && [ "$(cat "$tmp/shells/.zshrc")" = 'alias a=b' ] ||
  fail 'a setting of the user in another file is overridden'
rm "$tmp/shells/.zshenv" "$fish/config.fish"; chmod 400 "$tmp/shells/.zshrc"; chmod 500 "$fish/conf.d"
out=$(HOME=$tmp/shells; set_kubeconfig 2>&1) || fail "a file that cannot be written stops the installation: $out"
[[ $out == *"Could not write $tmp/shells/.zshrc."*"$line"*"Could not write $fish/conf.d/astroctl.fish."* ]] || fail "a missing setting is not named: $out"
chmod 700 "$fish/conf.d"
(HOME=$tmp/shells XDG_CONFIG_HOME=$tmp/xdg; mkdir -p "$tmp/xdg/fish"; set_kubeconfig >/dev/null; [ -s "$tmp/xdg/fish/conf.d/astroctl.fish" ]) || fail 'XDG_CONFIG_HOME is ignored'
(HOME=$tmp/linked; mkdir -p "$HOME/.config/fish" "$tmp/dotfiles"
  echo 'export KUBECONFIG=/mine' > "$HOME/.profile"
  echo 'set -gx KUBECONFIG /mine' > "$tmp/dotfiles/config.fish"; ln -s "$tmp/dotfiles/config.fish" "$HOME/.config/fish/config.fish"
  set_kubeconfig; [ ! -e "$HOME/.bashrc" ] && [ ! -e "$HOME/.config/fish/conf.d" ]) || fail 'a setting in .profile or behind a link is overridden'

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
      *'get configmap astroctl-deletion'*) [[ $objects != *deletion* ]] || echo configmap/astroctl-deletion ;;
      *'get statefulsets'*'astroneer.io/egress=restricted'*) [[ $objects != *restricted* ]] || echo statefulset.apps/factory ;;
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
rejects deployed deletion ''
rejects deployed restricted ''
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
  WORK=$tmp/deploy RUN=$tmp/deploy/run NODE2_NAME=''
  mkdir -p "$RUN"
  set_of() { printf '{"kind":"StatefulSet","metadata":{"name":"%s"},"spec":{"volumeClaimTemplates":[{"spec":{}}],"template":{"spec":{"containers":[{"name":"game","image":"new"}]}}}}' "$1"; }
  printf '{"items":[%s,%s]}' "$(set_of factory)" "$(set_of second)" > "$RUN/site.json"
  k() {
    case "$*" in
      *'get namespace'*) echo namespace/astro-servers ;;
      *'get statefulsets'*replicas*) printf 'second ' ;;
      *'get statefulsets'*'astroneer.io/egress=restricted'*) ;;
      *'get statefulsets'*) printf 'factory=%s second=%s ' "$old" "$other" ;;
      *'get statefulset second'*) printf '%s' "$same" ;;
      'apply -f '*) cp "$3" "$WORK/applied.json" ;;
    esac
  }
  old=ghcr.io/birdhimself/astroneer-server@sha256:1 other=upgraded
  # A world that somebody moved by hand is in another class than the StatefulSet says.
  CLASS_OF[factory]=longhorn SET_CLASS[factory]=local-path
  deploy > "$WORK/log"
  [ "$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).items[0].spec.volumeClaimTemplates[0].spec.storageClassName' "$WORK/applied.json")" = local-path ] ||
    fail 'the class of an existing StatefulSet changes, which Kubernetes refuses'
  [ "$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).items.map((o) => o.metadata.name + "=" + o.spec.template.spec.containers[0].image).join()' "$WORK/applied.json")" = "factory=$old" ] ||
    fail 'a running game is applied again or an upgraded image is lost'
  grep -q 'servers (second).*disconnected' "$WORK/log" || fail 'the players of a running game are not mentioned'
  [ "$(grep -c "astroctl cluster upgrade factory --context $CTX --image $GAME_IMAGE@$GAME_DIGEST --apply" "$WORK/log")" = 1 ] ||
    fail 'the replacement of the earlier game image is not explained'
  ! grep -q 'upgrade second' "$WORK/log" || fail 'an image that the user chose is reported as an earlier one'
  other=$old
  deploy > "$WORK/log"
  grep -q "upgrade second --context $CTX --image $GAME_IMAGE@$GAME_DIGEST --apply" "$WORK/log" || fail 'the image of a running game is not mentioned'
  [ "$(ls "$WORK" | paste -sd' ')" = 'applied.json apply.log log run' ] || fail "other files are left next to the settings: $(ls "$WORK")"
)

# Each way to connect takes away what only the other one needs, and never a default certificate of somebody else.
unused_test() (  # PLAYIT namespaces with a default TLSStore
  choose "$one"
  PLAYIT=$1 owners=$2 WORK=$tmp/deploy RUN=$tmp/deploy/run NODE2_NAME='' CLASS_OF=() SET_CLASS=()
  printf '{"items":[{"kind":"TLSStore","metadata":{"name":"default"}},{"kind":"Service","metadata":{"name":"x"},"spec":{}}]}' > "$RUN/site.json"
  k() {
    case "$*" in
      *'get namespace'*) echo namespace/astro-servers ;;
      *'get tlsstores'*) echo "$owners" ;;
      'apply -f '*) jq -r '"applied " + (.items | map(.kind) | join(" "))' "$3" >&2 ;;
      *delete* | *rollout*) echo "$*" >&2 ;;
    esac
  }
  { deploy > /dev/null; } 2>&1
)
out=$(unused_test no '')
[[ $out == *'applied TLSStore Service'*deployment/playit-agent*secret/playit-agent*networkpolicy/playit-egress* && $out != *'status deploy/playit-agent'* && $out != *relay-from-outside* ]] || fail "wrong objects without Playit: $out"
out=$(unused_test yes astro-router)
[[ $out == *'applied TLSStore Service'*'delete --ignore-not-found networkpolicy/relay-from-outside'*'status deploy/playit-agent '* && $out != *secret/* ]] || fail "wrong objects with Playit: $out"
[[ $(unused_test yes $'astro-router\nshop') == *'delete --ignore-not-found tlsstores.traefik.io/default'*'applied Service'* ]] || fail 'the default certificate of another namespace is lost'

# New worlds go to the chosen storage and node. A claim cannot change its class, so a server that exists keeps its own.
placed() (  # settings
  choose "$one" "$two"
  # shellcheck disable=SC2034
  NODE1_NAME=node-1 NODE2_NAME='' STORAGE_CLASS=local-path SERVER_1_NODE='' SERVER_2_NODE=''
  live_sets='' live_claims=''
  k() {
    case "$*" in
      *'get statefulsets'*) echo "$live_sets" ;;
      *'get pvc'*) echo "$live_claims" ;;
      *'get storageclass -o'*) echo 'local-path longhorn ' ;;
      *'get storageclass longhorn'* | *'get storageclass local-path'*) echo found ;;
      *'get nodes -o'*) echo 'node-1 node-3 ' ;;
      *'get nodes -l kubernetes.io/hostname=node-3 '*) echo node/node-3 ;;
    esac
  }
  eval "$1"
  check_placement
  echo "factory=${CLASS_OF[factory]} second=${CLASS_OF[second]}"
  [ -z "${show_sets:-}" ] || echo "sets factory=${SET_CLASS[factory]} second=${SET_CLASS[second]}"
)
[ "$(placed '')" = 'factory=local-path second=local-path' ] || fail "the default storage changed: $(placed '')"
out=$(placed 'STORAGE_CLASS=longhorn SERVER_2_NODE=node-3 live_claims="other-data=Bound=x saved-factory-0=Bound=local-path "')
[[ $out == *second*longhorn*node-3*'factory=local-path second=longhorn' && $out != *'world of factory'* ]] || fail "the storage of an existing world changed: $out"
[ "$(placed 'live_sets="factory=local-path " live_claims="saved-factory-0=Bound=longhorn "; show_sets=yes')" = $'factory=longhorn second=local-path\nsets factory=local-path second=local-path' ] ||
  fail 'a world moved by hand changes the StatefulSet, which Kubernetes refuses'
# Nothing is in a claim without a volume. It keeps its class, so somebody has to delete it before the world can go elsewhere.
for left in 'live_sets="factory=longhorn "' 'live_claims="saved-factory-0=Pending=longhorn "'; do
  out=$( (placed "$left") 2>&1) && fail "the class of an unfinished server was ignored: $left"
  [[ $out == *'factory'*'longhorn'*'STORAGE_CLASS=longhorn'*'--kubeconfig ~/.kube/config --context'*'delete statefulset/factory pod/factory-initial-settings pvc/saved-factory-0'* ]] || fail "an unfinished server is not explained: $out"
  [[ $(placed "$left STORAGE_CLASS=longhorn") == *'factory=longhorn second=longhorn' ]] || fail "an unfinished server cannot go on: $left"
done
(placed 'SERVER_1_NODE=node-9 live_claims="saved-factory-0=Pending=local-path "') > /dev/null 2>&1 && fail 'a missing node was accepted for a world without a volume'
out=$( (placed 'STORAGE_CLASS=lost') 2>&1) && fail 'a missing storage class was accepted'
[[ $out == *'storage class lost'*'Nothing was deployed.'*'local-path longhorn'* ]] || fail "the missing storage class is not explained: $out"
out=$( (placed 'SERVER_2_NODE=node-9') 2>&1) && fail 'a missing node was accepted'
[[ $out == *'node node-9'*'Nothing was deployed.'*'node-1 node-3'* ]] || fail "the missing node is not explained: $out"
[[ $(placed 'SERVER_1_NODE=node-9 live_claims="saved-factory-0=Bound=local-path "') == *'factory=local-path '* ]] || fail 'the node of an existing world matters'
(placed 'k() { return 1; }') >/dev/null 2>&1 && fail 'an unreachable cluster has no worlds'
valued() ( choose "$one"; PLAYIT_KEY_1=$key PLAYIT_KEY_2='' API_HOST=a.test WSL=no; eval "$1"; check_values )
valued SERVER_1_NODE=node-3 || fail 'another node was refused'
# The uninstaller saves and deletes only the worlds of the first distribution.
for bad in 'STORAGE_CLASS="a b"' 'STORAGE_CLASS=A' 'SERVER_1_NODE="x: y"' 'SERVER_1_NODE=Node-1' 'WSL=yes SERVER_1_NODE=node-2'; do
  out=$( (valued "$bad") 2>&1) && fail "accepted: $bad"
done
[[ $out == *'SERVER_1_NODE'*'WSL'* ]] || fail "the node on WSL is not explained: $out"
render classes "$one" "$two"
classes() { place_worlds "$tmp/classes.json" "$@" | jq -r '.items[] | select(.kind == "StatefulSet") | .spec.volumeClaimTemplates[0].spec.storageClassName' | xargs; }
[ "$(classes second=longhorn factory=local-path)" = 'local-path longhorn' ] || fail "wrong storage classes: $(classes second=longhorn factory=local-path)"

# The first Pod of a world decides about the node of a local volume.
settings_pod() (  # claim node
  WORK=$tmp/deploy RUN=$tmp/deploy/run RUNNING='' NODE1_NAME=node-1
  declare -A CLASS_OF=([factory]=openebs-hostpath)
  # shellcheck disable=SC2034
  SERVER_1_NAME=a SERVER_1_NODE=$2 claim=$1
  k() {
    case "$*" in
      *'get pvc saved-factory-0'*) echo "$claim" ;;
      *'get secret'*) [ -z "$claim" ] || echo secret/factory-initial-settings ;;
      *'create secret'*) ;;
      'apply -f -') cat >> "$WORK/pod.yaml" ;;
    esac
  }
  mkdir -p "$RUN"; : > "$WORK/pod.yaml"
  configure_game factory 1 >/dev/null
  grep -E 'storageClassName|nodeSelector' "$WORK/pod.yaml" | xargs
)
[ "$(settings_pod '' '')" = 'storageClassName: openebs-hostpath nodeSelector: {node-role.kubernetes.io/control-plane: true}' ] || fail "wrong place of a world: $(settings_pod '' '')"
[ "$(settings_pod '' node-3)" = 'storageClassName: openebs-hostpath nodeSelector: {kubernetes.io/hostname: node-3}' ] || fail "wrong node of a world: $(settings_pod '' node-3)"
[ "$(settings_pod 'saved-factory-0 Bound' '')" = 'storageClassName: openebs-hostpath nodeSelector: {}' ] || fail 'a world that exists on another node cannot be finished'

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
server_certificates "$tmp/pki" astro.example.test base >/dev/null
sum=$(cksum "$tmp/pki/base-checker.crt")
server_certificates "$tmp/pki" astro.example.test base moon >/dev/null
[ "$sum" = "$(cksum "$tmp/pki/base-checker.crt")" ] || fail 'an existing certificate was replaced'
openssl x509 -in "$tmp/pki/moon-checker.crt" -noout -checkhost moon-checker.astro-servers.svc | grep -q 'does match' || fail 'checker name'
[ "$(stat -c %a "$tmp/pki/moon-checker.key")" = 600 ] || fail 'a server key is readable'
[ "$(stat -c %a "$tmp/pki")" = 700 ] && [ "$(stat -c %a "$tmp/pki/ingress.key")" = 600 ] || fail 'key files are readable'
openssl x509 -in "$tmp/pki/ingress.crt" -noout -checkhost astro.example.test | grep -q 'does match' || fail 'ingress name'

# A run renews certificates that end soon. Keys and names stay, so every copy of an old file works until its own end.
new_pki() { rm -rf "$tmp/pki"; make_pki "$tmp/pki" astro.example.test >/dev/null; server_certificates "$tmp/pki" astro.example.test base >/dev/null; }
renew() { renew_certificates "$tmp/pki" astro.example.test base; }
end_in() (  # days of the certificates, days of their authorities
  cd "$tmp/pki"; LEAF_DAYS=$1 CA_DAYS=$2
  openssl() { [ "$1" = verify ] || command openssl "$@"; }  # accepts a certificate that has ended
  for name in "${AUTHORITIES[@]}"; do authority "$name"; done
  while read -r name ca usage dns; do leaf "$name" "$ca" "$usage" "$dns"; done < <(leaves astro.example.test base)
)
# shellcheck disable=SC2048,SC2086
sums() { (cd "$tmp/pki"; sha256sum $* | sort -k 2); }  # files or patterns...
end_authorities() (  # they have ended now, which openssl req cannot write
  cd "$tmp/pki"
  for name in "${AUTHORITIES[@]}"; do
    openssl req -new -key "$name.key" -subj "/CN=astro-$name" | openssl x509 -req -signkey "$name.key" -days 0 -out "$name.crt" \
      -extfile <(printf 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n') 2>/dev/null
  done
  sleep 1
)
all_last() {  # days: every file belongs to its key and its authority, which lasts longer
  local name ca usage dns
  while read -r name ca usage dns; do
    lasts "$1" "$tmp/pki/$name.crt" || fail "$name.crt ends too early: $(end_of "$tmp/pki/$name.crt")"
    [[ ! $(end_of "$tmp/pki/$name.crt") > $(end_of "$tmp/pki/$ca.crt") ]] || fail "$name.crt lasts longer than $ca.crt"
    (cd "$tmp/pki"; own_certificate "$name" "$ca") || fail "$name.crt does not belong to its key and authority"
    openssl x509 -in "$tmp/pki/$name.crt" -noout -checkhost "$dns" | grep -q 'does match' || fail "$name.crt has the wrong name"
  done < <(leaves astro.example.test base)
}
new_pki
before=$(sums '*')
[ -z "$(renew)" ] && [ "$(sums '*')" = "$before" ] || fail 'valid certificates were changed'
for days in '119 119' '0 1 ended' '10 300'; do
  # shellcheck disable=SC2086
  end_in $days
  if [[ $days == *ended ]]; then end_authorities; fi
  rm -rf "$tmp/old"; cp -r "$tmp/pki" "$tmp/old"; before=$(sums '*.key' '*.token')
  out=$(renew) || fail "certificates with '$days' days are not renewed: $out"
  [[ $out == *"${MESSAGES[renew]}"*'ingress.crt: OK'*'base-checker.crt: OK'* ]] || fail "the renewal is not reported: $out"
  all_last 390
  [ "$(sums '*.key' '*.token')" = "$before" ] || fail 'a renewal changes keys or tokens'
  openssl verify -no_check_time -CAfile "$tmp/old/ingress-ca.crt" "$tmp/pki/ingress.crt" >/dev/null || fail 'a copy of the old authority refuses the new certificate'
  openssl verify -no_check_time -CAfile "$tmp/pki/ingress-ca.crt" "$tmp/old/ingress.crt" >/dev/null || fail 'the new authority refuses the old certificate'
  before=$(sums '*')
  [ -z "$(renew)" ] && [ "$(sums '*')" = "$before" ] || fail 'a second renewal changes something'
done
# Only an authority ends.
end_in 397 119; before=$(sums ./{ingress,base-checker}.crt)
renew >/dev/null
all_last 390; lasts 800 "$tmp/pki/ingress-ca.crt" && [ "$(sums ./{ingress,base-checker}.crt)" = "$before" ] || fail 'the renewal of an authority is wrong'
# A server added after the end of the authority gets a certificate that works.
new_pki; end_authorities
server_certificates "$tmp/pki" astro.example.test base late >/dev/null
(cd "$tmp/pki"; openssl verify -CAfile checker-server-ca.crt late-checker.crt >/dev/null) && lasts 800 "$tmp/pki/checker-server-ca.crt" || fail 'a server cannot be added after the end of the authority'
# Another host name of the API replaces only its certificate, and the first name comes back in the same way.
new_pki; before=$(sums ./{router-control,base-checker,ingress-ca}.crt)
for host in other.example.test astro.example.test; do
  renew_certificates "$tmp/pki" "$host" base >/dev/null
  is_for "$tmp/pki/ingress.crt" "$host" && [ "$(sums ./{router-control,base-checker,ingress-ca}.crt)" = "$before" ] || fail "the certificate is not for $host"
done
# The addresses of the computer are in the certificate too, and a new one replaces only this certificate.
for ip in 192.168.0.9 192.168.0.10; do
  API_IPS=(127.0.0.1 "$ip")
  renew >/dev/null
  is_for "$tmp/pki/ingress.crt" "astro.example.test ${API_IPS[*]}" && [ "$(sums ./{router-control,base-checker,ingress-ca}.crt)" = "$before" ] || fail "the certificate is not for ${API_IPS[*]}"
  [ -z "$(renew)" ] || fail 'a certificate with addresses is renewed again'
done
if is_for "$tmp/pki/ingress.crt" 192.168.0.9; then fail 'an old address stays in the certificate'; fi
API_IPS=()
ips_test() ( WSL=$1 PLAYIT=$2 PUBLIC_IP=198.51.100.7; host_ip() { echo 192.168.0.9; }; choose_api_ips; echo "${API_IPS[*]}" )
[ "$(ips_test no no)|$(ips_test no yes)|$(ips_test yes yes)" = '127.0.0.1 192.168.0.9 198.51.100.7|127.0.0.1 192.168.0.9|127.0.0.1' ] || fail "wrong addresses: $(ips_test no no)"

# A run that stops halfway leaves files that work, and the next one renews the rest.
end_in 119 825
(eval "whole_$(declare -f leaf)"; leaf() { [ "$1" != api-management ] || exit 1; whole_leaf "$@"; }; renew) >/dev/null 2>&1 && fail 'the renewal was not interrupted'
(cd "$tmp/pki"; own_certificate ingress ingress-ca && own_certificate api-management management-client-ca) || fail 'an interrupted renewal leaves broken files'
before=$(sums ./ingress.crt)
renew >/dev/null; all_last 390
[ "$(sums ./ingress.crt)" = "$before" ] || fail 'a renewed certificate is renewed again'
# Certificates of somebody else stay, also when this computer trusts their authority. So do those without the key of their authority.
new_pki; end_in 119 825
mkdir "$tmp/other"
(cd "$tmp/other"; LEAF_DAYS=10; authority other-ca; leaf ingress other-ca serverAuth astro.example.test >/dev/null; openssl rehash . 2>/dev/null; cp ingress.{crt,key} "$tmp/pki")
rm "$tmp/pki/control-server-ca.key"
before=$(sums ./ingress{,-ca}.{crt,key} ./router-control.crt)
out=$(SSL_CERT_DIR=$tmp/other renew)
[ "$(sums ./ingress{,-ca}.{crt,key} ./router-control.crt)" = "$before" ] || fail 'a certificate of another authority was replaced'
[[ $out == *"$tmp/pki/router-control.crt ends on"*"$tmp/pki/ingress.crt ends on $(date -u -d '10 days' +%F)"*'api-control.crt: OK'* ]] || fail "certificates that stay are not named: $out"

# Renewed certificates reach their Secrets, and private keys do not travel again.
secrets_test() (  # functions that change the start
  set -e
  PKI=$tmp/pki SERVERS=(base) SITE_HOME=$tmp PLAYIT_KEY_1=key PLAYIT_KEY_2=
  k() {
    local name=${5:-}
    case "$*" in
      *'get configmap'*) echo configmap ;;
      *'get secret'*) [ ! -e "$tmp/secrets/$name" ] || cat "$tmp/secrets/$name"; [ -e "$tmp/secrets/$name" ] ;;
      *'create secret'*)
        name=$6; shift 6
        for arg in "$@"; do [[ $arg != --from-file=* ]] || { arg=${arg#--from-file=}; printf ',"%s":"%s"' "${arg%%=*}" "$(base64 -w 0 "${arg#*=}")"; }; done | sed 's/^,/{/; s/$/}/' > "$tmp/secrets/$name"
        echo "create $name" ;;
      *'patch secret'*) echo "patch $name ${*:6}" ;;
    esac
  }
  eval "$1"
  create_secrets
  echo "RENEWED=$RENEWED"
)
new_pki; mkdir "$tmp/secrets"
out=$(secrets_test '')
[ "$(grep -c '^create' <<< "$out")" = 9 ] && [[ $out == *'RENEWED= ' ]] || fail "wrong Secrets: $out"
out=$(secrets_test '')
[[ $out != *create\ * && $out != *patch* && $out == *'RENEWED= ' ]] || fail "Secrets with valid certificates were changed: $out"
cp "$tmp/other/ingress.crt" "$tmp/user.crt"
printf '{"tls.crt":"%s","tls.key":"mine"}' "$(base64 -w 0 "$tmp/user.crt")" > "$tmp/secrets/astro-api-ingress-tls"
end_in 397 825
# The second one has the key of the installer and another issuer.
(cd "$tmp/other"; cp "$tmp/pki/router-control.key" .; leaf router-control other-ca serverAuth astro-router-control.astro-router.svc >/dev/null)
sed -i "s|\"tls.crt\":\"[^\"]*\"|\"tls.crt\":\"$(base64 -w 0 "$tmp/other/router-control.crt")\"|" "$tmp/secrets/astro-router-control-tls"
out=$(secrets_test '')
[[ $(grep '^patch astro-router-control-tls' <<< "$out") != *tls.crt* ]] || fail 'a certificate of another issuer was replaced'
[ "$(grep '^patch' <<< "$out" | cut -d' ' -f2 | sort | paste -sd' ')" = 'astro-api-checker-client astro-api-control-client astro-router-checker-client astro-router-control-tls base-checker-health-tls checker-management-client-ca' ] ||
  fail "the wrong Secrets were renewed: $out"
[[ $out == *"patch base-checker-health-tls --type=merge -p {\"data\":{\"tls.crt\":\"$(base64 -w 0 "$tmp/pki/base-checker.crt")\",\"client-ca.crt\":\"$(base64 -w 0 "$tmp/pki/health-client-ca.crt")\"}}"* ]] ||
  fail "a renewed Secret has the wrong content: $out"
[[ $out != *'tls.key'* && $out == *'RENEWED='*' astro-servers/base-checker-health-tls '* ]] || fail "a private key is sent again: $out"
# Files that the user keeps somewhere else are not needed for Secrets that exist.
mkdir "$tmp/empty"
out=$(secrets_test 'PKI=$tmp/empty')
[[ $out == *'RENEWED= ' ]] || fail 'Secrets that exist need the files'

# The API and the controller read their files when they start, so they restart when they are older than a certificate.
services_test() (  # start of the Pods, renewed Secrets
  PKI=$tmp/pki RENEWED=" $2 " pods=$1
  k() { case "$*" in *'get pods'*) echo "$pods" ;; *) echo "$*" ;; esac; }
  restart_services
)
new_pki
early=$(date -u -d '1 hour ago' +%FT%TZ) late=$(date -u -d '1 hour' +%FT%TZ)
[[ $(services_test "$late $early" '') == *'rollout restart deployment/astro-api deployment/astro-router-control' ]] || fail 'services keep an old certificate'
[ -z "$(services_test "$late $late" '')" ] || fail 'services restart without need'
[[ $(services_test "$late" astro-router/astro-api-checker-client) == *'rollout restart'* ]] || fail 'services do not read a changed Secret'
[ -z "$(services_test '' astro-router/astro-api-checker-client)" ] || fail 'services that do not run are restarted'

# Of a running game only the checker restarts, and not before the Pod has the new file.
checkers_test() (  # start of the checker, certificate in the Secret
  PKI=$tmp/pki RUNNING='base ' RENEWED=' ' begin=$1 in_secret=$2
  sleep() { :; }
  k() {
    case "$*" in
      *'get secret base-checker-health-tls'*) base64 -w 0 "$in_secret" ;;
      *'get pod base-0'*) if [ -e "$tmp/restarted" ]; then echo "$late true"; else echo "$begin true"; fi ;;
      *'exec base-0 -c checker -- cat /tls/health/tls.crt') echo read >> "$tmp/reads"; if [ "$(wc -l < "$tmp/reads")" -gt 2 ]; then cat "$in_secret"; else echo old; fi ;;
      *"exec base-0 -c checker -- sh -c kill 1") touch "$tmp/restarted"; echo "restart after $(wc -l < "$tmp/reads")" >&2; return 137 ;;
      *) echo "unexpected: $*" >&2 ;;
    esac
  }
  rm -f "$tmp/restarted" "$tmp/reads"
  restart_checkers
)
out=$(checkers_test "$early" "$tmp/pki/base-checker.crt" 2>&1)
[[ $out == *'checker of base'*'restart after 3' ]] || fail "the checker keeps an old certificate: $out"
[ -z "$(checkers_test "$late" "$tmp/pki/base-checker.crt" 2>&1)" ] || fail 'a checker restarts without need'
[ -z "$(checkers_test "$early" "$tmp/user.crt" 2>&1)" ] || fail 'a checker with a certificate of the user restarts'

# K3s renews its own certificates when it starts, but not the copy of its kubeconfig.
kubeconfig_test() (  # certificate in the copy, certificate of K3s
  KUBECONFIG=$tmp/kube/config
  sudo() { case $1 in test) [ -s "$tmp/kube/k3s.yaml" ] ;; *) "${@:1:$#-1}" "$tmp/kube/k3s.yaml" ;; esac; }
  write() { command kubectl config --kubeconfig "$1" set-cluster default --server=https://127.0.0.1:6443 --certificate-authority="$tmp/pki/ingress-ca.crt" --embed-certs=true
    command kubectl config --kubeconfig "$1" set-credentials default --client-certificate="$2" --client-key="$tmp/pki/ingress.key" --embed-certs=true
    command kubectl config --kubeconfig "$1" set-context "$3" --cluster=default --user=default; } >/dev/null
  rm -rf "$tmp/kube"; mkdir "$tmp/kube"
  write "$tmp/kube/k3s.yaml" "$2" default; write "$KUBECONFIG" "$1" "$CTX"
  kubectl config set-context work --cluster=work --user=work >/dev/null
  if k3s_ends; then echo 'K3s ends'; fi
  sync_kubeconfig
  kubectl config view --raw -o jsonpath='{.users[0].user.client-certificate-data}' | base64 -d > "$tmp/kube/now.crt"
  kubectl config get-contexts -o name | sort | xargs
)
new_pki; cp "$tmp/pki/ingress.crt" "$tmp/fresh.crt"; end_in 119 825; cp "$tmp/pki/ingress.crt" "$tmp/ending.crt"
out=$(kubeconfig_test "$tmp/ending.crt" "$tmp/fresh.crt")
[[ $out == *"$tmp/kube/config"*"$CTX work" ]] && cmp -s "$tmp/kube/now.crt" "$tmp/fresh.crt" || fail "the access to K3s is not renewed: $out"
[ "$(kubeconfig_test "$tmp/fresh.crt" "$tmp/ending.crt" | xargs)" = "K3s ends $CTX work" ] && cmp -s "$tmp/kube/now.crt" "$tmp/fresh.crt" || fail 'a valid access to K3s was replaced'
[ "$(kubeconfig_test "$tmp/ending.crt" "$tmp/ending.crt" | xargs)" = "K3s ends $CTX work" ] || fail 'the same access to K3s is renewed'
[ "$(kubeconfig_test "$tmp/pki/router-health.crt" "$tmp/fresh.crt" 2>/dev/null)" = "$CTX work" ] || fail 'the access of another user was replaced'

# The summary names the first end. A certificate that a run cannot renew does not count.
end_test() ( PKI=$tmp/pki API_HOST=astro.example.test SERVERS=(base) KUBECONFIG=$1; first_end )
kubeconfig_test "$tmp/fresh.crt" "$tmp/fresh.crt" >/dev/null
new_pki
[ "$(end_test /dev/null)" = "$(date -u -d '397 days' +%F)" ] || fail "the wrong end: $(end_test /dev/null)"
(cd "$tmp/pki"; LEAF_DAYS=200; leaf base-checker checker-server-ca serverAuth base-checker.astro-servers.svc >/dev/null)
[ "$(end_test /dev/null)" = "$(date -u -d '200 days' +%F)" ] || fail 'the first end is not named'
cp "$tmp/other/ingress.crt" "$tmp/other/ingress.key" "$tmp/pki"
[ "$(end_test /dev/null)" = "$(date -u -d '200 days' +%F)" ] || fail 'the certificate of the user counts'
kubeconfig_test "$tmp/ending.crt" "$tmp/ending.crt" >/dev/null
[ "$(end_test "$tmp/kube/config")" = "$(date -u -d '119 days' +%F)" ] || fail 'the end of the access to K3s is not named'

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

# The installation goes on without the files for coding assistants, and the summary names the folder only when they are there.
agents_test() (  # what astroctl does
  WORK=$tmp/agents/setup PKI=$tmp SERVER_COUNT=0 SERVERS=(base) START=no WSL=no
  eval "astroctl() { [ \"\$*\" = '--home $tmp/agents init' ] || fail \"wrong call: \$*\"; $1; }"
  write_agent_files; summary
)
mkdir "$tmp/agents"
out=$(agents_test 'echo "no space left" >&2; return 1' 2>&1) || fail 'missing agent files stop the installation'
[[ $out == *'no space left'* && $out != *Codex* ]] || fail "wrong summary without agent files: $out"
out=$(agents_test 'echo steps; echo rules > "$2/AGENTS.md"' 2>&1)
[[ $out == *"Start them in $tmp/agents"* && $out != *steps* ]] || fail "the agent files are not named: $out"

# Without Playit, the summary asks the port of this computer and names what a router has to forward.
direct_summary() (  # replies
  WORK=$tmp/agents/setup PKI=$tmp/pki START=yes WSL=no PLAYIT=no ASSUME_YES=yes silent=$1
  astroctl() { touch "$tmp/unexpected-gateway"; return 1; }
  choose 'base 198.51.100.7 8777 10.43.0.203' 'moon 198.51.100.7 8778 10.43.0.203'
  host_ip() { echo 192.168.0.9; }
  probe_public() { echo "$*" > "$tmp/probed"; printf '%s\n' $silent; }
  summary
)
out=$(direct_summary '15 0')
[ "$(cat "$tmp/probed")" = '192.168.0.9 8777 192.168.0.9 8778' ] || fail "the wrong address is asked: $(cat "$tmp/probed")"
[[ $out == *'198.51.100.7:8777  replies on this computer 15/15'*'198.51.100.7:8778  no reply on this computer.'*'UDP 8777 → 192.168.0.9:8777'*'UDP 8778 → 192.168.0.9:8778'*'--url https://192.168.0.9 --ca ingress-ca.crt'* ]] || fail "wrong summary without Playit: $out"
[ ! -e "$tmp/unexpected-gateway" ] || fail 'unattended discovery'

# The final check reports every address, also when one of them is silent.
node -e 'const s = require("dgram").createSocket("udp4"); s.on("message", (m, r) => s.send(m, r.port, r.address)); s.bind(0, "127.0.0.1", () => console.log(s.address().port)); setTimeout(() => process.exit(), 15000)' > "$tmp/echo" &
until [ -s "$tmp/echo" ]; do sleep 0.1; done
[ "$(probe_public '127.0.0.1 9' "127.0.0.1 $(cat "$tmp/echo")" | xargs)" = '0 15' ] || fail 'replies are counted wrong'
kill $!
echo 'Ubuntu setup checks passed.'
