#!/usr/bin/env bash
# Install K3s, astroctl, Playit and the Astroneer game servers on Ubuntu in one run.
# Runs inside Ubuntu, either installed directly or as a WSL 2 distribution.
# Usage: bash ubuntu-setup.sh [--config FILE] [--yes] [--no-start] | --help
#    or: curl -fsSL URL | bash -s -- [options]
# Guide: https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md
set -euo pipefail
# Character ranges below mean ASCII order, which en_US.UTF-8 does not follow.
export LC_ALL=C.UTF-8
# This installer speaks Korean, so ask astroctl for the same.
export ASTROCTL_LANG="${ASTROCTL_LANG:-ko}"

K3S_VERSION='v1.35.5+k3s1'
ASTROCTL_VERSION='0.3.0'
if grep -qi microsoft /proc/sys/kernel/osrelease; then WSL=yes CTX=astro-wsl; else WSL=no CTX=astroneer; fi
WORK=$HOME/astro-setup
PKI=$HOME/astro-pki
SITE_HOME=$HOME/astro-site
API_IMAGE=ghcr.io/astroneer-cluster/astro-api
API_DIGEST=sha256:8250164e8e637541d823d44c3eaae2954268bd4fa63bce5477b0c325e14a4f3f
ROUTER_IMAGE=ghcr.io/astroneer-cluster/astro-router
ROUTER_DIGEST=sha256:4c3d9ded2c4d91861d5b213a3d3e1c4d8e498dd84238e2465665340c8cbc02e2
CHECKER_IMAGE=ghcr.io/astroneer-cluster/astro-checker
CHECKER_DIGEST=sha256:229737fccb670c651fa014bdbcd735bb067c91574a72f5cb5d1a9961aedca4df
NODE_IMAGE=docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
PLAYIT_IMAGE=ghcr.io/playit-cloud/playit-agent@sha256:aa410c5bc0df8228d32c41adcd20572e9702ba08fcabf55b40aeafac5c1d0958

# Accepted settings. Each may come from --config, the environment or a prompt.
KEYS=(PLAYIT_KEY_1 PLAYIT_KEY_2 API_HOST NODE2_DISTRO AUTOSTART
  FACTORY_IP FACTORY_PORT FACTORY_ORIGIN FACTORY_NAME FACTORY_PASSWORD FACTORY_OWNER FACTORY_MAX_PLAYERS
  SECOND_IP SECOND_PORT SECOND_ORIGIN SECOND_NAME SECOND_PASSWORD SECOND_OWNER SECOND_MAX_PLAYERS)
ASSUME_YES=no
START=yes
CONFIG=

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() { printf '\n오류: %s\n' "$*" >&2; exit 1; }
k() { kubectl --context "$CTX" "$@"; }

usage() {
  cat <<'EOF'
사용법: bash ubuntu-setup.sh [옵션]
        curl -fsSL <주소>/ubuntu-setup.sh | bash -s -- [옵션]

  --config FILE  KEY=값 형식의 설정 파일. 없는 값은 물어봅니다.
  --yes          확인 질문을 건너뜁니다. 필요한 값이 없으면 중단합니다.
  --no-start     배포까지만 하고 게임은 켜지 않습니다.
  --help         이 도움말

설정 키
  PLAYIT_KEY_1          첫 번째 Playit 에이전트 키 (필수)
  PLAYIT_KEY_2          노드 2에서 실행할 두 번째 에이전트 키
  NODE2_DISTRO          노드 2로 쓸 WSL 배포판 이름 (WSL 전용)
  API_HOST              관리 API 호스트 이름 (기본 astro.example.test)
  FACTORY_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   첫 번째 게임 서버 설정
  SECOND_NAME,  _PASSWORD, _OWNER, _MAX_PLAYERS   두 번째 게임 서버 설정
  FACTORY_IP, _PORT, _ORIGIN, SECOND_IP, _PORT, _ORIGIN
                        터널 주소. 비워 두면 Playit에서 조회합니다.
  AUTOSTART             yes이면 Windows 로그인 때 배포판을 자동으로 켭니다. (WSL 전용)
EOF
}

# ---------------------------------------------------------------- settings

load_config() {
  local file=$1 line key value
  [ -f "$file" ] || die "설정 파일이 없습니다: $file"
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_.]*)[[:space:]]*=[[:space:]]*(.*)$ ]] || die '설정 파일에 KEY=값 형식이 아닌 줄이 있습니다.'
    key=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
    case $key in
      playit.agent.key.1) key=PLAYIT_KEY_1 ;;
      playit.agent.key.2) key=PLAYIT_KEY_2 ;;
    esac
    if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
    if [[ " ${KEYS[*]} " == *" $key "* ]]; then printf -v "$key" %s "$value"
    elif [[ $key != *.* ]]; then die "설정 파일에 알 수 없는 키가 있습니다: $key"; fi
  done < "$file"
}

ask() {  # variable prompt default [secret]
  local answer
  [ -n "${!1:-}" ] && return
  if [ "$ASSUME_YES" = yes ]; then printf -v "$1" %s "$3"; return; fi
  if [ "${4:-}" = secret ]; then
    read -rsp "$2: " answer </dev/tty; echo
  else
    read -rp "$2${3:+ [$3]}: " answer </dev/tty
  fi
  printf -v "$1" %s "${answer:-$3}"
}

confirm() {
  local answer
  [ "$ASSUME_YES" = yes ] && return
  read -rp "$1 [y/N]: " answer </dev/tty
  [[ $answer =~ ^[Yy]$ ]]
}

valid_key() { [[ $1 =~ ^[0-9a-f]{64}$ ]]; }
valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }
valid_ip() { [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

# Print "domain port local_ip local_port" for each UDP tunnel. The key is sent on stdin.
list_tunnels() {
  printf 'Authorization: Agent-Key %s' "$1" |
    curl -fsS -m 20 -X POST -H @- -H 'Content-Type: application/json' -d '{}' \
      https://api.playit.gg/v1/agents/rundata |
    node -e '
      let body = ""
      process.stdin.on("data", (d) => (body += d)).on("end", () => {
        for (const t of JSON.parse(body).data.tunnels) {
          if (t.port_type !== "udp" || t.disabled_reason) continue
          const [host, port] = t.display_address.split(":")
          const f = Object.fromEntries(t.agent_config.fields.map((x) => [x.name, x.value]))
          console.log(host, port, f.local_ip, f.local_port)
        }
      })' 2>/dev/null
}

use_tunnel() {  # PREFIX "domain port local_ip local_port"
  local host port origin local_port ip
  read -r host port origin local_port <<< "$2"
  [ "$port" = "$local_port" ] || die "$host 터널의 Local port($local_port)를 공개 포트($port)와 같게 바꾸세요."
  [[ $origin == 10.43.* ]] || die "$host 터널의 Local IP($origin)를 10.43.0.0/16의 비어 있는 주소로 바꾸세요."
  ip=$(getent ahostsv4 "$host" | awk 'NR==1{print $1}' || true)
  [ -n "$ip" ] || die "$host 의 공인 주소를 찾지 못했습니다."
  printf -v "$1_IP" %s "$ip"; printf -v "$1_PORT" %s "$port"; printf -v "$1_ORIGIN" %s "$origin"
}

find_tunnels() {
  local out first=() second=() failed='Playit에서 터널을 조회하지 못했습니다. 키와 인터넷 연결을 확인하세요.'
  if [ -z "${FACTORY_IP:-}" ]; then
    out=$(list_tunnels "$PLAYIT_KEY_1") || die "$failed"
    if [ -n "$out" ]; then mapfile -t first <<< "$out"; fi
    [ ${#first[@]} -gt 0 ] || die '첫 번째 에이전트에 UDP 터널이 없습니다. 매뉴얼의 Playit 터널 준비 단계를 확인하세요.'
    use_tunnel FACTORY "${first[0]}"
  fi
  if [ -z "${SECOND_IP:-}" ]; then
    if [ -n "${PLAYIT_KEY_2:-}" ]; then
      out=$(list_tunnels "$PLAYIT_KEY_2") || die "$failed"
      if [ -n "$out" ]; then mapfile -t second <<< "$out"; fi
      if [ ${#second[@]} -gt 0 ]; then use_tunnel SECOND "${second[0]}"
      else note '두 번째 에이전트에 UDP 터널이 없습니다. 두 번째 게임 서버는 만들지 않습니다.'; fi
    elif [ ${#first[@]} -gt 1 ]; then use_tunnel SECOND "${first[1]}"; fi
  fi
}

check_values() {
  local p v
  valid_key "$PLAYIT_KEY_1" || die '첫 번째 Playit 키는 64자리 16진수여야 합니다.'
  [ -z "${PLAYIT_KEY_2:-}" ] || valid_key "$PLAYIT_KEY_2" || die '두 번째 Playit 키는 64자리 16진수여야 합니다.'
  [ "${PLAYIT_KEY_2:-}" != "$PLAYIT_KEY_1" ] || die '두 에이전트의 키가 같습니다.'
  [ -z "${NODE2_DISTRO:-}" ] || [ -n "${PLAYIT_KEY_2:-}" ] || die 'NODE2_DISTRO에는 PLAYIT_KEY_2가 필요합니다.'
  [ -z "${PLAYIT_KEY_2:-}" ] || [ -n "${NODE2_DISTRO:-}" ] || die 'PLAYIT_KEY_2에는 NODE2_DISTRO가 필요합니다.'
  [[ $API_HOST =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die '호스트 이름이 올바르지 않습니다.'
  for p in FACTORY SECOND; do
    v=${p}_IP; [ -n "${!v:-}" ] || continue
    valid_ip "${!v}" || die "$v 값이 올바르지 않습니다."
    v=${p}_PORT; valid_port "${!v:-}" || die "$v 값이 올바르지 않습니다."
    v=${p}_ORIGIN; [[ ${!v:-} == 10.43.* ]] && valid_ip "${!v}" || die "$v 는 10.43.0.0/16의 주소여야 합니다."
    v=${p}_MAX_PLAYERS; [[ ${!v:-8} =~ ^[1-8]$ ]] || die "$v 는 1부터 8까지입니다."
    for v in "${p}_NAME" "${p}_PASSWORD" "${p}_OWNER"; do
      [[ ${!v:-} =~ ^[\ -~]*$ ]] || die "$v 에는 영문, 숫자와 ASCII 기호만 쓸 수 있습니다."
    done
  done
  [ -z "${SECOND_IP:-}" ] || [ "$SECOND_PORT" != "$FACTORY_PORT" ] || die '두 서버의 포트가 같습니다.'
}

ask_game() {  # PREFIX label
  ask "$1_NAME" "$2 서버 이름(영문)" "Astroneer $2"
  ask "$1_PASSWORD" "$2 접속 암호(없으면 Enter)" '' secret
  ask "$1_OWNER" "$2 소유자의 Steam 표시 이름(없으면 Enter)" ''
  ask "$1_MAX_PLAYERS" "$2 최대 인원(1-8)" 8
}

# ---------------------------------------------------------------- host

preflight() {
  local port tool missing=no
  say '환경 확인'
  [ "$(id -u)" -ne 0 ] || die 'root가 아닌 일반 사용자로 실행하세요.'
  if [ "$(ps -p 1 -o comm=)" != systemd ]; then
    [ "$WSL" = no ] || die '/etc/wsl.conf에 [boot] systemd=true를 설정하고 배포판을 다시 시작하세요.'
    die 'systemd로 부팅한 Ubuntu가 필요합니다.'
  fi
  [ "$(uname -m)" = x86_64 ] || die 'x86_64만 지원합니다.'
  grep -q 'ID=ubuntu' /etc/os-release || die 'Ubuntu에서 실행하세요.'
  if [ -e "$HOME/.kube/config" ] && ! grep -qE "name: $CTX\$" "$HOME/.kube/config"; then
    die "$HOME/.kube/config 에 다른 클러스터 설정이 있습니다. 옮긴 뒤 다시 실행하세요."
  fi
  [ ! -e /etc/systemd/system/k3s-agent.service ] || die '이 Ubuntu는 다른 클러스터의 노드입니다. 노드 1에서 실행하세요.'
  sudo -v
  for tool in curl openssl xz ss; do command -v "$tool" >/dev/null || missing=yes; done
  if [ "$missing" = yes ]; then
    say '필요한 패키지 설치'
    sudo apt-get update -qq
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl openssl xz-utils iproute2 ca-certificates >/dev/null
  fi
  # WSL distributions share one network, so this also finds K3s in another distribution.
  if ! systemctl is-active --quiet k3s; then
    port=$(ss -lntH | awk '{print $4}' | grep -oE ':(80|443|6443|10250)$' | sort -u | xargs || true)
    [ -z "$port" ] || die "K3s가 쓸 포트를 다른 프로그램이나 WSL 배포판이 사용 중입니다: $port"
  fi
  if command -v ufw >/dev/null && sudo ufw status | grep -q '^Status: active' &&
    ! sudo ufw status | grep -q '10\.42\.0\.0/16'; then
    die 'ufw가 Pod 통신을 막습니다. 다음을 실행한 뒤 다시 시작하세요: sudo ufw allow from 10.42.0.0/16 && sudo ufw allow from 10.43.0.0/16'
  fi
}

install_node() {
  local base file
  # astroctl needs Node.js 22.14 or later.
  if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 14) ? 0 : 1)' 2>/dev/null; then
    say 'Node.js 24 설치'
    base=https://nodejs.org/dist/latest-v24.x
    curl -fsS "$base/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt"
    file=$(awk '/linux-x64\.tar\.xz$/{print $2}' "$WORK/SHASUMS256.txt")
    curl -fsS "$base/$file" -o "$WORK/$file"
    (cd "$WORK" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
    sudo tar -xJf "$WORK/$file" -C /usr/local --strip-components=1 --no-same-owner
  fi
}

install_astroctl() {
  local have; have=$(astroctl --version 2>/dev/null || true)
  # Keep a newer version that is already installed.
  if [ -n "$have" ] && dpkg --compare-versions "$have" ge "$ASTROCTL_VERSION"; then return; fi
  say "astroctl $ASTROCTL_VERSION 설치"
  sudo env PATH="$PATH" npm install -g "@mirolab/astroctl@$ASTROCTL_VERSION" --no-fund --no-audit --loglevel=error
}

bridge_script() {
  cat <<'EOF'
#!/bin/sh
# Shared bridge between the WSL distributions, with NAT for the second node.
set -eu
PATH=/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin
mtu=$(cat /sys/class/net/eth0/mtu)
ip link show astro-br0 >/dev/null 2>&1 || ip link add astro-br0 type bridge
ip link set astro-br0 mtu "$mtu" up
ip addr replace 10.77.0.1/24 dev astro-br0
sysctl -qw net.ipv4.ip_forward=1
ipt=/var/lib/rancher/k3s/data/current/bin/aux/iptables
[ -x "$ipt" ] || exit 0  # The first K3s start unpacks this binary.
rule='POSTROUTING -s 10.77.0.0/24 ! -d 10.77.0.0/24 -o eth0 -j MASQUERADE'
$ipt -w -t nat -C $rule 2>/dev/null || $ipt -w -t nat -A $rule
EOF
}

bridge_unit() {
  cat <<'EOF'
[Unit]
Description=Bridge for the two-node Astroneer cluster
After=network-online.target
Wants=network-online.target
Before=k3s.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/astro-bridge

[Install]
WantedBy=multi-user.target
RequiredBy=k3s.service
EOF
}

put() {  # path mode; content on stdin. Returns 1 when unchanged.
  local tmp; tmp=$(mktemp); cat > "$tmp"
  if sudo cmp -s "$tmp" "$1"; then rm "$tmp"; return 1; fi
  sudo install -D -m "$2" -o root -g root "$tmp" "$1"; rm "$tmp"
}

install_k3s() {
  local restart=no config=/etc/rancher/k3s/config.yaml
  local wanted=$'node-ip: 10.77.0.1\nflannel-iface: astro-br0\ntls-san: [10.77.0.1]'
  if command -v k3s >/dev/null && [[ $(k3s --version) != *"$K3S_VERSION"* ]]; then
    die "다른 버전의 K3s가 있습니다. $K3S_VERSION 이 필요합니다."
  fi
  if [ -n "${NODE2_DISTRO:-}" ]; then
    if sudo test -e "$config" && [ "$(sudo cat "$config")" != "$wanted" ]; then
      die "$config 에 다른 설정이 있습니다. 백업하고 옮긴 뒤 다시 실행하세요."
    fi
    say '노드 연결용 브리지 준비'
    bridge_script | put /usr/local/sbin/astro-bridge 755 || true
    if bridge_unit | put /etc/systemd/system/astro-bridge.service 644; then sudo systemctl daemon-reload; fi
    sudo systemctl enable --now astro-bridge.service 2>/dev/null
    if printf '%s\n' "$wanted" | put "$config" 600; then restart=yes; fi
  fi
  if ! command -v k3s >/dev/null; then
    say "K3s $K3S_VERSION 설치"
    curl -fsSL https://get.k3s.io -o "$WORK/k3s-install.sh"
    sudo env INSTALL_K3S_VERSION="$K3S_VERSION" sh "$WORK/k3s-install.sh" server
  elif [ "$restart" = yes ]; then
    say 'K3s 재시작'
    sudo systemctl restart k3s
  else
    sudo systemctl start k3s
  fi
  sync_kubeconfig
  grep -q 'KUBECONFIG=' "$HOME/.bashrc" || echo 'export KUBECONFIG=~/.kube/config' >> "$HOME/.bashrc"
  note '노드와 시스템 Pod를 기다립니다.'
  wait_for 180 'K3s 노드' node_ready "$NODE1_NAME"
  wait_for 300 'Traefik' k -n kube-system rollout status deploy/traefik --timeout=5s
  if [ -n "${NODE2_DISTRO:-}" ]; then sudo /usr/local/sbin/astro-bridge; fi
}

# A reinstalled K3s has a new CA, so an older copy of the kubeconfig stops working.
sync_kubeconfig() {
  local ca backup
  export KUBECONFIG=$HOME/.kube/config
  mkdir -p "$HOME/.kube"
  wait_for 60 'K3s kubeconfig' sudo test -s /etc/rancher/k3s/k3s.yaml
  ca=$(sudo awk '/certificate-authority-data:/{print $2; exit}' /etc/rancher/k3s/k3s.yaml)
  if [ -e "$KUBECONFIG" ]; then
    if grep -qF "$ca" "$KUBECONFIG" && kubectl config get-contexts "$CTX" >/dev/null 2>&1; then return; fi
    [ "$(kubectl config get-contexts -o name | wc -l)" -le 1 ] || die "$KUBECONFIG 의 $CTX 설정이 오래됐습니다. 그 컨텍스트를 지우거나 파일을 옮긴 뒤 다시 실행하세요."
    backup=$KUBECONFIG.$(date +%Y%m%d-%H%M%S).bak
    mv "$KUBECONFIG" "$backup"; note "이전 kubeconfig 보관: $backup"
  fi
  sudo cat /etc/rancher/k3s/k3s.yaml | (umask 077; cat > "$KUBECONFIG")
  kubectl config rename-context default "$CTX" >/dev/null
}

node_ready() { [ "$(k get node "$1" -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" = True ]; }

wait_for() {  # seconds label command...
  local end=$((SECONDS + $1)) label=$2; shift 2
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -lt $end ] || die "$label 준비 시간이 초과됐습니다."
    sleep 3
  done
}

persist_host() {
  # WSL rebuilds /etc/hosts on every start unless told otherwise.
  if [ "$WSL" = yes ] && ! grep -q '^[[:space:]]*generateHosts[[:space:]]*=[[:space:]]*false' /etc/wsl.conf 2>/dev/null; then
    if grep -q '^\[network\]' /etc/wsl.conf 2>/dev/null; then sudo sed -i '/^\[network\]/a generateHosts=false' /etc/wsl.conf
    else printf '\n[network]\ngenerateHosts=false\n' | sudo tee -a /etc/wsl.conf >/dev/null; fi
  fi
  grep -qE "^127\.0\.0\.1[[:space:]]+$API_HOST\$" /etc/hosts || echo "127.0.0.1 $API_HOST" | sudo tee -a /etc/hosts >/dev/null
}

# ---------------------------------------------------------------- site

second_overlay() {  # overlays-dir ip port origin
  local dir=$1/site-two
  (umask 077; mkdir -p "$dir")
  node - "$1" "$2" "$3" <<'EOF'
const fs = require('fs')
const [base, ip, port] = process.argv.slice(2)
const data = JSON.parse(fs.readFileSync(base + '/site/registry.json', 'utf8'))
const second = data.servers.find((s) => s.server_id === 'second')
Object.assign(second, { endpoint: ip + ':' + port, listener_port: Number(port), game_service_port: Number(port) })
fs.writeFileSync(base + '/site-two/registry.json', JSON.stringify(data, null, 2) + '\n')
EOF
  sed -e "s/@IP@/$2/; s/@PORT@/$3/; s/@ORIGIN@/$4/; s#@NODE_IMAGE@#$NODE_IMAGE#" > "$dir/kustomization.yaml" <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [../site]
configMapGenerator:
  - name: astro-router-registry
    namespace: astro-router
    behavior: merge
    files: [registry.json]
patches:
  - target: {kind: Service, name: second-relay, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/clusterIP, value: @ORIGIN@}
  - target: {kind: Service, name: second-(relay|game)}
    patch: |-
      - {op: replace, path: /spec/ports/0/port, value: @PORT@}
  - target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
    patch: |-
      - {op: test, path: /spec/template/spec/containers/0/ports/1/name, value: second}
      - {op: replace, path: /spec/template/spec/containers/0/ports/1/containerPort, value: @PORT@}
  - target: {kind: NetworkPolicy, name: relay-from-playit, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/ingress/0/ports/-, value: {protocol: UDP, port: second}}
  - target: {kind: NetworkPolicy, name: playit-egress, namespace: astro-router}
    patch: |-
      - {op: test, path: /spec/egress/0/ports/0/port, value: factory}
      - {op: add, path: /spec/egress/0/ports/-, value: {protocol: UDP, port: second}}
  - target: {kind: StatefulSet, name: second, namespace: astro-servers}
    patch: |-
      - op: add
        path: /spec/template/spec/initContainers/-
        value:
          name: configure-game
          image: @NODE_IMAGE@
          command: [node, /config/configure-game.ts]
          args: [--config-dir, /saved/Config/WindowsServer, --public-ip, "@IP@", --public-port, "@PORT@"]
          securityContext:
            runAsUser: 1000
            runAsGroup: 1000
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: {drop: [ALL]}
          volumeMounts:
            - {name: saved, mountPath: /saved, subPath: world}
            - {name: playit-game-config, mountPath: /config, readOnly: true}
  - patch: |-
      apiVersion: apps/v1
      kind: StatefulSet
      metadata: {name: second, namespace: astro-servers}
      spec:
        template:
          spec:
            containers:
              - name: game
                env:
                  - {name: CREATE_LAUNCHER_CONFIG, value: "false"}
                command: [/bin/bash, -ec]
                args:
                  - |
                    cp /config/launcher.toml /astrotux/launcher.toml
                    exec /entrypoint.sh
                volumeMounts:
                  - {name: playit-game-config, mountPath: /config, readOnly: true}
                ports:
                  - $patch: replace
                  - {name: game, protocol: UDP, containerPort: @PORT@}
            volumes:
              - name: playit-game-config
                configMap: {name: playit-game-config-v3}
EOF
}

agent_manifest() {  # node name
  sed -e "s/@NODE@/$1/; s#@PLAYIT_IMAGE@#$PLAYIT_IMAGE#" <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: relay-from-playit-2, namespace: astro-router}
spec:
  podSelector:
    matchLabels: {app.kubernetes.io/name: astro-router-relay}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels: {app.kubernetes.io/name: playit-agent-2}
      ports:
        - {protocol: UDP, port: factory}
        - {protocol: UDP, port: second}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: playit-2-egress, namespace: astro-router}
spec:
  podSelector:
    matchLabels: {app.kubernetes.io/name: playit-agent-2}
  policyTypes: [Egress]
  egress:
    - to:
        - podSelector:
            matchLabels: {app.kubernetes.io/name: astro-router-relay}
      ports:
        - {protocol: UDP, port: factory}
        - {protocol: UDP, port: second}
    - to:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: kube-system}
          podSelector:
            matchLabels: {k8s-app: kube-dns}
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except: [0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3]
      ports:
        - {protocol: TCP, port: 443}
        - {protocol: UDP}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: playit-agent-2, namespace: astro-router}
spec:
  replicas: 1
  strategy: {type: Recreate}
  selector:
    matchLabels: {app.kubernetes.io/name: playit-agent-2}
  template:
    metadata:
      labels: {app.kubernetes.io/name: playit-agent-2}
    spec:
      nodeSelector: {kubernetes.io/hostname: "@NODE@"}
      serviceAccountName: playit-agent
      automountServiceAccountToken: false
      enableServiceLinks: false
      securityContext:
        runAsUser: 1000
        runAsGroup: 1000
        runAsNonRoot: true
        fsGroup: 1000
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: agent
          image: @PLAYIT_IMAGE@
          command: [/usr/local/bin/playitd]
          args:
            - --platform-docker
            - --secret-path=/etc/playit/secret-key
            - --socket-path=/run/playit/playit.sock
            - --cert-dir=/run/playit/certs
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: [ALL]}
          volumeMounts:
            - {name: credential, mountPath: /etc/playit, readOnly: true}
            - {name: runtime, mountPath: /run/playit}
      volumes:
        - name: credential
          secret:
            secretName: playit-agent-2
            defaultMode: 0440
            items: [{key: secret-key, path: secret-key}]
        - name: runtime
          emptyDir: {medium: Memory, sizeLimit: 16Mi}
EOF
}

# Final overlay: image pins, the restart fix and optional second-node placement.
final_overlay() {  # overlays-dir base-overlay node1 node2-or-empty
  local dir=$1/site-setup
  (umask 077; mkdir -p "$dir")
  {
    cat <<EOF
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../$2
EOF
    if [ -n "$4" ]; then echo '  - agent-2.yaml'; fi
    cat <<EOF
images:
  - {name: astro-api, newName: $API_IMAGE, digest: "$API_DIGEST"}
  - {name: astro-router, newName: $ROUTER_IMAGE, digest: "$ROUTER_DIGEST"}
  - {name: astro-checker, newName: $CHECKER_IMAGE, digest: "$CHECKER_DIGEST"}
EOF
    if [ -n "$4" ]; then echo 'replicas: [{name: astro-router-relay, count: 2}]'; fi
    cat <<'EOF'
patches:
  # A site staged earlier by astroctl 0.2.0 copies the hook binary without cp -f, so Pods fail after a reboot (#62).
  - target: {kind: StatefulSet, name: factory|second, namespace: astro-servers}
    patch: |-
      - {op: test, path: /spec/template/spec/initContainers/1/name, value: stage-stop}
      - op: replace
        path: /spec/template/spec/initContainers/1/command/2
        value: cp -f "$(command -v deno)" /hook/deno && chmod 0555 /hook/deno
EOF
    if [ -n "$4" ]; then
      cat <<EOF
  - target: {kind: Deployment, name: playit-agent\$, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/template/spec/nodeSelector, value: {kubernetes.io/hostname: "$3"}}
  - target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
    patch: |-
      - op: add
        path: /spec/template/spec/affinity
        value:
          podAntiAffinity:
            requiredDuringSchedulingIgnoredDuringExecution:
              - labelSelector:
                  matchLabels: {app.kubernetes.io/name: astro-router-relay}
                topologyKey: kubernetes.io/hostname
EOF
    fi
  } > "$dir/kustomization.yaml"
  if [ -n "$4" ]; then agent_manifest "$4" > "$dir/agent-2.yaml"; fi
}

stage_site() {
  say '배포 파일 준비'
  astroctl cluster install --home "$SITE_HOME" --ingress playit --public-ip "$FACTORY_IP" \
    --public-port "$FACTORY_PORT" --origin-ip "$FACTORY_ORIGIN" >/dev/null ||
    die '사이트 파일을 준비하지 못했습니다. factory의 공인 주소나 Local IP를 처음 설치한 뒤에 바꾸는 것은 이 스크립트가 지원하지 않습니다.'
  local overlays=$SITE_HOME/cluster/deploy/k3s/overlays base=site
  # Earlier manual steps may have appended image pins to the site itself.
  if [ -n "${SECOND_IP:-}" ]; then
    second_overlay "$overlays" "$SECOND_IP" "$SECOND_PORT" "$SECOND_ORIGIN"
    base=site-two
  fi
  final_overlay "$overlays" "$base" "$NODE1_NAME" "$NODE2_NAME"
  if [ "$API_HOST" != astro.example.test ]; then
    cat >> "$overlays/site-setup/kustomization.yaml" <<EOF
  - target: {kind: Ingress, name: astro-api, namespace: astro-router}
    patch: |-
      - {op: replace, path: /spec/tls/0/hosts/0, value: $API_HOST}
      - {op: replace, path: /spec/rules/0/host, value: $API_HOST}
EOF
  fi
  kubectl kustomize "$overlays/site-setup" > "$WORK/site.yaml"
  if grep -qE 'image: .*:local' "$WORK/site.yaml"; then die '교체되지 않은 이미지가 있습니다.'; fi
  note "렌더링 완료: $(grep -c '^kind:' "$WORK/site.yaml")개 리소스"
}

make_pki() {  # output-dir hostname
  local name
  [ -e "$1" ] && return
  say '인증서와 토큰 생성'
  mkdir -p "$1.tmp"
  (
    umask 077; cd "$1.tmp"
    ca() {
      openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 -days 825 \
        -subj "/CN=astro-$1" -keyout "$1.key" -out "$1.crt" \
        -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
        -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
    }
    leaf() {  # name ca usage dns-name
      openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 \
        -subj "/CN=$1" -keyout "$1.key" -out "$1.csr" 2>/dev/null
      openssl x509 -req -in "$1.csr" -CA "$2.crt" -CAkey "$2.key" -CAcreateserial -sha256 -days 397 \
        -out "$1.crt" -extfile <(printf '%s\n' 'basicConstraints=critical,CA:FALSE' \
          'keyUsage=critical,digitalSignature' "extendedKeyUsage=$3" "subjectAltName=DNS:$4") 2>/dev/null
      openssl verify -CAfile "$2.crt" "$1.crt"
      rm "$1.csr"
    }
    for name in checker-server-ca control-server-ca ingress-ca \
                health-client-ca management-client-ca control-client-ca; do ca "$name"; done
    leaf factory-checker checker-server-ca    serverAuth factory-checker.astro-servers.svc
    leaf second-checker  checker-server-ca    serverAuth second-checker.astro-servers.svc
    leaf router-control  control-server-ca    serverAuth astro-router-control.astro-router.svc
    leaf ingress         ingress-ca           serverAuth "$2"
    leaf router-health   health-client-ca     clientAuth astro-router-control
    leaf api-management  management-client-ca clientAuth astro-api
    leaf api-control     control-client-ca    clientAuth astro-api
    openssl rand -hex 32 | tr -d '\n' > operator.token
    openssl rand -hex 32 | tr -d '\n' > viewer.token
  )
  chmod 700 "$1.tmp"
  mv "$1.tmp" "$1"
}

secret() {  # namespace name args...
  local ns=$1 name=$2; shift 2
  if k -n "$ns" get secret "$name" >/dev/null 2>&1; then note "유지: $ns/$name"
  else k -n "$ns" create secret generic "$name" "$@"; fi
}

create_secrets() {
  local s
  say '네임스페이스, 초기 상태와 Secret 등록'
  k apply -f "$SITE_HOME/cluster/deploy/k3s/base/namespaces.yaml"
  astroctl cluster bootstrap --context "$CTX" --home "$SITE_HOME" --apply >/dev/null
  for s in factory second; do
    secret astro-servers "$s-checker-health-tls" --from-file=tls.crt="$PKI/$s-checker.crt" \
      --from-file=tls.key="$PKI/$s-checker.key" --from-file=client-ca.crt="$PKI/health-client-ca.crt"
  done
  secret astro-servers checker-management-client-ca --from-file=client-ca.crt="$PKI/management-client-ca.crt"
  secret astro-router astro-api-checker-client --from-file=tls.crt="$PKI/api-management.crt" \
    --from-file=tls.key="$PKI/api-management.key" --from-file=ca.crt="$PKI/checker-server-ca.crt"
  secret astro-router astro-router-checker-client --from-file=tls.crt="$PKI/router-health.crt" \
    --from-file=tls.key="$PKI/router-health.key" --from-file=ca.crt="$PKI/checker-server-ca.crt"
  secret astro-router astro-router-control-tls --from-file=tls.crt="$PKI/router-control.crt" \
    --from-file=tls.key="$PKI/router-control.key" --from-file=client-ca.crt="$PKI/control-client-ca.crt"
  secret astro-router astro-api-control-client --from-file=tls.crt="$PKI/api-control.crt" \
    --from-file=tls.key="$PKI/api-control.key" --from-file=ca.crt="$PKI/control-server-ca.crt"
  secret astro-router astro-api-tokens --from-file=operator="$PKI/operator.token" --from-file=viewer="$PKI/viewer.token"
  if ! k -n astro-router get secret astro-api-ingress-tls >/dev/null 2>&1; then
    k -n astro-router create secret tls astro-api-ingress-tls --cert="$PKI/ingress.crt" --key="$PKI/ingress.key"
  fi
  # The key reaches kubectl through a file descriptor, never through arguments.
  secret astro-router playit-agent --from-file=secret-key=<(printf %s "$PLAYIT_KEY_1")
  if [ -n "${PLAYIT_KEY_2:-}" ]; then
    secret astro-router playit-agent-2 --from-file=secret-key=<(printf %s "$PLAYIT_KEY_2")
  fi
}

# ---------------------------------------------------------------- second node

# Runs as root inside the second distribution. Variables come from the caller.
node2_script() {
  cat <<'EOF'
set -eu
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[ "$(ps -p 1 -o comm=)" = systemd ] || { echo '노드 2에서 systemd가 꺼져 있습니다.' >&2; exit 1; }
[ ! -e /etc/systemd/system/k3s.service ] || { echo '노드 2에 K3s 서버가 있습니다. k3s-uninstall.sh로 제거한 뒤 다시 실행하세요.' >&2; exit 1; }
install -d -m 755 /usr/local/sbin /etc/rancher/k3s /etc/systemd/system/k3s-agent.service.d
install -d -m 700 /etc/rancher/node
cat > /usr/local/sbin/astro-node-net <<'SH'
#!/bin/sh
# Private network namespace for the K3s agent, attached to the shared bridge.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
ns=astro-node2
# The first node creates the bridge. Wait for it when this distribution starts first.
until ip link show astro-br0 >/dev/null 2>&1; do sleep 2; done
mtu=$(cat /sys/class/net/astro-br0/mtu)
ip netns list | grep -qw "$ns" || ip netns add "$ns"
if ! ip -n "$ns" link show eth0 >/dev/null 2>&1; then
  ip link add astro-n2 mtu "$mtu" type veth peer name eth0 mtu "$mtu" netns "$ns"
fi
ip link set astro-n2 master astro-br0 up
ip -n "$ns" link set lo up
ip -n "$ns" link set eth0 up
ip -n "$ns" addr replace 10.77.0.2/24 dev eth0
ip -n "$ns" route replace default via 10.77.0.1
SH
chmod 755 /usr/local/sbin/astro-node-net
cat > /etc/systemd/system/astro-node-net.service <<'U'
[Unit]
Description=Network namespace for the second Astroneer node
After=network-online.target
Wants=network-online.target
Before=k3s-agent.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/astro-node-net

[Install]
WantedBy=multi-user.target
U
cat > /etc/systemd/system/k3s-agent.service.d/netns.conf <<'D'
[Unit]
Requires=astro-node-net.service
After=astro-node-net.service

[Service]
NetworkNamespacePath=/run/netns/astro-node2
D
printf 'node-ip: 10.77.0.2\nflannel-iface: eth0\n' > /etc/rancher/k3s/config.yaml
(umask 077; printf '%s\n' "$JOIN_TOKEN" > /etc/rancher/node/join-token)
systemctl daemon-reload
systemctl enable --now astro-node-net.service
if ! command -v k3s >/dev/null; then
  curl -fsSL https://get.k3s.io -o /root/k3s-install.sh
  env INSTALL_K3S_VERSION="$K3S_VERSION" K3S_URL=https://10.77.0.1:6443 \
    K3S_TOKEN_FILE=/etc/rancher/node/join-token sh /root/k3s-install.sh agent
else
  systemctl start k3s-agent
fi
EOF
}

in_node2() { wsl.exe -d "$NODE2_DISTRO" -u root --cd / -- "$@"; }

check_node2() {
  # Kubernetes stores node names in lower case.
  NODE1_NAME=$(hostname); NODE1_NAME=${NODE1_NAME,,}
  NODE2_NAME=
  [ -n "${NODE2_DISTRO:-}" ] || return 0
  [ "$WSL" = yes ] || die 'NODE2_DISTRO는 WSL에서만 쓸 수 있습니다.'
  command -v wsl.exe >/dev/null || die 'wsl.exe를 찾을 수 없습니다. WSL interop을 켜고 다시 실행하세요.'
  NODE2_NAME=$(in_node2 hostname </dev/null 2>/dev/null | tr -d '\r\n' || true)
  NODE2_NAME=${NODE2_NAME,,}
  [ -n "$NODE2_NAME" ] || die "배포판 $NODE2_DISTRO 에 접속하지 못했습니다."
  [ "$NODE2_NAME" != "$NODE1_NAME" ] || die '두 배포판의 호스트 이름이 같습니다. 하나를 /etc/wsl.conf에서 바꾸세요.'
  [ "$(in_node2 ps -p 1 -o comm= </dev/null | tr -d '\r\n ' || true)" = systemd ] || die "$NODE2_DISTRO 에서 systemd가 꺼져 있습니다."
  if in_node2 test -e /etc/systemd/system/k3s.service </dev/null; then
    die "$NODE2_DISTRO 에 K3s 서버가 있습니다. 백업한 뒤 그곳에서 k3s-uninstall.sh로 제거하고, wsl.exe --shutdown으로 WSL을 재시작한 다음 다시 실행하세요."
  fi
}

join_node2() {
  [ -n "${NODE2_DISTRO:-}" ] || return 0
  if node_ready "$NODE2_NAME"; then note "노드 2가 이미 준비돼 있습니다: $NODE2_NAME"; return; fi
  say "노드 2 참여: $NODE2_DISTRO"
  # The join token travels over stdin and stays out of process arguments.
  {
    printf 'K3S_VERSION=%q\nJOIN_TOKEN=%q\n' "$K3S_VERSION" "$(sudo cat /var/lib/rancher/k3s/server/node-token)"
    node2_script
  } | in_node2 bash -s
  wait_for 180 '노드 2' node_ready "$NODE2_NAME"
}

# ---------------------------------------------------------------- deployment

# Print the rendered documents without the named objects of one kind.
drop_documents() {  # rendered-file kind names...
  local file=$1 kind=$2; shift 2
  awk -v kind="$kind" -v names=" $* " 'BEGIN{RS="---\n"; ORS="---\n"} {
    if ($0 ~ "\nkind: " kind "\n" && match($0, /\nmetadata:\n([^\n]*\n)*  name: [a-z0-9-]+\n/)) {
      name = substr($0, RSTART, RLENGTH); sub(/.*\n  name: /, "", name); sub(/\n.*/, "", name)
      if (index(names, " " name " ")) next
    }
    print
  }' "$file"
}

# Point StatefulSets at the game image they already use, so a rerun keeps an upgrade.
keep_images() {  # rendered-file name=image...
  local file=$1; shift
  awk -v live=" $* " 'BEGIN{RS="---\n"; ORS="---\n"} {
    if ($0 ~ /\nkind: StatefulSet\n/ && match($0, /\nmetadata:\n([^\n]*\n)*  name: [a-z0-9-]+\n/)) {
      name = substr($0, RSTART, RLENGTH); sub(/.*\n  name: /, "", name); sub(/\n.*/, "", name)
      at = index(live, " " name "=")
      if (at && match($0, /image: [^\n]*\/astroneer-server@sha256:[0-9a-f]+/)) {
        image = substr(live, at + length(name) + 2); sub(/ .*/, "", image)
        $0 = substr($0, 1, RSTART - 1) "image: " image substr($0, RSTART + RLENGTH)
      }
    }
    print
  }' "$file"
}

# Refuse a run that would take away something the cluster already serves.
# A failed lookup must stop the run: treating it as "absent" would scale live games to 0.
check_deployed() {
  local s ip port init args namespace world agent failed='클러스터 상태를 조회하지 못했습니다. 아무것도 배포하지 않았습니다. 다시 실행하세요.'
  RUNNING=
  namespace=$(k get namespace astro-servers --ignore-not-found -o name) || die "$failed"
  [ -n "$namespace" ] || return 0
  world=$(k -n astro-servers get pvc saved-second-0 --ignore-not-found -o name) || die "$failed"
  agent=$(k -n astro-router get deployment playit-agent-2 --ignore-not-found -o name) || die "$failed"
  if [ -z "${SECOND_IP:-}" ] && [ -n "$world" ]; then
    die '이미 만든 second 서버의 터널을 찾지 못했습니다. Playit에서 터널이 켜져 있는지 확인하고, 노드 2의 에이전트를 쓴다면 NODE2_DISTRO와 PLAYIT_KEY_2도 입력하세요.'
  fi
  if [ -z "${NODE2_DISTRO:-}" ] && [ -n "$agent" ]; then
    die '노드 2가 연결된 클러스터입니다. NODE2_DISTRO와 PLAYIT_KEY_2를 입력하세요.'
  fi
  RUNNING=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[?(@.spec.replicas>0)]}{.metadata.name} {end}') || die "$failed"
  for s in $RUNNING; do
    ip=${s^^}_IP port=${s^^}_PORT
    # factory keeps its address in env, second in args.
    init='.spec.template.spec.initContainers[?(@.name=="configure-game")]'
    args=$(k -n astro-servers get statefulset "$s" -o jsonpath="{$init.args} {$init.env}") || die "$failed"
    [[ $args == *"\"${!ip:-}\""*"\"${!port:-}\""* ]] && continue
    [ "$s" != factory ] || die "실행 중인 factory 서버의 주소가 터널(${!ip:-}:${!port:-})과 다릅니다. factory의 주소 변경은 이 스크립트가 지원하지 않습니다."
    die "실행 중인 $s 서버의 주소가 터널(${!ip:-}:${!port:-})과 다릅니다. astroctl stop $s --wait 로 중지한 뒤 다시 실행하세요."
  done
}

deploy() {
  local ip images before
  say '배포'
  # A game may have been started since the first check.
  check_deployed
  images=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[*]}{.metadata.name}={.spec.template.spec.containers[?(@.name=="game")].image} {end}')
  # A running game keeps its replica count and Pod. A stopped one takes the new template.
  if [ -n "$RUNNING" ]; then note "실행 중인 게임 서버는 그대로 둡니다: $RUNNING"; fi
  # shellcheck disable=SC2086
  keep_images "$WORK/site.yaml" $images > "$WORK/kept.yaml"
  # shellcheck disable=SC2086
  drop_documents "$WORK/kept.yaml" StatefulSet $RUNNING > "$WORK/apply.yaml"
  # A Service address cannot change in place, so check everything else before replacing it.
  ip=$(k -n astro-router get service second-relay --ignore-not-found -o jsonpath='{.spec.clusterIP}')
  if [ -n "${SECOND_IP:-}" ] && [ -n "$ip" ] && [ "$ip" != "$SECOND_ORIGIN" ]; then
    drop_documents "$WORK/apply.yaml" Service second-relay | k apply --dry-run=server -f - >/dev/null
    k -n astro-router delete service second-relay
  fi
  k apply --dry-run=server -f "$WORK/apply.yaml" >/dev/null
  # A game started during these checks would go back to 0 replicas.
  before=$RUNNING
  check_deployed
  [ "$RUNNING" = "$before" ] || die '확인하는 동안 게임 서버 상태가 바뀌었습니다. 다시 실행하세요.'
  k apply -f "$WORK/apply.yaml" > "$WORK/apply.log"
  grep -v unchanged "$WORK/apply.log" || true
  for ip in astro-api astro-router-control astro-router-relay playit-agent ${NODE2_NAME:+playit-agent-2}; do
    k -n astro-router rollout status "deploy/$ip" --timeout=300s
  done
}

login() {
  say '관리 API 로그인'
  wait_for 90 'HTTPS' curl -s -o /dev/null --cacert "$PKI/ingress-ca.crt" "https://$API_HOST/api/me"
  astroctl auth login --url "https://$API_HOST" --token-file "$PKI/operator.token" --ca "$PKI/ingress-ca.crt" >/dev/null
  astroctl list
}

# Runs in the settings Pod. A game started before the settings were written leaves a
# file without them, so entered values replace what is there and other lines stay.
settings_script() {
  cat <<'EOF'
const fs = require('fs')
const root = process.argv[1] || ''
process.umask(0o007)
const read = (n) => fs.readFileSync(root + '/settings/' + n, 'utf8')
const dir = root + '/storage/world/Config/WindowsServer'
const file = dir + '/AstroServerSettings.ini'
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
if (text.includes('\0') || text.includes('\uFFFD')) throw Error('Unsupported encoding in ' + file)
const lines = text.split(/\r?\n/).filter(Boolean)
const section = '[/Script/Astro.AstroServerSettings]'
if (!lines.includes(section)) lines.push(section)
const start = lines.indexOf(section)
const set = (key, value) => {
  let end = lines.findIndex((l, i) => i > start && l.startsWith('['))
  if (end < 0) end = lines.length
  const at = lines.findIndex((l, i) => i > start && i < end && l.toLowerCase().startsWith(key.toLowerCase() + '='))
  lines.splice(at < 0 ? end : at, at < 0 ? 0 : 1, key + '=' + value)
}
set('ServerName', read('name'))
set('MaximumPlayerCount', read('players'))
if (read('password')) set('ServerPassword', read('password'))
if (read('owner') && !lines.includes('OwnerName=' + read('owner'))) {
  set('OwnerName', read('owner'))
  set('OwnerGuid', '0')
}
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(file + '.tmp', lines.join('\n') + '\n')
fs.renameSync(file + '.tmp', file)
EOF
}

# Write game settings into a new world's volume before its first start.
configure_game() {  # server PREFIX
  local name=${2}_NAME password=${2}_PASSWORD owner=${2}_OWNER players=${2}_MAX_PLAYERS
  local pvc unfinished
  pvc=$(k -n astro-servers get pvc "saved-$1-0" --ignore-not-found -o name)
  # The Secret is removed last, so its presence means an earlier run stopped halfway.
  unfinished=$(k -n astro-servers get secret "$1-initial-settings" --ignore-not-found -o name)
  if [ -n "$pvc" ] && [ -z "$unfinished" ]; then
    note "$1: 기존 월드가 있어 게임 설정을 바꾸지 않습니다."
    return
  fi
  [[ " $RUNNING " != *" $1 "* ]] || die "$1 의 초기 설정이 끝나지 않은 채 게임이 실행 중입니다. astroctl stop $1 --wait 로 중지한 뒤 다시 실행하세요."
  say "$1 게임 설정"
  k -n astro-servers delete pod "$1-initial-settings" --ignore-not-found >/dev/null
  k -n astro-servers create secret generic "$1-initial-settings" --dry-run=client -o yaml \
    --from-file=name=<(printf %s "${!name}") --from-file=password=<(printf %s "${!password}") \
    --from-file=owner=<(printf %s "${!owner}") --from-file=players=<(printf %s "${!players}") | k apply -f - >/dev/null
  settings_script | sed 's/^/          /' > "$WORK/settings.js"
  sed -e "s/@SERVER@/$1/g; s#@NODE_IMAGE@#$NODE_IMAGE#" -e "/@SCRIPT@/{r $WORK/settings.js" -e 'd}' <<'EOF' | k apply -f - >/dev/null
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: saved-@SERVER@-0
  namespace: astro-servers
  labels: {app.kubernetes.io/name: astroneer-game, app.kubernetes.io/instance: @SERVER@}
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: local-path
  resources: {requests: {storage: 5Gi}}
---
apiVersion: v1
kind: Pod
metadata: {name: @SERVER@-initial-settings, namespace: astro-servers}
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  nodeSelector: {node-role.kubernetes.io/control-plane: "true"}
  securityContext:
    runAsUser: 1000
    runAsGroup: 1000
    runAsNonRoot: true
    fsGroup: 1000
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: settings
      image: @NODE_IMAGE@
      command:
        - node
        - -e
        - |
          @SCRIPT@
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: [ALL]}
      volumeMounts:
        - {name: saved, mountPath: /storage}
        - {name: settings, mountPath: /settings, readOnly: true}
  volumes:
    - name: saved
      persistentVolumeClaim: {claimName: saved-@SERVER@-0}
    - name: settings
      secret: {secretName: @SERVER@-initial-settings, defaultMode: 0440}
EOF
  k -n astro-servers wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$1-initial-settings" --timeout=180s
  k -n astro-servers delete pod "$1-initial-settings" >/dev/null
  k -n astro-servers delete secret "$1-initial-settings" >/dev/null
}

start_games() {
  local s
  say '게임 서버 시작 (첫 실행은 몇 분 걸립니다)'
  for s in "$@"; do
    if astroctl status "$s" 2>/dev/null | grep -q '"state": "ready"'; then note "$s: 이미 실행 중"; continue; fi
    astroctl start "$s" --wait --timeout 1500 >/dev/null || die "$s 시작에 실패했습니다. kubectl -n astro-servers logs $s-0 -c game 을 확인하세요."
    note "$s: ready"
  done
}

# A ready game answers any datagram, so a reply proves the whole public path.
probe_public() {  # ip port
  node -e '
    const s = require("dgram").createSocket("udp4"), [ip, port] = process.argv.slice(1)
    let n = 0
    s.on("message", () => n++)
    for (let i = 0; i < 15; i++) setTimeout(() => s.send("probe-" + i, Number(port), ip), i * 100)
    setTimeout(() => { console.log(n); process.exit() }, 5000)' "$1" "$2"
}

register_autostart() {  # distribution
  [[ $1 =~ ^[A-Za-z0-9._-]+$ ]] || die '배포판 이름에 지원하지 않는 문자가 있습니다.'
  powershell.exe -NoProfile -NonInteractive -Command "
    \$ErrorActionPreference = 'Stop'
    \$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless wsl.exe -d $1 --exec /bin/sleep infinity'
    \$t = New-ScheduledTaskTrigger -AtLogOn -User (\"\$env:USERDOMAIN\\\$env:USERNAME\")
    \$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0
    Register-ScheduledTask -TaskName 'Astroneer WSL $1' -Action \$a -Trigger \$t -Settings \$s -Force | Out-Null
    Start-ScheduledTask -TaskName 'Astroneer WSL $1'" </dev/null || die "Windows에 자동 시작을 등록하지 못했습니다: $1"
  note "등록: Astroneer WSL $1"
}

# WSL stops a distribution that has no open session, which also stops K3s.
autostart() {
  [ "$AUTOSTART" = yes ] || return 0
  command -v powershell.exe >/dev/null || { note 'PowerShell을 찾지 못해 자동 시작을 등록하지 않았습니다.'; return; }
  say 'Windows 로그인 시 자동 시작 등록'
  register_autostart "$WSL_DISTRO_NAME"
  if [ -n "${NODE2_DISTRO:-}" ]; then register_autostart "$NODE2_DISTRO"; fi
}

summary() {
  local s ip port n
  say '완료'
  for s in "$@"; do
    ip=${s^^}_IP; port=${s^^}_PORT
    printf '    %-8s %s:%s' "$s" "${!ip}" "${!port}"
    if [ "$START" = yes ]; then
      n=$(probe_public "${!ip}" "${!port}")
      if [ "$n" -gt 0 ]; then printf '  외부 응답 %s/15\n' "$n"
      else printf '  외부 응답 없음. Playit 방화벽에 이 PC의 공인 IP가 허용됐는지 확인하세요.\n'; fi
    else printf '  게임 시작 안 함\n'; fi
  done
  note "관리: astroctl status factory (새 터미널에서 실행)"
  note "인증서와 토큰: $PKI (백업하고 공유하지 마세요)"
  if [ "$WSL" = yes ] && [ "$AUTOSTART" != yes ]; then note 'WSL 창을 모두 닫으면 서버가 꺼집니다. 자동으로 켜려면 다시 실행해 자동 시작 질문에 yes로 답하세요.'; fi
}

collect() {
  if [ -n "$CONFIG" ]; then load_config "$CONFIG"; fi
  if [ "$ASSUME_YES" = no ] && ! { : </dev/tty; } 2>/dev/null; then die '터미널이 없습니다. --config와 --yes를 함께 쓰세요.'; fi
  ask PLAYIT_KEY_1 '첫 번째 Playit 에이전트 키' '' secret
  if [ "$WSL" = yes ]; then ask NODE2_DISTRO '노드 2로 쓸 WSL 배포판 이름(없으면 Enter)' ''; fi
  if [ -n "${NODE2_DISTRO:-}" ]; then ask PLAYIT_KEY_2 '두 번째 Playit 에이전트 키' '' secret
  else PLAYIT_KEY_2=; fi
  ask API_HOST '관리 API 호스트 이름' astro.example.test
  valid_key "$PLAYIT_KEY_1" || die '첫 번째 Playit 키는 64자리 16진수여야 합니다.'
  check_node2
}

main() {
  local servers=(factory)
  while [ $# -gt 0 ]; do
    case $1 in
      --config) CONFIG=${2:?--config에 파일이 필요합니다.}; shift ;;
      --yes) ASSUME_YES=yes ;;
      --no-start) START=no ;;
      --help) usage; return ;;
      *) usage >&2; die "알 수 없는 옵션: $1" ;;
    esac
    shift
  done
  # Never stop without a message.
  set -E
  trap 'printf "\n오류: %s번째 줄의 명령이 실패했습니다. 고친 뒤 같은 명령을 다시 실행하세요.\n" "$LINENO" >&2' ERR
  (umask 077; mkdir -p "$WORK")
  preflight
  collect
  install_node
  find_tunnels
  ask_game FACTORY factory
  if [ -n "${SECOND_IP:-}" ]; then servers+=(second); ask_game SECOND second; fi
  if [ "$WSL" = no ]; then AUTOSTART=no; fi
  ask AUTOSTART 'Windows 로그인 때 자동으로 켤까요? (yes/no)' no
  check_values

  say '설치할 내용'
  note "노드 1: $NODE1_NAME${NODE2_NAME:+, 노드 2: $NODE2_NAME}"
  note "factory: $FACTORY_IP:$FACTORY_PORT → $FACTORY_ORIGIN"
  if [ -n "${SECOND_IP:-}" ]; then note "second:  $SECOND_IP:$SECOND_PORT → $SECOND_ORIGIN"; fi
  confirm '계속할까요?' || die '취소했습니다.'

  install_k3s
  check_deployed
  install_astroctl
  persist_host
  stage_site
  make_pki "$PKI" "$API_HOST"
  create_secrets
  join_node2
  deploy
  login
  configure_game factory FACTORY
  if [ -n "${SECOND_IP:-}" ]; then configure_game second SECOND; fi
  if [ "$START" = yes ]; then start_games "${servers[@]}"; fi
  autostart
  summary "${servers[@]}"
}

# Keep this last, so a download cut short runs nothing. Piped to bash, BASH_SOURCE is unset.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then main "$@"; fi
