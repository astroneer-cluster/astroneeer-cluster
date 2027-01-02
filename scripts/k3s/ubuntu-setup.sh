#!/usr/bin/env bash
# Install K3s, astroctl and the Astroneer game servers on Ubuntu in one run, with or without Playit tunnels.
# Runs inside Ubuntu, either installed directly or as a WSL 2 distribution.
# Usage: bash ubuntu-setup.sh [--config FILE] [--yes] [--no-start] | --help
#    or: curl -fsSL URL | bash -s -- [options]
# Guide: https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md
set -euo pipefail

# Choose the language with the rules of astroctl, which then answers in the same one.
choose_language() {
  local code
  read -r code <<< "${ASTROCTL_LANG:-}"  # also trims both ends
  code=${code%%[-_.@]*}
  case ${code,,} in
    # People often enter the country code. It counts only in ASTROCTL_LANG.
    kr) code=ko ;;
    jp) code=ja ;;
    '') read -r code <<< "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"; code=${code%%[-_.@]*} ;;
  esac
  case ${code,,} in ko | ja) echo "${code,,}" ;; *) echo en ;; esac
}
ASTROCTL_LANG=$(choose_language)
export ASTROCTL_LANG
# Character ranges below mean ASCII order, which en_US.UTF-8 does not follow.
export LC_ALL=C.UTF-8

K3S_VERSION='v1.35.5+k3s1'
ASTROCTL_VERSION='0.19.0'
if grep -qi microsoft /proc/sys/kernel/osrelease; then WSL=yes CTX=astro-wsl; else WSL=no CTX=astroneer; fi
# The home folder of astroctl also holds the files of this installer.
# WORK keeps the answers for the next run and the log of the last deployment. RUN holds the working files of this run.
WORK=$HOME/.astroneer/setup
RUN=
FINISHED=no
PKI=$HOME/.astroneer/pki
SITE_HOME=$HOME/.astroneer/site
# K3s keeps the worlds of new servers here. A world that exists stays in its folder.
STORAGE=$HOME/.astroneer/storage
API_IMAGE=ghcr.io/astroneer-cluster/astro-api
API_DIGEST=sha256:1ae957a51c54f62657fe7e057d24f1b042685aa0ab829851c76483d980f3559d
ROUTER_IMAGE=ghcr.io/astroneer-cluster/astro-router
ROUTER_DIGEST=sha256:5b6372dbcb90da483dff7321945bca293700348ff89adfe917960982cc94055c
CHECKER_IMAGE=ghcr.io/astroneer-cluster/astro-checker
CHECKER_DIGEST=sha256:67ccfe3903904d111a91596b3a4dab2668f088aa2c66a649cc8c9a3afb9c67ff
GAME_IMAGE=ghcr.io/astroneer-cluster/astroneer-game-server
GAME_DIGEST=sha256:6fd7a28809de322fe7af9282c64e62dd8d39cd1ffafff64c179aa6d5c8324fce
# Installers before 0.10.0 used this game image. A server keeps it until its owner changes it.
OLD_GAME_IMAGE=ghcr.io/birdhimself/astroneer-server
NODE_IMAGE=docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
PLAYIT_IMAGE=ghcr.io/playit-cloud/playit-agent@sha256:aa410c5bc0df8228d32c41adcd20572e9702ba08fcabf55b40aeafac5c1d0958

# Validity of new certificates. A run renews those that end within RENEW_DAYS, the limit that K3s has for its own.
CA_DAYS=825
LEAF_DAYS=397
RENEW_DAYS=120
K3S_KUBECONFIG=/etc/rancher/k3s/k3s.yaml
# Secrets that got renewed certificates in this run, with a space around each.
RENEWED=' '

# Accepted settings. Each may come from --config, the environment or a prompt.
KEYS=(PLAYIT PUBLIC_IP PLAYIT_KEY_1 PLAYIT_KEY_2 API_HOST NODE2_DISTRO AUTOSTART SERVER_COUNT STORAGE_CLASS STATIC_IP_ACL ACL_API_DIGEST ACL_ROUTER_DIGEST)
# Settings of each server, as SERVER_1_NAME, SERVER_2_NAME and so on.
SERVER_KEYS='ID|NAME|PASSWORD|OWNER|MAX_PLAYERS|IP|PORT|ORIGIN|NODE|CONNECTION|LAN|IP_ACL_PATH|EDGE_CIDR'
MIXED=no
# The relay of ROUTER_DIGEST does not start with more servers.
ROUTER_LIMIT=128
# Address of the relay inside the cluster. Playit tunnels need a fixed one.
RELAY_IP=10.43.0.203
# Addresses for the certificate of the management API, next to its host name.
API_IPS=()
ASSUME_YES=no
START=yes
CONFIG=
ADD_SERVER=
TUNNEL_IP=
ADD_FORWARDING=
SERVERS=()
declare -A FORWARDING=()

# ---------------------------------------------------------------- messages

# One block per language with the same keys. {1}, {2}, ... are replaced with values.

usage_en() {
  cat <<'TEXT'
Usage: bash ubuntu-setup.sh [options]
       curl -fsSL <address>/ubuntu-setup.sh | bash -s -- [options]

  --config FILE  settings file with KEY=value lines. You are asked for missing values.
                 Without this option, ~/.astroneer/.env is used if it exists.
                 Values in the file take priority over variables of the shell.
  --yes          skip the questions. The installer stops if a required value is missing.
  --no-start     deploy everything but do not start the games.
  --help         show this help

Language
  Set ASTROCTL_LANG to en, ko or ja. Without it, the installer follows your locale.
  curl -fsSL <address>/ubuntu-setup.sh | ASTROCTL_LANG=ja bash

Setting keys
  PLAYIT                yes uses Playit tunnels. no lets players connect to this computer directly.
  SERVER_1_CONNECTION   playit, router or server (no forwarding setup). Repeat for each server.
  STATIC_IP_ACL         required for a new router server, enabled automatically on one node
  ACL_API_DIGEST        optional override of the bundled API digest, set with ACL_ROUTER_DIGEST
  SERVER_1_IP_ACL_PATH  managed (verified source), upstream (translated), legacy (open)
  SERVER_1_EDGE_CIDR    optional outer IPv4 network per direct port
  SERVER_1_LAN          reachable address of the relay host in router mode (Windows host on WSL)
  PUBLIC_IP             address for players without Playit. Looked up when empty.
  PLAYIT_KEY_1          key of the first Playit agent (required with Playit)
  PLAYIT_KEY_2          key of the second agent, which runs on node 2
  NODE2_DISTRO          WSL distribution to use as node 2 (WSL only)
  API_HOST              host name of the management API (default astro.example.test)
  SERVER_COUNT          number of game servers (default 1)
  SERVER_1_ID           management ID of the first server (default factory)
  SERVER_1_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   its game settings
  SERVER_1_IP, _PORT, _ORIGIN
                        its address for players. Chosen by the installer when empty.
                        The other servers use SERVER_2_, SERVER_3_ and so on.
                        FACTORY_ and SECOND_ of earlier versions still set servers 1 and 2.
  STORAGE_CLASS         storage of the worlds of new servers (default local-path)
  SERVER_1_NODE         node for the world of a new server (default this computer)
  AUTOSTART             yes starts the distributions when you sign in to Windows. (WSL only)
  SUDO_PASSWORD         your password for sudo, for runs without a terminal. Only in the settings file.
TEXT
}

messages_en() {
  MESSAGES=(
    [error]='Error'
    [line_failed]='The command on line {1} failed. Fix the problem and run the same command again.'
    [run_kept]='The working files of this run are in {1}. They stay there until you run the installer again.'
    [run_left]='The working files of this run are in {1}. They stay there until the computer restarts.'
    [unknown_option]='Unknown option: {1}'
    [config_argument]='--config needs a file.'
    [config_missing]='The settings file does not exist: {1}'
    [config_line]='The settings file has a line that is not KEY=value.'
    [config_key]='The settings file has an unknown key: {1}'
    [config_from]='Settings from {1}'
    [config_open]='{1} still has the placeholder in the settings file. Enter the value, or leave it empty.'
    [no_terminal]='There is no terminal. Write the settings into ~/.astroneer/.env and use --yes.'
    [password_public]='Other users can read {1}, which has your password for sudo. Run chmod 600 on it.'
    [password_form]='Write SUDO_PASSWORD=password in {1} at the start of the line and without spaces around the equals sign.'
    [password_wrong]='sudo does not accept SUDO_PASSWORD in {1}. Quotes count as part of the password.'

    [connection]='{1} · Choose 1 Playit, 2 router port forwarding or 3 server only'
    [add_connection]='{1} · Choose 1 existing Playit tunnel, 2 UPnP or 3 manual port forwarding'
    [add_site]='Check the existing installation, saved server IDs and K3s context ({1}).'
    [add_router]='UPnP and manual port forwarding require a single native Ubuntu node. Use Playit on WSL.'
    [add_tunnel_ip]='Public IPv4 address of the existing Playit tunnel'
    [add_tunnel_port]='Public UDP port of this tunnel'
    [add_tunnel_missing]='No free Playit tunnel matches {1}:{2}. Register a UDP tunnel on the installed agent, set Local port to the public port and try again.'
    [add_agent_missing]='Register Playit agent {1} in the installer with its key, then try again.'
    [add_join]='In Steam open View → Game Servers → Favorites, add {1}:{2} and connect.'
    [add_interrupted]='The addition of {1} was interrupted. Check its state and resume with the same command.'
    [add_gateway]='The game is installed. Check the UPnP rule on the router. Retry verification with astroctl gateway {1} --context {2}.'
    [add_agent]='The key for Playit agent {1} differs from the installed key.'
    [connection_error]='{1} requires playit, router or server.'
    [forward_method]='{1} · Choose 1 UPnP or 2 manual port forwarding'
    [forward_error]='Choose 1 or 2.'
    [manual_wan]='{1} · Check the WAN IPv4 on router {2}. It must match {3}.'
    [manual_confirm]='Did you verify the same public IPv4 on the router?'
    [manual_sources]='{1} · Manual forwarding via {2}. Linux route on {4} uses {5}. Allow sources {3}/32 and {6} only. All clients sharing a source are included. Translation can hide original addresses.'
    [mixed_nodes]='A second Playit agent cannot share a relay pinned to one node. Use one relay.'
    [pick_tunnel]='{1} · Choose a Playit UDP port from {2}'
    [nat_warning]='The WAN address may be behind another router or CGNAT. Check the public address or choose another connection method.'
    [lan_target]='{1} · LAN address of the relay host reachable from the router'
    [local_address]='{1} · Local or explicitly configured IPv4 address'
    [missing_lan]='{1} · Cannot verify the LAN target. Set SERVER_{2}_LAN to the reachable host address before forwarding UDP {3}. In WSL verify the Windows network first.'
    [acl_error]='Cannot verify the ACL profile for {1}. Check the assignment, image digests and live policies. Keep the relay fenced until recovery.'
    [acl_new]='{1} · An empty allowlist blocks everyone. Verify original sources and use HTTPS to admit players.'
    [acl_sources]='{1} · IGD {2} reports WAN {3}. Linux route on {4} uses {5}. Allow sources {3}/32 and {6} only. All clients sharing a source are included. Translation can hide original addresses.'
    [acl_confirm]='Have you verified original sources and reply routing, and do you approve these two networks?'
    [acl_fenced]='{1} · Cannot confirm network and policy. Check the physical route on native Ubuntu, the router WAN address and UPnP if selected. For translated sources, filter before translation. Review via astroctl acl list {1}.'
    [acl_edge]='{1} · The edge filter admits only {2} even after ACL changes.'
    [acl_ready]='{1} · ACL applied. External access unverified.'
    [acl_cli]='Add a compatible version to PATH before setup. Check that astroctl capabilities includes static-ip-acl/v1.'
    [acl_skip]='{1} · Player IP rules unsupported. Filter before translation.'
    [manual_rule]='{1} · Open the router administration page, select port forwarding, add UDP {2} → {3}:{2} and save. Reserve this LAN address. Test from outside the LAN. Public access is unverified.'
    [ask_public_ip]='Public IPv4 address that players use to reach this computer'
    [ask_key_1]='Key of the first Playit agent'
    [ask_key_2]='Key of the second Playit agent'
    [ask_node2]='WSL distribution to use as node 2 (press Enter for none)'
    [ask_host]='Host name of the management API'
    [ask_count]='How many game servers do you want to install?'
    [ask_id]='Management ID of server {1}, used in commands such as astroctl start (a-z, 0-9, hyphen)'
    [ask_name]='{1}: server name shown in the game (ASCII characters only)'
    [ask_password]='{1}: password to join (press Enter for none)'
    [ask_owner]='{1}: Steam display name of the owner (press Enter for none)'
    [ask_players]='{1}: maximum number of players (1-8)'
    [ask_autostart]='Start automatically when you sign in to Windows? (yes/no)'
    [ask_continue]='Continue?'
    [cancelled]='Cancelled.'

    [playit_answer]='PLAYIT must be yes or no.'
    [public_ip_format]='{1} must be an IPv4 address that players can reach.'
    [port_used]='Another program or K3s uses UDP port {1}. Stop that program or choose another port with {2}.'
    [wsl_direct]='Warning. Other computers cannot reach servers in WSL unless you set up the network of Windows yourself. Playit works without that.'
    [key_1_format]='The first Playit key must be 64 hexadecimal digits.'
    [key_2_format]='The second Playit key must be 64 hexadecimal digits.'
    [keys_equal]='Both agents have the same key.'
    [node2_needs_key]='NODE2_DISTRO requires PLAYIT_KEY_2.'
    [key_needs_node2]='PLAYIT_KEY_2 requires NODE2_DISTRO.'
    [host_format]='The host name is invalid.'
    [value_invalid]='The value of {1} is invalid.'
    [origin_range]='{1} must be an address in 10.43.0.0/16.'
    [players_range]='{1} must be from 1 to 8.'
    [ascii_only]='{1} can contain only English letters, digits and ASCII symbols.'
    [ports_equal]='The servers {1} and {2} have the same port ({3}).'
    [count_format]='SERVER_COUNT must be a whole number of 1 or more.'
    [count_router]='This version of astro-router can serve {2} game servers, not {1}.'
    [id_format]='The management ID {1} cannot be used. Start with a letter and use 1-15 lowercase letters, digits or hyphens. Hyphens cannot be repeated or come last.'
    [id_reserved]='The management ID {1} is reserved. Enter another one.'
    [id_used]='The management ID {1} is already used by another server.'
    [retired_id]='Server {1} was deleted. Choose a different ID.'
    [retired_port]='UDP port {1} belonged to a deleted server. Use a different tunnel.'

    [tunnel_lookup]='Could not look up the tunnels from Playit. Check the key and the internet connection.'
    [tunnel_port]='Tunnel {1}: change the Local port ({2}) to the public port ({3}).'
    [tunnel_ip]='Tunnel {1}: change the Local IP ({2}) to an unused address in 10.43.0.0/16.'
    [tunnel_host]='Could not find the public address of {1}.'
    [no_tunnel]='No UDP tunnel was found for the agent. See how to prepare the Playit tunnels in the manual.'
    [tunnel_count]='{1} UDP ports with different numbers are needed, one for each game server, but Playit has {2}. Raise the Port count of a UDP tunnel, add another UDP tunnel or install fewer servers (SERVER_COUNT).'

    [check]='Checking this computer'
    [heat]='Warning. Package throttling exceeds 1% of uptime. Check cooling and fan control.'
    [swap]='Warning. Swap is in use. Check available memory.'
    [docker]='Warning. Running Docker containers share resources with K3s.'
    [not_root]='Run this as a regular user, not as root.'
    [moved]='Moved {1} to {2}'
    [wsl_systemd]='Set systemd=true under [boot] in /etc/wsl.conf and restart the distribution.'
    [no_systemd]='Ubuntu must be booted with systemd.'
    [cpu_unsupported]='Use x86_64 or a single native Ubuntu 24.04 node on ARM64. ARM64 does not support WSL or a second node.'
    [node_archive]='Could not select and verify a single Node.js 24 archive for Linux {1}.'
    [ubuntu_only]='Run this on Ubuntu.'
    [other_cluster]='{1} has the settings of another cluster. Move the file and run this again.'
    [is_agent]='This Ubuntu is a node of another cluster. Run this on node 1.'
    [packages]='Installing required packages'
    [network_left]='The network of K3s from a deleted or stopped WSL distribution is still active. Run wsl.exe --shutdown in PowerShell, which stops every WSL distribution, then run this installer again.'
    [ports_used]='Another program or WSL distribution uses ports that K3s needs: {1}'
    [ufw_blocks]='ufw blocks Pod traffic. Run this command and start again: sudo ufw allow from 10.42.0.0/16 && sudo ufw allow from 10.43.0.0/16'

    [plan]='What will be installed'
    [plan_node]='Node 1: {1}'
    [plan_nodes]='Node 1: {1}, node 2: {2}'
    [install]='Installing {1}'
    [k3s_version]='Another version of K3s is installed. This installer needs {1}.'
    [k3s_config]='{1} has other settings. Back it up, move it and run this again.'
    [bridge]='Preparing the bridge between the nodes'
    [k3s_restart]='Restarting K3s'
    [wait_nodes]='Waiting for the node and the system Pods.'
    [wait_timeout]='{1} was not ready in time.'
    [node_1]='The K3s node'
    [node_2]='Node 2'
    [old_context]='The {2} settings in {1} are out of date. Delete that context or move the file, then run this again.'
    [kubeconfig_kept]='Kept the previous kubeconfig: {1}'
    [line_missing]='Could not write {1}. For kubectl, add this line to the settings of your shell: {2}'

    [stage]='Preparing deployment files'
    [stage_failed]='Could not prepare the site files.'
    [image_left]='An image was not replaced.'
    [rendered]='Resources rendered: {1}'
    [pki]='Creating certificates and tokens'
    [renew]='Renewing certificates'
    [not_renewed]='{1} ends on {2}. It was not renewed, because its key or authority is missing here or not from this installer.'
    [kubeconfig_renewed]='Renewed the access to K3s in {1}'
    [checker]='Restarting the checker of {1} with its new certificate. The game keeps running'
    [secrets]='Creating namespaces, initial state and Secrets'
    [secret_kept]='Kept: {1}'

    [node2_wsl]='NODE2_DISTRO works only on WSL.'
    [node2_interop]='wsl.exe was not found. Enable WSL interop and run this again.'
    [node2_unreachable]='Could not open the distribution {1}.'
    [node2_same_host]='Both distributions have the same host name. Change one of them in /etc/wsl.conf.'
    [node2_systemd]='systemd is off in {1}.'
    [node2_server]='{1} has a K3s server. Back it up, remove it there with k3s-uninstall.sh, restart WSL with wsl.exe --shutdown and run this again.'
    [node2_agent]='Cannot verify that the K3s agent in {1} belongs to this cluster. Check its original cluster or choose a clean distribution for node 2.'
    [node2_ready]='Node 2 is already ready: {1}'
    [node2_join]='Joining node 2: {1}'

    [cluster_lookup]='Could not read the state of the cluster. Nothing was deployed. Run this again.'
    [deletion_lock]='A server deletion is in progress or interrupted. Check astro-router/astroctl-deletion before running the installer.'
    [world_left]='The existing server {1} is missing from your answers. Enter the number and management IDs of all installed servers.'
    [node2_missing]='This cluster has a second node. Enter NODE2_DISTRO and PLAYIT_KEY_2.'
    [class_missing]='K3s runs, but it has no storage class {1}. Nothing was deployed. Install that storage and run the same command again. Available storage classes: {2}'
    [class_kept]='{1} has no world yet, but it was already prepared for the storage class {2}. Nothing was deployed. Set STORAGE_CLASS={2}, or delete the empty server with this command and run the installer again: {3}'
    [node_missing]='The cluster has no node {1}. Nothing was deployed. Add the node and run the same command again. Available nodes: {2}'
    [node_wsl]='{1} cannot be used on WSL. All worlds stay on the first distribution. Remove the line from the settings.'
    [new_world]='The world of {1} goes to the storage class {2} on the node {3}.'
    [server_moved]='The address of the running {1} server differs from the new one ({2}). Stop it with astroctl stop {1} --wait and run this again.'
    [deploy]='Deploying'
    [old_game]='{1} keeps the earlier game image. To replace it and keep the world, back up and stop the server, then run: {2}'
    [running_kept]='Running game servers ({1}) are left as they are. Players may be disconnected for a moment.'
    [site_busy]='Another installation or server addition is in progress. Wait for it to finish before running this command again.'
    [games_changed]='The state of the game servers changed during the check. Run this again.'
    [restricted_game]='A game server uses restricted outbound traffic. Keep its prepared build and network controls with the restricted-egress.mjs workflow.'
    [login]='Signing in to the management API'

    [settings]='Applying game settings: {1}'
    [settings_kept]='{1}: a world already exists, so its game settings are not changed.'
    [settings_unfinished]='{1} is running although its initial settings are not finished. Stop it with astroctl stop {1} --wait and run this again.'
    [start]='Starting the game servers (the first start takes a few minutes)'
    [started]='{1}: already running'
    [start_failed]='{1} did not start. Check kubectl -n astro-servers logs {1}-0 -c game.'

    [autostart]='Registering the automatic start at Windows sign-in'
    [autostart_name]='The distribution name has unsupported characters.'
    [autostart_failed]='Could not register the automatic start in Windows: {1}'
    [autostart_done]='Registered: {1}'
    [no_powershell]='PowerShell was not found, so the automatic start was not registered.'

    [finished]='Done'
    [reply]='replies from outside {1}/15'
    [no_reply]='no reply from outside. Check that the Playit firewall allows the public IP address of this computer.'
    [reply_direct]='replies on this computer {1}/15'
    [no_reply_direct]='no reply on this computer. Check kubectl -n astro-router logs deploy/astro-router-relay.'
    [api_direct]='To manage the servers from another computer, copy two files from {2} to it and sign in there: astroctl auth login --url https://{1} --ca ingress-ca.crt --token-file operator.token'
    [not_started]='game not started'
    [manage]='Manage: astroctl status {1} (in a new terminal)'
    [pki_note]='Certificates and tokens: {1} (back them up and never share them)'
    [pki_end]='The certificates are valid until {1}. Run the installer again in the last {2} days before that to renew them.'
    [agents_note]='Claude Code, Codex and agy can manage the servers. Start them in {1}'
    [wsl_closes]='The servers stop when you close every WSL window. To start them automatically, run this again and answer yes to the question about automatic start.'
  )
}

usage_ko() {
  cat <<'TEXT'
사용법: bash ubuntu-setup.sh [옵션]
        curl -fsSL <주소>/ubuntu-setup.sh | bash -s -- [옵션]

  --config FILE  KEY=값 형식의 설정 파일. 없는 값은 물어봅니다.
                 지정하지 않으면 ~/.astroneer/.env가 있을 때 그 파일을 씁니다.
                 파일의 값이 셸 변수보다 우선합니다.
  --yes          확인 질문을 건너뜁니다. 필요한 값이 없으면 중단합니다.
  --no-start     배포까지만 하고 게임은 켜지 않습니다.
  --help         이 도움말

언어
  ASTROCTL_LANG에 en, ko, ja 중 하나를 지정합니다. 없으면 로캘을 따릅니다.
  curl -fsSL <주소>/ubuntu-setup.sh | ASTROCTL_LANG=ko bash

설정 키
  PLAYIT                yes이면 Playit 터널을 씁니다. no이면 플레이어가 이 컴퓨터에 직접 접속합니다.
  SERVER_1_CONNECTION   서버별로 playit, router 또는 server(포트 포워딩 설정 생략)를 선택합니다.
  STATIC_IP_ACL         새 공유기 연결 서버에 필수이며 단일 노드에서 자동 활성화
  ACL_API_DIGEST        기본 API 다이제스트를 변경할 때만 ACL_ROUTER_DIGEST와 함께 지정
  SERVER_1_IP_ACL_PATH  managed(원본 주소 확인), upstream(주소 변환), legacy(개방)
  SERVER_1_EDGE_CIDR    직접 연결 포트별 외부 IPv4 네트워크 제한(선택)
  SERVER_1_LAN          공유기에서 연결 가능한 릴레이 호스트 주소(WSL에서는 Windows 호스트)
  PUBLIC_IP             Playit 없이 플레이어가 접속할 주소. 비워 두면 조회합니다.
  PLAYIT_KEY_1          첫 번째 Playit 에이전트 키 (Playit을 쓸 때 필수)
  PLAYIT_KEY_2          노드 2에서 실행할 두 번째 에이전트 키
  NODE2_DISTRO          노드 2로 쓸 WSL 배포판 이름 (WSL 전용)
  API_HOST              관리 API 호스트 이름 (기본 astro.example.test)
  SERVER_COUNT          게임 서버 수 (기본 1)
  SERVER_1_ID           첫 번째 서버의 관리용 ID (기본 factory)
  SERVER_1_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   첫 번째 서버의 게임 설정
  SERVER_1_IP, _PORT, _ORIGIN
                        첫 번째 서버의 접속 주소. 비워 두면 설치 스크립트가 정합니다.
                        다른 서버는 SERVER_2_, SERVER_3_처럼 번호를 바꿉니다.
                        이전 버전의 FACTORY_와 SECOND_도 1번과 2번 서버의 설정으로 씁니다.
  STORAGE_CLASS         새 서버의 월드를 저장할 스토리지 클래스 (기본 local-path)
  SERVER_1_NODE         새 서버의 월드를 만들 노드 (기본 이 컴퓨터)
  AUTOSTART             yes이면 Windows 로그인 때 배포판을 자동으로 켭니다. (WSL 전용)
  SUDO_PASSWORD         터미널 없이 실행할 때 쓰는 sudo 암호. 설정 파일에만 적습니다.
TEXT
}

messages_ko() {
  MESSAGES=(
    [error]='오류'
    [line_failed]='{1}번째 줄의 명령이 실패했습니다. 고친 뒤 같은 명령을 다시 실행하세요.'
    [run_kept]='이번 실행의 작업 파일은 {1}에 있습니다. 설치 스크립트를 다시 실행할 때까지 남겨 둡니다.'
    [run_left]='이번 실행의 작업 파일은 {1}에 있습니다. 컴퓨터를 다시 시작하면 사라집니다.'
    [unknown_option]='알 수 없는 옵션: {1}'
    [config_argument]='--config에 파일이 필요합니다.'
    [config_missing]='설정 파일이 없습니다: {1}'
    [config_line]='설정 파일에 KEY=값 형식이 아닌 줄이 있습니다.'
    [config_key]='설정 파일에 알 수 없는 키가 있습니다: {1}'
    [config_from]='설정 파일: {1}'
    [config_open]='설정 파일의 {1} 값이 아직 예시 그대로입니다. 값을 입력하거나 비워 두세요.'
    [no_terminal]='터미널이 없습니다. ~/.astroneer/.env에 설정을 적고 --yes를 쓰세요.'
    [password_public]='sudo 암호가 든 {1} 을(를) 다른 사용자가 읽을 수 있습니다. chmod 600을 실행하세요.'
    [password_form]='{1} 에 SUDO_PASSWORD=암호 형식으로 적으세요. 줄 맨 앞에서 시작하고 등호 앞뒤에 공백을 넣지 않습니다.'
    [password_wrong]='sudo가 {1} 의 SUDO_PASSWORD를 받아들이지 않습니다. 따옴표도 암호의 일부로 봅니다.'

    [connection]='{1} · 접속 방식 선택 1 Playit, 2 공유기 포트 포워딩, 3 서버만 실행'
    [add_connection]='{1} · 접속 방식 선택 1 기존 Playit 터널, 2 UPnP, 3 직접 포트 포워딩'
    [add_site]='기존 설치, 저장된 서버 ID와 K3s 컨텍스트({1})를 확인하세요.'
    [add_router]='UPnP와 직접 포트 포워딩은 Ubuntu를 직접 설치한 단일 노드에서 사용할 수 있습니다. WSL에서는 Playit을 사용하세요.'
    [add_tunnel_ip]='이미 만든 Playit 터널의 공인 IPv4 주소'
    [add_tunnel_port]='이 터널의 공개 UDP 포트'
    [add_tunnel_missing]='{1}:{2}에 해당하는 빈 Playit 터널이 없습니다. 이미 설치된 에이전트에 UDP 터널을 등록하고 Local port를 공개 포트와 같게 지정한 뒤 다시 시도하세요.'
    [add_agent_missing]='설치 프로그램에서 키를 입력해 Playit 에이전트 {1}을 먼저 등록한 뒤 다시 시도하세요.'
    [add_join]='Steam에서 보기 → 게임 서버 → 즐겨찾기를 열고 {1}:{2}을 추가한 뒤 접속하세요.'
    [add_interrupted]='{1} 서버 추가가 중단되었습니다. 상태를 확인하고 같은 명령으로 이어서 진행하세요.'
    [add_gateway]='게임 서버를 설치했습니다. 공유기의 UPnP 규칙을 확인한 뒤 astroctl gateway {1} --context {2} 명령으로 다시 검증하세요.'
    [add_agent]='Playit 에이전트 {1}의 키가 설치된 키와 다릅니다.'
    [connection_error]='{1}에는 playit, router 또는 server를 입력하세요.'
    [forward_method]='{1} · 포트 포워딩 방식 선택 1 UPnP, 2 수동 설정'
    [forward_error]='1 또는 2를 입력하세요.'
    [manual_wan]='{1} · 공유기 {2}의 관리 화면에서 WAN IPv4가 {3}과 일치하는지 확인하세요.'
    [manual_confirm]='공유기에서 같은 공인 IPv4 주소를 확인하셨나요?'
    [manual_sources]='{1} · 공유기 {2}에 수동으로 설정합니다. Linux 경로는 {4}의 {5}를 씁니다. 출발지 {3}/32와 {6}만 허용합니다. 같은 주소를 공유하면 모두 허용되며 주소 변환 시 원래 출발지가 보이지 않을 수 있습니다.'
    [mixed_nodes]='한 노드에 고정한 릴레이와 두 번째 Playit 에이전트는 함께 쓸 수 없습니다. 릴레이 한 대만 사용하세요.'
    [pick_tunnel]='{1} · Playit UDP 포트를 선택하세요 {2}'
    [nat_warning]='WAN 주소가 다른 공유기나 CGNAT 뒤에 있을 수 있습니다. 공인 주소를 확인하거나 다른 접속 방식을 선택하세요.'
    [lan_target]='{1} · 공유기에서 연결할 수 있는 릴레이 호스트의 LAN 주소'
    [local_address]='{1} · 로컬 주소 또는 지정한 IPv4 주소'
    [missing_lan]='{1} · LAN 대상을 확인하지 못했습니다. UDP {3} 포워딩 전에 연결 가능한 호스트 주소를 SERVER_{2}_LAN에 지정하세요. WSL에서는 먼저 Windows 네트워크를 확인하세요.'
    [acl_error]='{1}의 ACL 구성을 확인하지 못했습니다. 할당, 이미지 다이제스트와 적용 중인 정책을 확인하고 복구할 때까지 릴레이를 차단하세요.'
    [acl_new]='{1} · 빈 허용 목록은 모두를 차단합니다. 원본 주소가 유지되는지 확인하고 HTTPS로 플레이어를 허용하세요.'
    [acl_sources]='{1} · 공유기 {2}의 공인 주소는 {3}입니다. Linux 경로는 {4}의 {5}를 씁니다. 출발지 {3}/32와 {6}만 허용합니다. 같은 주소를 공유하면 모두 허용되며 주소 변환 시 원래 출발지가 보이지 않을 수 있습니다.'
    [acl_confirm]='원본 출발지 유지와 응답 경로를 확인했고 두 허용 규칙에 동의하시나요?'
    [acl_fenced]='{1} · 네트워크와 정책을 확인할 수 없습니다. Ubuntu의 물리 네트워크 경로와 공유기 WAN 주소를 확인하세요. UPnP를 선택했다면 해당 설정도 확인하세요. 주소가 변환되면 변환 전에 필터링하세요. 정책 조회 명령은 astroctl acl list {1}입니다.'
    [acl_edge]='{1} · ACL 변경 후에도 외부 필터는 {2} 범위만 통과시킵니다.'
    [acl_ready]='{1} · ACL 적용을 확인했습니다. 외부 접속은 확인되지 않았습니다.'
    [acl_cli]='설치 전에 호환되는 astroctl을 PATH에 추가하세요. astroctl capabilities 결과에 static-ip-acl/v1 항목이 있는지 확인하세요.'
    [acl_skip]='{1} · 플레이어 IP 규칙을 지원하지 않습니다. 주소 변환 전에 필터를 적용하세요.'
    [manual_rule]='{1} · 공유기 관리자 페이지의 포트 포워딩 메뉴에서 UDP {2} → {3}:{2} 규칙을 추가하고 저장하세요. LAN 주소를 고정하고 외부에서 접속을 시험하세요. 외부 접속은 확인되지 않았습니다.'
    [ask_public_ip]='플레이어가 이 컴퓨터에 접속할 때 쓸 공인 IPv4 주소'
    [ask_key_1]='첫 번째 Playit 에이전트 키'
    [ask_key_2]='두 번째 Playit 에이전트 키'
    [ask_node2]='노드 2로 쓸 WSL 배포판 이름(없으면 Enter)'
    [ask_host]='관리 API 호스트 이름'
    [ask_count]='게임 서버를 몇 대 설치할까요?'
    [ask_id]='{1}번 서버의 관리용 ID. astroctl start 같은 명령에 씁니다. (a-z, 0-9, 하이픈)'
    [ask_name]='{1}: 게임에 표시할 서버 이름(영문)'
    [ask_password]='{1} 접속 암호(없으면 Enter)'
    [ask_owner]='{1} 소유자의 Steam 표시 이름(없으면 Enter)'
    [ask_players]='{1} 최대 인원(1-8)'
    [ask_autostart]='Windows 로그인 때 자동으로 켤까요? (yes/no)'
    [ask_continue]='계속할까요?'
    [cancelled]='취소했습니다.'

    [playit_answer]='PLAYIT에는 yes 또는 no를 입력하세요.'
    [public_ip_format]='{1} 에는 플레이어가 접속할 수 있는 IPv4 주소를 입력하세요.'
    [port_used]='다른 프로그램이나 K3s가 UDP 포트 {1}을 사용 중입니다. 그 프로그램을 종료하거나 {2} 값으로 다른 포트를 지정하세요.'
    [wsl_direct]='주의. Windows 네트워크를 직접 설정하지 않으면 다른 컴퓨터에서 WSL의 서버에 접속할 수 없습니다. Playit을 쓰면 설정이 필요 없습니다.'
    [key_1_format]='첫 번째 Playit 키는 64자리 16진수여야 합니다.'
    [key_2_format]='두 번째 Playit 키는 64자리 16진수여야 합니다.'
    [keys_equal]='두 에이전트의 키가 같습니다.'
    [node2_needs_key]='NODE2_DISTRO에는 PLAYIT_KEY_2가 필요합니다.'
    [key_needs_node2]='PLAYIT_KEY_2에는 NODE2_DISTRO가 필요합니다.'
    [host_format]='호스트 이름이 올바르지 않습니다.'
    [value_invalid]='{1} 값이 올바르지 않습니다.'
    [origin_range]='{1} 는 10.43.0.0/16의 주소여야 합니다.'
    [players_range]='{1} 는 1부터 8까지입니다.'
    [ascii_only]='{1} 에는 영문, 숫자와 ASCII 기호만 쓸 수 있습니다.'
    [ports_equal]='{1} 서버와 {2} 서버의 포트({3})가 같습니다.'
    [count_format]='SERVER_COUNT에는 1 이상의 정수를 입력하세요.'
    [count_router]='이 버전의 astro-router는 게임 서버를 {2}대까지 처리합니다. {1}대는 설치할 수 없습니다.'
    [id_format]='관리용 ID {1} 은 쓸 수 없습니다. 영문 소문자로 시작하고 소문자, 숫자, 하이픈으로 1-15자를 입력하세요. 하이픈은 연달아 쓰거나 끝에 쓸 수 없습니다.'
    [id_reserved]='관리용 ID {1} 은 예약되어 있어 쓸 수 없습니다. 다른 ID를 입력하세요.'
    [id_used]='관리용 ID {1} 은 다른 서버가 쓰고 있습니다.'
    [retired_id]='서버 {1}은 삭제됐습니다. 다른 ID를 선택하세요.'
    [retired_port]='UDP 포트 {1}은 삭제한 서버에서 사용했습니다. 다른 터널을 사용하세요.'

    [tunnel_lookup]='Playit에서 터널을 조회하지 못했습니다. 키와 인터넷 연결을 확인하세요.'
    [tunnel_port]='{1} 터널의 Local port({2})를 공개 포트({3})와 같게 바꾸세요.'
    [tunnel_ip]='{1} 터널의 Local IP({2})를 10.43.0.0/16의 비어 있는 주소로 바꾸세요.'
    [tunnel_host]='{1} 의 공인 주소를 찾지 못했습니다.'
    [no_tunnel]='에이전트에 UDP 터널이 없습니다. 매뉴얼의 Playit 터널 준비 단계를 확인하세요.'
    [tunnel_count]='게임 서버마다 번호가 다른 UDP 포트가 하나씩, 모두 {1}개 필요하지만 Playit에는 {2}개 있습니다. UDP 터널의 Port count를 늘리거나, UDP 터널을 추가하거나, 서버 수(SERVER_COUNT)를 줄이세요.'

    [check]='환경 확인'
    [heat]='주의. CPU 열 스로틀 누적 시간이 가동 시간의 1%를 넘습니다. 냉각과 팬 제어를 확인하세요.'
    [swap]='주의. 스왑을 사용 중입니다. 여유 메모리를 확인하세요.'
    [docker]='주의. 실행 중인 Docker 컨테이너가 K3s와 자원을 공유합니다.'
    [not_root]='root가 아닌 일반 사용자로 실행하세요.'
    [moved]='폴더를 옮겼습니다: {1} → {2}'
    [wsl_systemd]='/etc/wsl.conf에 [boot] systemd=true를 설정하고 배포판을 다시 시작하세요.'
    [no_systemd]='systemd로 부팅한 Ubuntu가 필요합니다.'
    [cpu_unsupported]='x86_64 또는 Ubuntu 24.04를 직접 설치한 ARM64 노드 1대를 사용하세요. ARM64에서는 WSL과 두 번째 노드를 지원하지 않습니다.'
    [node_archive]='Linux {1}용 Node.js 24 압축 파일을 찾거나 검증하지 못했습니다.'
    [ubuntu_only]='Ubuntu에서 실행하세요.'
    [other_cluster]='{1} 에 다른 클러스터 설정이 있습니다. 옮긴 뒤 다시 실행하세요.'
    [is_agent]='이 Ubuntu는 다른 클러스터의 노드입니다. 노드 1에서 실행하세요.'
    [packages]='필요한 패키지 설치'
    [network_left]='삭제하거나 종료한 WSL 배포판의 K3s 네트워크가 남아 있습니다. PowerShell에서 wsl.exe --shutdown을 실행한 뒤 설치 스크립트를 다시 실행하세요. 실행 중인 WSL 배포판이 모두 꺼집니다.'
    [ports_used]='K3s가 쓸 포트를 다른 프로그램이나 WSL 배포판이 사용 중입니다: {1}'
    [ufw_blocks]='ufw가 Pod 통신을 막습니다. 다음을 실행한 뒤 다시 시작하세요: sudo ufw allow from 10.42.0.0/16 && sudo ufw allow from 10.43.0.0/16'

    [plan]='설치할 내용'
    [plan_node]='노드 1: {1}'
    [plan_nodes]='노드 1: {1}, 노드 2: {2}'
    [install]='{1} 설치'
    [k3s_version]='다른 버전의 K3s가 있습니다. {1} 이 필요합니다.'
    [k3s_config]='{1} 에 다른 설정이 있습니다. 백업하고 옮긴 뒤 다시 실행하세요.'
    [bridge]='노드 연결용 브리지 준비'
    [k3s_restart]='K3s 재시작'
    [wait_nodes]='노드와 시스템 Pod를 기다립니다.'
    [wait_timeout]='{1} 준비 시간이 초과됐습니다.'
    [node_1]='K3s 노드'
    [node_2]='노드 2'
    [old_context]='{1} 의 {2} 설정이 오래됐습니다. 그 컨텍스트를 지우거나 파일을 옮긴 뒤 다시 실행하세요.'
    [kubeconfig_kept]='이전 kubeconfig 보관: {1}'
    [line_missing]='{1} 파일에 쓸 수 없습니다. kubectl을 쓰려면 셸 설정에 다음 줄을 추가하세요: {2}'

    [stage]='배포 파일 준비'
    [stage_failed]='사이트 파일을 준비하지 못했습니다.'
    [image_left]='교체되지 않은 이미지가 있습니다.'
    [rendered]='렌더링 완료: {1}개 리소스'
    [pki]='인증서와 토큰 생성'
    [renew]='인증서 갱신'
    [not_renewed]='{1}의 만료일은 {2}입니다. 키나 인증 기관이 이곳에 없거나 이 설치 스크립트가 만든 것이 아니어서 갱신하지 않았습니다.'
    [kubeconfig_renewed]='{1}의 K3s 접속 인증서를 갱신했습니다'
    [checker]='{1}의 체커를 새 인증서로 재시작. 게임은 계속 실행됩니다'
    [secrets]='네임스페이스, 초기 상태와 Secret 등록'
    [secret_kept]='유지: {1}'

    [node2_wsl]='NODE2_DISTRO는 WSL에서만 쓸 수 있습니다.'
    [node2_interop]='wsl.exe를 찾을 수 없습니다. WSL interop을 켜고 다시 실행하세요.'
    [node2_unreachable]='배포판 {1} 에 접속하지 못했습니다.'
    [node2_same_host]='두 배포판의 호스트 이름이 같습니다. 하나를 /etc/wsl.conf에서 바꾸세요.'
    [node2_systemd]='{1} 에서 systemd가 꺼져 있습니다.'
    [node2_server]='{1} 에 K3s 서버가 있습니다. 백업한 뒤 그곳에서 k3s-uninstall.sh로 제거하고, wsl.exe --shutdown으로 WSL을 재시작한 다음 다시 실행하세요.'
    [node2_agent]='{1}의 K3s 에이전트가 이 클러스터에 속하는지 확인할 수 없습니다. 원래 클러스터를 확인하거나 노드 2에 새 배포판을 선택하세요.'
    [node2_ready]='노드 2가 이미 준비돼 있습니다: {1}'
    [node2_join]='노드 2 참여: {1}'

    [cluster_lookup]='클러스터 상태를 조회하지 못했습니다. 아무것도 배포하지 않았습니다. 다시 실행하세요.'
    [deletion_lock]='서버 삭제가 진행 중이거나 중단됐습니다. 설치 전에 astro-router/astroctl-deletion 을 확인하세요.'
    [world_left]='이미 설치한 {1} 서버가 입력에서 빠졌습니다. 이미 설치한 모든 서버의 수와 관리용 ID를 입력하세요.'
    [node2_missing]='노드 2가 연결된 클러스터입니다. NODE2_DISTRO와 PLAYIT_KEY_2를 입력하세요.'
    [class_missing]='K3s는 실행 중이지만 스토리지 클래스 {1} 이(가) 없습니다. 아무것도 배포하지 않았습니다. 해당 스토리지를 설치한 뒤 같은 명령을 다시 실행하세요. 사용할 수 있는 스토리지 클래스: {2}'
    [class_kept]='{1} 서버는 아직 월드가 없지만 이미 스토리지 클래스 {2} 로 준비되어 있습니다. 아무것도 배포하지 않았습니다. STORAGE_CLASS={2} 로 설정하거나, 다음 명령으로 빈 서버를 삭제한 뒤 설치 스크립트를 다시 실행하세요: {3}'
    [node_missing]='클러스터에 노드 {1} 이(가) 없습니다. 아무것도 배포하지 않았습니다. 노드를 추가한 뒤 같은 명령을 다시 실행하세요. 사용할 수 있는 노드: {2}'
    [node_wsl]='WSL에서는 {1} 을(를) 쓸 수 없습니다. 모든 월드는 첫 번째 배포판에 있어야 합니다. 설정에서 이 줄을 지우세요.'
    [new_world]='{1} 서버의 월드는 노드 {3} 에서 스토리지 클래스 {2} 에 만듭니다.'
    [server_moved]='실행 중인 {1} 서버의 주소가 새 주소({2})와 다릅니다. astroctl stop {1} --wait 로 중지한 뒤 다시 실행하세요.'
    [deploy]='배포'
    [old_game]='{1}: 이전 게임 이미지를 그대로 씁니다. 월드를 유지하면서 교체하려면 백업하고 서버를 중지한 뒤 실행하세요: {2}'
    [running_kept]='실행 중인 게임 서버({1})는 그대로 둡니다. 접속이 잠시 끊길 수 있습니다.'
    [site_busy]='다른 설치 또는 서버 추가 작업이 진행 중입니다. 작업이 끝난 뒤 다시 실행하세요.'
    [games_changed]='확인하는 동안 게임 서버 상태가 바뀌었습니다. 다시 실행하세요.'
    [restricted_game]='외부 통신을 제한한 게임 서버가 있습니다. 준비된 빌드와 통신 제한을 유지하려면 restricted-egress.mjs 절차를 사용하세요.'
    [login]='관리 API 로그인'

    [settings]='{1} 게임 설정'
    [settings_kept]='{1}: 기존 월드가 있어 게임 설정을 바꾸지 않습니다.'
    [settings_unfinished]='{1} 의 초기 설정이 끝나지 않은 채 게임이 실행 중입니다. astroctl stop {1} --wait 로 중지한 뒤 다시 실행하세요.'
    [start]='게임 서버 시작 (첫 실행은 몇 분 걸립니다)'
    [started]='{1}: 이미 실행 중'
    [start_failed]='{1} 시작에 실패했습니다. kubectl -n astro-servers logs {1}-0 -c game 을 확인하세요.'

    [autostart]='Windows 로그인 시 자동 시작 등록'
    [autostart_name]='배포판 이름에 지원하지 않는 문자가 있습니다.'
    [autostart_failed]='Windows에 자동 시작을 등록하지 못했습니다: {1}'
    [autostart_done]='등록: {1}'
    [no_powershell]='PowerShell을 찾지 못해 자동 시작을 등록하지 않았습니다.'

    [finished]='완료'
    [reply]='외부 응답 {1}/15'
    [no_reply]='외부 응답 없음. Playit 방화벽에 이 PC의 공인 IP가 허용됐는지 확인하세요.'
    [reply_direct]='이 컴퓨터에서 확인한 응답 {1}/15'
    [no_reply_direct]='이 컴퓨터에서 확인한 응답 없음. kubectl -n astro-router logs deploy/astro-router-relay 를 확인하세요.'
    [api_direct]='다른 컴퓨터에서 서버를 관리하려면 {2} 의 파일 두 개를 그 컴퓨터에 복사하고 로그인하세요: astroctl auth login --url https://{1} --ca ingress-ca.crt --token-file operator.token'
    [not_started]='게임 시작 안 함'
    [manage]='관리: astroctl status {1} (새 터미널에서 실행)'
    [pki_note]='인증서와 토큰: {1} (백업하고 공유하지 마세요)'
    [pki_end]='인증서는 {1}까지 유효합니다. 만료 전 {2}일 안에 설치 스크립트를 다시 실행하면 갱신됩니다.'
    [agents_note]='Claude Code, Codex, agy로도 서버를 관리할 수 있습니다. {1} 폴더에서 실행하세요'
    [wsl_closes]='WSL 창을 모두 닫으면 서버가 꺼집니다. 자동으로 켜려면 다시 실행해 자동 시작 질문에 yes로 답하세요.'
  )
}

usage_ja() {
  cat <<'TEXT'
使い方: bash ubuntu-setup.sh [オプション]
        curl -fsSL <アドレス>/ubuntu-setup.sh | bash -s -- [オプション]

  --config FILE  KEY=値 形式の設定ファイル。足りない値は質問します。
                 指定しない場合、~/.astroneer/.env があればそのファイルを使います。
                 ファイルの値はシェル変数より優先されます。
  --yes          質問を省略します。必要な値がない場合は中止します。
  --no-start     デプロイまで行い、ゲームは起動しません。
  --help         このヘルプを表示

言語
  ASTROCTL_LANG に en、ko、ja のいずれかを指定します。未指定ならロケールに従います。
  curl -fsSL <アドレス>/ubuntu-setup.sh | ASTROCTL_LANG=ja bash

設定キー
  PLAYIT                yes なら Playit トンネルを使います。no ならプレイヤーがこのコンピューターに直接接続します。
  SERVER_1_CONNECTION   サーバーごとに playit、router、server（転送設定なし）から選択します。
  STATIC_IP_ACL         新しいルーター接続に必須。単一ノードで自動的に有効化
  ACL_API_DIGEST        既定の API ダイジェストを変更するときだけ ACL_ROUTER_DIGEST と一緒に指定
  SERVER_1_IP_ACL_PATH  managed（送信元を確認済み）、upstream（変換あり）、legacy（開放）
  SERVER_1_EDGE_CIDR    直接接続ポートごとに外側の IPv4 ネットワークを制限（任意）
  SERVER_1_LAN          ルーターから到達できるリレーホストのアドレス（WSL では Windows ホスト）
  PUBLIC_IP             Playit なしでプレイヤーが接続するアドレス。空の場合は取得します。
  PLAYIT_KEY_1          1 つ目の Playit エージェントのキー (Playit を使う場合は必須)
  PLAYIT_KEY_2          ノード 2 で実行する 2 つ目のエージェントのキー
  NODE2_DISTRO          ノード 2 にする WSL ディストリビューション名 (WSL 専用)
  API_HOST              管理 API のホスト名 (既定値 astro.example.test)
  SERVER_COUNT          ゲームサーバーの台数 (既定値 1)
  SERVER_1_ID           1 台目のサーバーの管理用 ID (既定値 factory)
  SERVER_1_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   1 台目のサーバーのゲーム設定
  SERVER_1_IP, _PORT, _ORIGIN
                        1 台目の接続先アドレス。空の場合はインストーラーが決めます。
                        ほかのサーバーは SERVER_2_、SERVER_3_ のように番号を変えます。
                        以前のバージョンの FACTORY_ と SECOND_ も 1 台目と 2 台目の設定として使えます。
  STORAGE_CLASS         新しいサーバーのワールドを保存するストレージクラス (既定値 local-path)
  SERVER_1_NODE         新しいサーバーのワールドを作成するノード (既定値 このコンピューター)
  AUTOSTART             yes なら Windows へのサインイン時に自動で起動します。(WSL 専用)
  SUDO_PASSWORD         端末なしで実行するときの sudo のパスワード。設定ファイルにだけ書きます。
TEXT
}

messages_ja() {
  MESSAGES=(
    [error]='エラー'
    [line_failed]='{1} 行目のコマンドが失敗しました。問題を解決してから、同じコマンドをもう一度実行してください。'
    [run_kept]='今回の作業ファイルは {1} にあります。インストーラーをもう一度実行するまで残ります。'
    [run_left]='今回の作業ファイルは {1} にあります。コンピューターを再起動すると削除されます。'
    [unknown_option]='不明なオプション: {1}'
    [config_argument]='--config にはファイルが必要です。'
    [config_missing]='設定ファイルがありません: {1}'
    [config_line]='設定ファイルに KEY=値 形式ではない行があります。'
    [config_key]='設定ファイルに不明なキーがあります: {1}'
    [config_from]='設定ファイル: {1}'
    [config_open]='設定ファイルの {1} が例のままです。値を入力するか、空にしてください。'
    [no_terminal]='ターミナルがありません。~/.astroneer/.env に設定を書いて --yes を使用してください。'
    [password_public]='sudo のパスワードを含む {1} をほかのユーザーが読み取れます。chmod 600 を実行してください。'
    [password_form]='{1} に SUDO_PASSWORD=パスワード の形式で書いてください。行の先頭から始め、等号の前後に空白を入れません。'
    [password_wrong]='sudo が {1} の SUDO_PASSWORD を受け付けません。引用符もパスワードの一部とみなします。'

    [connection]='{1} · 接続方法を選択 1 Playit、2 ルーターのポート転送、3 サーバーのみ'
    [add_connection]='{1} · 接続方法を選択 1 既存の Playit トンネル、2 UPnP、3 手動ポート転送'
    [add_site]='既存のインストール、保存されたサーバー ID、K3s コンテキスト ({1}) を確認してください。'
    [add_router]='UPnP と手動ポート転送は Ubuntu を直接インストールした単一ノードで利用できます。WSL では Playit を使ってください。'
    [add_tunnel_ip]='作成済みの Playit トンネルのグローバル IPv4 アドレス'
    [add_tunnel_port]='このトンネルの公開 UDP ポート'
    [add_tunnel_missing]='{1}:{2} に一致する空き Playit トンネルがありません。インストール済みのエージェントに UDP トンネルを登録し、Local port を公開ポートと同じにしてから再度お試しください。'
    [add_agent_missing]='インストーラーでキーを入力して Playit エージェント {1} を先に登録し、再度お試しください。'
    [add_join]='Steam の表示 → ゲームサーバー → お気に入りに {1}:{2} を追加して接続してください。'
    [add_interrupted]='{1} の追加が中断されました。状態を確認して同じコマンドで再開してください。'
    [add_gateway]='ゲームサーバーをインストールしました。ルーターの UPnP ルールを確認し、astroctl gateway {1} --context {2} で再度検証してください。'
    [add_agent]='Playit エージェント {1} のキーがインストール済みのキーと異なります。'
    [connection_error]='{1} に playit、router または server を指定してください。'
    [forward_method]='{1} · ポート転送方法を選択 1 UPnP、2 手動設定'
    [forward_error]='1 または 2 を入力してください。'
    [manual_wan]='{1} · ルーター {2} の管理画面で WAN IPv4 が {3} と一致するか確認してください。'
    [manual_confirm]='ルーターで同じグローバル IPv4 アドレスを確認しましたか？'
    [manual_sources]='{1} · ルーター {2} に手動で設定します。Linux の経路は {4} の {5} を使います。送信元 {3}/32 と {6} のみ許可します。アドレスを共有する全員が対象です。変換で元の送信元が隠れる場合があります。'
    [mixed_nodes]='一つのノードに固定したリレーは二つ目の Playit エージェントと併用できません。リレーを一つにしてください。'
    [pick_tunnel]='{1} · Playit の UDP ポートを選んでください {2}'
    [nat_warning]='WAN アドレスが別のルーターまたは CGNAT の背後にある可能性があります。公開アドレスを確認するか、別の接続方法を選んでください。'
    [lan_target]='{1} · ルーターから到達できるリレーホストの LAN アドレス'
    [local_address]='{1} · ローカルまたは指定した IPv4 アドレス'
    [missing_lan]='{1} · LAN 宛先を確認できません。UDP {3} を転送する前に SERVER_{2}_LAN に到達できるホストのアドレスを指定してください。WSL では先に Windows ネットワークを確認してください。'
    [acl_error]='{1} の ACL 構成を確認できません。割り当て、イメージのダイジェストとポリシーを確認し、復旧するまでリレーを遮断してください。'
    [acl_new]='{1} · 空の許可リストは全員を遮断します。送信元が保持されることを確認し、HTTPS でプレイヤーを許可してください。'
    [acl_sources]='{1} · ルーター {2} の WAN は {3} です。Linux の経路は {4} の {5} を使います。送信元 {3}/32 と {6} のみ許可します。アドレスを共有する全員が対象です。変換で元の送信元が隠れる場合があります。'
    [acl_confirm]='元の送信元の保持と応答経路を確認し、この 2 つのルールを許可しますか？'
    [acl_fenced]='{1} · ネットワークとポリシーを確認できません。Ubuntu の物理経路とルーターの WAN アドレスを確認してください。UPnP を選択した場合はその設定も確認してください。アドレス変換前にフィルターを適用してください。確認コマンドは astroctl acl list {1} です。'
    [acl_edge]='{1} · ACL の変更後も外側のフィルターを通過できるのは {2} の範囲だけです。'
    [acl_ready]='{1} · ACL の適用を確認しました。外部からの接続は未確認です。'
    [acl_cli]='セットアップ前に対応する astroctl を PATH に追加してください。astroctl capabilities に static-ip-acl/v1 があることを確認してください。'
    [acl_skip]='{1} · プレイヤー IP ルールには非対応です。変換前にフィルターを適用してください。'
    [manual_rule]='{1} · ルーター管理画面のポート転送メニューで UDP {2} → {3}:{2} を追加して保存してください。LAN アドレスを固定し、外部から接続を確認してください。外部接続は未確認です。'
    [ask_public_ip]='プレイヤーがこのコンピューターに接続するためのグローバル IPv4 アドレス'
    [ask_key_1]='1 つ目の Playit エージェントのキー'
    [ask_key_2]='2 つ目の Playit エージェントのキー'
    [ask_node2]='ノード 2 にする WSL ディストリビューション名 (なければ Enter)'
    [ask_host]='管理 API のホスト名'
    [ask_count]='ゲームサーバーを何台インストールしますか?'
    [ask_id]='サーバー {1} の管理用 ID。astroctl start などのコマンドで使います (a-z、0-9、ハイフン)'
    [ask_name]='{1}: ゲームに表示するサーバー名 (半角英数字と記号)'
    [ask_password]='{1} の参加パスワード (なければ Enter)'
    [ask_owner]='{1} の所有者の Steam 表示名 (なければ Enter)'
    [ask_players]='{1} の最大人数 (1-8)'
    [ask_autostart]='Windows へのサインイン時に自動で起動しますか? (yes/no)'
    [ask_continue]='続行しますか?'
    [cancelled]='キャンセルしました。'

    [playit_answer]='PLAYIT には yes または no を指定してください。'
    [public_ip_format]='{1} にはプレイヤーが接続できる IPv4 アドレスを指定してください。'
    [port_used]='別のプログラムまたは K3s が UDP ポート {1} を使用しています。そのプログラムを停止するか、{2} で別のポートを指定してください。'
    [wsl_direct]='注意。Windows のネットワークを自分で設定しない限り、ほかのコンピューターから WSL のサーバーに接続できません。Playit ならその設定は不要です。'
    [key_1_format]='1 つ目の Playit キーは 64 桁の 16 進数で入力してください。'
    [key_2_format]='2 つ目の Playit キーは 64 桁の 16 進数で入力してください。'
    [keys_equal]='2 つのエージェントのキーが同じです。'
    [node2_needs_key]='NODE2_DISTRO を使うには PLAYIT_KEY_2 が必要です。'
    [key_needs_node2]='PLAYIT_KEY_2 を使うには NODE2_DISTRO が必要です。'
    [host_format]='ホスト名が正しくありません。'
    [value_invalid]='{1} の値が正しくありません。'
    [origin_range]='{1} には 10.43.0.0/16 のアドレスを指定してください。'
    [players_range]='{1} には 1 から 8 までの値を指定してください。'
    [ascii_only]='{1} に使えるのは半角の英数字と記号だけです。'
    [ports_equal]='サーバー {1} と {2} のポート ({3}) が同じです。'
    [count_format]='SERVER_COUNT には 1 以上の整数を指定してください。'
    [count_router]='このバージョンの astro-router が扱えるゲームサーバーは {2} 台までです。{1} 台はインストールできません。'
    [id_format]='管理用 ID {1} は使えません。英小文字で始め、英小文字、数字、ハイフンで 1-15 文字にしてください。ハイフンは連続して使ったり末尾に置いたりできません。'
    [id_reserved]='管理用 ID {1} は予約されているため使えません。別の ID を入力してください。'
    [id_used]='管理用 ID {1} は別のサーバーが使っています。'
    [retired_id]='サーバー {1} は削除済みです。別の ID を選んでください。'
    [retired_port]='UDP ポート {1} は削除したサーバーで使用していました。別のトンネルを使ってください。'

    [tunnel_lookup]='Playit からトンネルを取得できませんでした。キーとインターネット接続を確認してください。'
    [tunnel_port]='トンネル {1} の Local port ({2}) を公開ポート ({3}) と同じ値に変更してください。'
    [tunnel_ip]='トンネル {1} の Local IP ({2}) を 10.43.0.0/16 の未使用のアドレスに変更してください。'
    [tunnel_host]='{1} の公開アドレスが見つかりませんでした。'
    [no_tunnel]='エージェントに UDP トンネルがありません。マニュアルの Playit トンネルの準備手順を確認してください。'
    [tunnel_count]='ゲームサーバーごとに番号の異なる UDP ポートが 1 つずつ、合計 {1} 個必要ですが、Playit には {2} 個しかありません。UDP トンネルの Port count を増やすか、UDP トンネルを追加するか、サーバーの台数 (SERVER_COUNT) を減らしてください。'

    [check]='環境の確認'
    [heat]='注意。熱による CPU の速度制限が稼働時間の 1% を超えています。冷却とファン制御を確認してください。'
    [swap]='注意。スワップを使用中です。空きメモリーを確認してください。'
    [docker]='注意。実行中の Docker コンテナは K3s とリソースを共有します。'
    [not_root]='root ではなく一般ユーザーで実行してください。'
    [moved]='フォルダーを移動しました: {1} → {2}'
    [wsl_systemd]='/etc/wsl.conf の [boot] に systemd=true を設定し、ディストリビューションを再起動してください。'
    [no_systemd]='systemd で起動した Ubuntu が必要です。'
    [cpu_unsupported]='x86_64 または Ubuntu 24.04 を直接インストールした ARM64 ノード 1 台を使用してください。ARM64 では WSL と 2 台目のノードには対応していません。'
    [node_archive]='Linux {1} 用の Node.js 24 アーカイブを 1 つに絞って検証できませんでした。'
    [ubuntu_only]='Ubuntu で実行してください。'
    [other_cluster]='{1} に別のクラスターの設定があります。ファイルを移動してから、もう一度実行してください。'
    [is_agent]='この Ubuntu は別のクラスターのノードです。ノード 1 で実行してください。'
    [packages]='必要なパッケージのインストール'
    [network_left]='削除または停止した WSL ディストリビューションの K3s ネットワークが残っています。PowerShell で wsl.exe --shutdown を実行してから、このスクリプトをもう一度実行してください。実行中の WSL ディストリビューションはすべて停止します。'
    [ports_used]='K3s が使うポートを、別のプログラムまたは WSL ディストリビューションが使用しています: {1}'
    [ufw_blocks]='ufw が Pod の通信を遮断しています。次のコマンドを実行してから、もう一度開始してください: sudo ufw allow from 10.42.0.0/16 && sudo ufw allow from 10.43.0.0/16'

    [plan]='インストールする内容'
    [plan_node]='ノード 1: {1}'
    [plan_nodes]='ノード 1: {1}、ノード 2: {2}'
    [install]='{1} のインストール'
    [k3s_version]='別のバージョンの K3s があります。{1} が必要です。'
    [k3s_config]='{1} に別の設定があります。バックアップして移動してから、もう一度実行してください。'
    [bridge]='ノード接続用ブリッジの準備'
    [k3s_restart]='K3s の再起動'
    [wait_nodes]='ノードとシステム Pod の準備を待っています。'
    [wait_timeout]='{1} の準備が時間内に完了しませんでした。'
    [node_1]='K3s ノード'
    [node_2]='ノード 2'
    [old_context]='{1} の {2} の設定が古くなっています。そのコンテキストを削除するかファイルを移動してから、もう一度実行してください。'
    [kubeconfig_kept]='以前の kubeconfig を保管しました: {1}'
    [line_missing]='{1} に書き込めません。kubectl を使うには、シェルの設定に次の行を追加してください: {2}'

    [stage]='デプロイファイルの準備'
    [stage_failed]='サイトのファイルを準備できませんでした。'
    [image_left]='置き換えられていないイメージがあります。'
    [rendered]='レンダリング完了: リソース {1} 個'
    [pki]='証明書とトークンの作成'
    [renew]='証明書の更新'
    [not_renewed]='{1} の期限は {2} です。鍵または認証局がここにないか、このインストーラーが作成したものではないため、更新しませんでした。'
    [kubeconfig_renewed]='{1} の K3s 接続用証明書を更新しました'
    [checker]='{1} のチェッカーを新しい証明書で再起動します。ゲームは動き続けます'
    [secrets]='Namespace、初期状態、Secret の登録'
    [secret_kept]='維持: {1}'

    [node2_wsl]='NODE2_DISTRO は WSL でのみ使用できます。'
    [node2_interop]='wsl.exe が見つかりません。WSL interop を有効にして、もう一度実行してください。'
    [node2_unreachable]='ディストリビューション {1} に接続できませんでした。'
    [node2_same_host]='2 つのディストリビューションのホスト名が同じです。どちらかを /etc/wsl.conf で変更してください。'
    [node2_systemd]='{1} で systemd が無効になっています。'
    [node2_server]='{1} に K3s サーバーがあります。バックアップしてから、そこで k3s-uninstall.sh を実行して削除し、wsl.exe --shutdown で WSL を再起動して、もう一度実行してください。'
    [node2_agent]='{1} の K3s エージェントがこのクラスターに属するか確認できません。元のクラスターを確認するか、ノード 2 に新しいディストリビューションを選んでください。'
    [node2_ready]='ノード 2 は既に準備ができています: {1}'
    [node2_join]='ノード 2 の参加: {1}'

    [cluster_lookup]='クラスターの状態を取得できませんでした。何もデプロイしていません。もう一度実行してください。'
    [deletion_lock]='サーバーの削除中か、削除が中断しています。インストール前に astro-router/astroctl-deletion を確認してください。'
    [world_left]='インストール済みのサーバー {1} が入力にありません。インストール済みのすべてのサーバーの台数と管理用 ID を入力してください。'
    [node2_missing]='このクラスターにはノード 2 が接続されています。NODE2_DISTRO と PLAYIT_KEY_2 を入力してください。'
    [class_missing]='K3s は動作していますが、ストレージクラス {1} がありません。何もデプロイしていません。そのストレージをインストールしてから、同じコマンドをもう一度実行してください。使用できるストレージクラス: {2}'
    [class_kept]='{1} にはまだワールドがありませんが、すでにストレージクラス {2} 用に準備されています。何もデプロイしていません。STORAGE_CLASS={2} を設定するか、次のコマンドで空のサーバーを削除してからインストーラーをもう一度実行してください: {3}'
    [node_missing]='クラスターにノード {1} がありません。何もデプロイしていません。ノードを追加してから、同じコマンドをもう一度実行してください。使用できるノード: {2}'
    [node_wsl]='WSL では {1} を使用できません。すべてのワールドは最初のディストリビューションに置かれます。設定からこの行を削除してください。'
    [new_world]='{1} のワールドは、ノード {3} でストレージクラス {2} に作成します。'
    [server_moved]='実行中の {1} サーバーのアドレスが新しいアドレス ({2}) と異なります。astroctl stop {1} --wait で停止してから、もう一度実行してください。'
    [deploy]='デプロイ'
    [old_game]='{1}: 以前のゲームイメージをそのまま使います。ワールドを残して交換するには、バックアップしてサーバーを停止してから実行してください: {2}'
    [running_kept]='実行中のゲームサーバー ({1}) はそのままにします。接続が一時的に切れることがあります。'
    [site_busy]='別のインストールかサーバー追加が進行中です。完了後にもう一度実行してください。'
    [games_changed]='確認中にゲームサーバーの状態が変わりました。もう一度実行してください。'
    [restricted_game]='外部通信を制限したゲームサーバーがあります。準備したビルドと通信制限を維持するために restricted-egress.mjs の手順を使用してください。'
    [login]='管理 API へのログイン'

    [settings]='{1} のゲーム設定'
    [settings_kept]='{1}: 既存のワールドがあるため、ゲーム設定は変更しません。'
    [settings_unfinished]='{1} の初期設定が完了していない状態でゲームが実行中です。astroctl stop {1} --wait で停止してから、もう一度実行してください。'
    [start]='ゲームサーバーの起動 (初回は数分かかります)'
    [started]='{1}: 既に実行中'
    [start_failed]='{1} を起動できませんでした。kubectl -n astro-servers logs {1}-0 -c game を確認してください。'

    [autostart]='Windows サインイン時の自動起動の登録'
    [autostart_name]='ディストリビューション名に使用できない文字があります。'
    [autostart_failed]='Windows に自動起動を登録できませんでした: {1}'
    [autostart_done]='登録: {1}'
    [no_powershell]='PowerShell が見つからないため、自動起動を登録しませんでした。'

    [finished]='完了'
    [reply]='外部からの応答 {1}/15'
    [no_reply]='外部からの応答なし。Playit のファイアウォールで、この PC のグローバル IP が許可されているか確認してください。'
    [reply_direct]='このコンピューターで確認した応答 {1}/15'
    [no_reply_direct]='このコンピューターで確認した応答なし。kubectl -n astro-router logs deploy/astro-router-relay を確認してください。'
    [api_direct]='ほかのコンピューターからサーバーを管理するには、{2} の 2 つのファイルをそのコンピューターにコピーしてログインしてください: astroctl auth login --url https://{1} --ca ingress-ca.crt --token-file operator.token'
    [not_started]='ゲームは起動していません'
    [manage]='管理: astroctl status {1} (新しいターミナルで実行)'
    [pki_note]='証明書とトークン: {1} (バックアップし、共有しないでください)'
    [pki_end]='証明書は {1} まで有効です。その {2} 日前から、インストーラーをもう一度実行すると更新されます。'
    [agents_note]='Claude Code、Codex、agy でもサーバーを管理できます。{1} で起動してください'
    [wsl_closes]='WSL のウィンドウをすべて閉じるとサーバーが停止します。自動で起動するには、もう一度実行して自動起動の質問に yes と答えてください。'
  )
}

declare -A MESSAGES
"messages_$ASTROCTL_LANG"

msg() {  # key values...
  local text=${MESSAGES[$1]} n=0 value
  shift
  for value in "$@"; do n=$((n + 1)); text=${text//"{$n}"/"$value"}; done
  printf '%s\n' "$text"
}
say() { printf '\n\033[1m==> %s\033[0m\n' "$(msg "$@")"; }
show() { printf '    %s\n' "$*"; }
note() { show "$(msg "$@")"; }
stop() { printf '\n%s: %s\n' "${MESSAGES[error]}" "$1" >&2; exit 1; }
die() { stop "$(msg "$@")"; }
k() { kubectl --context "$CTX" "$@"; }

# ---------------------------------------------------------------- settings

load_config() {
  local file=$1 line key value
  [ -f "$file" ] || die config_missing "$file"
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_.]*)[[:space:]]*=[[:space:]]*(.*)$ ]] || die config_line
    key=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
    case $key in
      playit.agent.key.1) key=PLAYIT_KEY_1 ;;
      playit.agent.key.2) key=PLAYIT_KEY_2 ;;
    esac
    if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
    [[ ! $value =~ ^\<.*\>$ ]] || die config_open "$key"
    # The installer has already chosen its language. Only sudo reads the password.
    case $key in
      SUDO_PASSWORD | ASTROCTL_LANG) continue ;;
      API_HOST) [[ -n ${value//[[:space:]]/} ]] || continue ;;
    esac
    if [[ " ${KEYS[*]} " == *" $key "* || $key =~ ^(SERVER_[1-9][0-9]*|FACTORY|SECOND)_($SERVER_KEYS)$ ]]; then
      printf -v "$key" %s "$value"
    elif [[ $key != *.* ]]; then die config_key "$key"; fi
  done < "$file"
}

# Without a terminal sudo cannot ask. A small program gives it the password, which so appears in no command and no output.
use_password() {  # file-with-SUDO_PASSWORD program-to-write
  if grep -qsE '^[[:blank:]]+SUDO_PASSWORD|^SUDO_PASSWORD([[:blank:]]|=[[:blank:]])' "$1"; then die password_form "$1"; fi
  grep -qs $'^SUDO_PASSWORD=[^\r]' "$1" || return 0
  case $(stat -Lc %a "$1") in 400 | 600) ;; *) die password_public "$1" ;; esac
  {
    printf '#!/bin/bash\ncase $(cat "/proc/$PPID/comm") in sudo | sudo-rs) ;; *) exit 1 ;; esac\n'
    printf 'sed -n "s/^SUDO_PASSWORD=//p" %q | tail -n 1 | tr -d "\\r"\n' "$1"
  } > "$2"
  chmod 700 "$2"
  export SUDO_ASKPASS=$2
  sudo() { command sudo -A "$@"; }
  # Without -k a password that sudo remembers hides a wrong one until it runs out.
  sudo -k -v || die password_wrong "$1"
}

# Link a complete private template into place without following or replacing an existing name.
create_settings() (
  local file=$HOME/.astroneer/.env staged
  if [[ -e $file || -L $file ]]; then return; fi
  staged=$(mktemp "$file.XXXXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  chmod 600 "$staged"
  printf 'SUDO_PASSWORD=\nAPI_HOST=\nASTROCTL_LANG=\n' > "$staged"
  ln -T -- "$staged" "$file" 2>/dev/null || [[ -e $file || -L $file ]]
)

read_settings() {
  if [ -z "$CONFIG" ] && [ -e "$HOME/.astroneer/.env" ]; then CONFIG=$HOME/.astroneer/.env; fi
  if [ -z "$CONFIG" ]; then return; fi
  note config_from "$CONFIG"
  load_config "$CONFIG"
  if [ "${NODE_ARCH:-}" = arm64 ] && [ -n "${NODE2_DISTRO:-}" ]; then die cpu_unsupported; fi
  use_password "$CONFIG" "$RUN/askpass"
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
  read -rp "$(msg "$1") [y/N]: " answer </dev/tty
  [[ $answer =~ ^[Yy]$ ]]
}

valid_key() { [[ $1 =~ ^[0-9a-f]{64}$ ]]; }
valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }
valid_ip() { local byte='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'; [[ $1 =~ ^($byte\.){3}$byte$ ]]; }
# Addresses inside a home, company or VPN network.
private_ip() { [[ $1 =~ ^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01])|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\. ]]; }
# Without Playit, players reach the relay at a port of this computer.
direct() { [ "${PLAYIT:-}" = no ]; }
has_direct() { direct || [ "$MIXED" = yes ]; }
connection() {
  local choice
  choice=$(setting "$1" CONNECTION)
  if [ -n "$choice" ]; then echo "$choice"
  elif direct; then echo router
  else echo playit; fi
}

# The ID becomes a port name, which has at most 15 characters.
valid_id() { [[ $1 =~ ^[a-z]([a-z0-9-]*[a-z0-9])?$ ]] && [ ${#1} -le 15 ] && [[ $1 != *--* ]]; }

# The name of a node or storage class.
valid_object() { [[ $1 =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] && [ ${#1} -le 253 ]; }

setting() { local key=SERVER_$1_$2; printf %s "${!key:-}"; }  # server-number key

number_of() {  # id
  local n
  for ((n = 1; n <= ${#SERVERS[@]}; n++)); do
    if [ "${SERVERS[n - 1]}" = "$1" ]; then echo "$n"; fi
  done
}

inherit() { [ -n "${!1:-}" ] || printf -v "$1" %s "${!2:-}"; }  # variable old-variable

# Earlier installers called the settings of the first two servers FACTORY_ and SECOND_.
use_old_names() {
  local key
  for key in ${SERVER_KEYS//|/ }; do
    inherit "SERVER_1_$key" "FACTORY_$key"
    inherit "SERVER_2_$key" "SECOND_$key"
  done
}

# Earlier installers kept these folders directly in the home folder.
move_old_folders() {
  local name old root=$HOME/.astroneer
  for name in setup pki site backup; do
    old=$HOME/astro-$name
    if [ -d "$old" ] && [ ! -e "$root/$name" ]; then
      (umask 077; mkdir -p "$root")
      mv "$old" "$root/$name"
      note moved "$old" "$root/$name"
    fi
  done
  # The profile of astroctl holds the paths of the token and the certificate.
  if [ -f "$root/auth.json" ]; then sed -i "s#\"$HOME/astro-pki/#\"$root/pki/#g" "$root/auth.json"; fi
}

# Answers of the last run. Earlier installers kept none and always used the default IDs.
# astroctl delete accepts no other lines in servers.env, so the network has its own file.
saved() { sed -n "s/^$1=//p" "$WORK/servers.env" "$WORK/network.env" 2>/dev/null || true; }

retired_port() {
  valid_port "$1" && [ -f "$WORK/servers.env" ] && grep -Eq "^RETIRED_[a-z0-9-]+=$1$" "$WORK/servers.env"
}

save_servers() {
  local n next retired id key
  next=$(mktemp "$WORK/servers.XXXXXXXX")
  {
    echo "SERVER_COUNT=$SERVER_COUNT"
    for ((n = 1; n <= SERVER_COUNT; n++)); do
      echo "SERVER_${n}_ID=${SERVERS[n - 1]}"
      echo "PORT_${SERVERS[n - 1]}=$(setting "$n" PORT)"
    done
    if [ -f "$WORK/servers.env" ]; then
      sed -n -e '/^VIEWER_ID=[a-z0-9-]*$/p' -e '/^RETIRED_[a-z0-9-]*=[0-9]*$/p' "$WORK/servers.env"
    fi
  } > "$next"
  mv "$next" "$WORK/servers.env"
  next=$(mktemp "$WORK/network.XXXXXXXX")
  {
    printf 'PLAYIT=%s\nPUBLIC_IP=%s\n' "${PLAYIT:-yes}" "${PUBLIC_IP:-}"
    # Preserve recovery evidence when another server is added after a deletion.
    while read -r retired; do
      id=${retired#RETIRED_}; id=${id%=*}
      for key in CONNECTION ADDRESS LAN FORWARD; do
        echo "${key}_$id=$(saved "${key}_$id")"
      done
    done < <(grep -E '^RETIRED_[a-z0-9-]+=[0-9]+$' "$WORK/servers.env" || true)
    for ((n = 1; n <= SERVER_COUNT; n++)); do
      echo "CONNECTION_${SERVERS[n - 1]}=$(connection "$n")"
      echo "ADDRESS_${SERVERS[n - 1]}=$(setting "$n" IP)"
      echo "LAN_${SERVERS[n - 1]}=$(setting "$n" LAN)"
      id=${SERVERS[n - 1]}
      if [ -n "${FORWARDING[$id]:-}" ]; then echo "FORWARD_$id=${FORWARDING[$id]}"; fi
    done
  } > "$next"
  mv "$next" "$WORK/network.env"
}

# Earlier installers always used Playit, and nobody should leave it by pressing Enter.
default_playit() {
  local last; last=$(saved PLAYIT)
  if [ -n "$last" ]; then echo "$last"
  elif [ "$WSL" = yes ] || [ -e "$WORK/servers.env" ] || k -n astro-router get deployment playit-agent >/dev/null 2>&1; then echo yes
  else echo no; fi
}

# The public address may change between two runs. A private one was entered on purpose, so it stays.
default_public_ip() {
  local found last; last=$(saved PUBLIC_IP)
  if ! private_ip "$last"; then
    found=$(curl -4fsS -m 10 https://api.ipify.org 2>/dev/null || true)
    if valid_ip "$found"; then last=$found; fi
  fi
  echo "$last"
}

# The address that this computer has in its own network. Nothing is sent.
host_ip() { ip -4 route get 192.0.2.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true; }

default_count() {
  local count key
  count=$(saved SERVER_COUNT)
  if [ "$count" = 0 ]; then count=1; fi
  if [ -z "$count" ]; then
    count=1
    if { command -v kubectl && k -n astro-servers get pvc saved-second-0; } >/dev/null 2>&1; then count=2; fi
  fi
  # A settings file may name more servers than the last run had.
  for key in "${!SERVER_@}"; do
    [[ $key =~ ^SERVER_([1-9][0-9]{0,4})_($SERVER_KEYS)$ ]] && [ -n "${!key}" ] || continue
    [ "${BASH_REMATCH[1]}" -le "$count" ] || count=${BASH_REMATCH[1]}
  done
  echo "$count"
}

default_id() {  # server-number
  local id
  id=$(saved "SERVER_$1_ID")
  case $1 in 1) id=${id:-factory} ;; 2) id=${id:-second} ;; esac
  if [ -z "$id" ] || [ -n "$(number_of "$id")" ]; then id=server-$1; fi
  if [ -n "$(saved "RETIRED_$id")" ]; then id=server-$1; fi
  echo "$id"
}

# Print what is wrong with an answer, or nothing.
count_problem() {
  if [[ ! $1 =~ ^[1-9][0-9]*$ ]]; then msg count_format
  elif [ ${#1} -gt 5 ] || [ "$1" -gt "$ROUTER_LIMIT" ]; then msg count_router "$1" "$ROUTER_LIMIT"; fi
}
id_problem() {
  if ! valid_id "$1"; then msg id_format "$1"
  # The API and the port of the game already use these names.
  elif [[ $1 =~ ^(servers|game)$ ]]; then msg id_reserved "$1"
  elif [ -n "$(saved "RETIRED_$1")" ]; then msg retired_id "$1"
  elif [ -n "$(number_of "$1")" ]; then msg id_used "$1"; fi
}

node2_problem() {
  if [ -z "$1" ] && k -n astro-router get deployment playit-agent-2 >/dev/null 2>&1; then msg node2_missing; fi
}
connection_problem() { [[ $1 =~ ^(playit|router|server|[123])$ ]] || msg connection_error "$2"; }
forwarding_problem() { [[ $1 =~ ^[12]$ ]] || msg forward_error; }
public_ip_problem() { valid_ip "$1" && [[ ! $1 =~ ^(0|127|22[4-9]|2[3-5][0-9])\. ]] || msg public_ip_format "$2"; }
text_problem() { [[ $1 =~ ^[\ -~]*$ ]] || msg ascii_only "$2"; }
players_problem() { [[ $1 =~ ^[1-8]$ ]] || msg players_range "$2"; }

# Ask again after a wrong answer. A wrong value from the settings stops the run.
ask_valid() {  # variable prompt default check [secret]
  local given=${!1:-} problem
  while true; do
    ask "$1" "$2" "$3" "${5:-}"
    problem=$("$4" "${!1}" "$1")
    [ -n "$problem" ] || return 0
    if [ -n "$given" ] || [ "$ASSUME_YES" = yes ]; then stop "$problem"; fi
    show "$problem"
    printf -v "$1" %s ''
  done
}

ask_servers() {
  local n
  ask_valid SERVER_COUNT "$(msg ask_count)" "$(default_count)" count_problem
  SERVERS=()
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    ask_valid "SERVER_${n}_ID" "$(msg ask_id "$n")" "$(default_id "$n")" id_problem
    SERVERS+=("$(setting "$n" ID)")
  done
}

# Reconstruct the previous assignments by ID. A stale .env cannot increase the
# count, select another mode, or assign a different port to a stopped game.
add_server() {
  local n id count problem method='' key choice port address pending=''
  count=$(saved SERVER_COUNT)
  [[ $count =~ ^(0|[1-9][0-9]{0,2})$ && $count -le $ROUTER_LIMIT ]] || die add_site "$CTX"
  if [ -f "$WORK/pending-create" ]; then
    pending=$(cat "$WORK/pending-create")
    [ "$pending" = "$ADD_SERVER" ] || die add_interrupted "$pending"
  fi
  SERVERS=()
  for ((n = 1; n <= count; n++)); do
    id=$(saved "SERVER_${n}_ID")
    problem=$(id_problem "$id")
    [ -z "$problem" ] || stop "$problem"
    [ -z "$(setting "$n" ID)" ] || [ "$(setting "$n" ID)" = "$id" ] || die add_site "$CTX"
    SERVERS+=("$id")
    port=$(saved "PORT_$id")
    valid_port "$port" || die add_site "$CTX"
    choice=$(saved "CONNECTION_$id")
    address=$(saved "ADDRESS_$id")
    if [ "$id" = "$pending" ]; then
      [[ $choice = playit || $choice = router ]] && valid_ip "$address" || die add_site "$CTX"
      if [ "$choice" = router ]; then
        [[ $(saved "FORWARD_$id") =~ ^(upnp|manual)$ ]] && valid_ip "$(saved "LAN_$id")" || die add_site "$CTX"
      fi
    fi
    if [ -z "$choice" ] && [ "$(saved PLAYIT)" != no ]; then choice=playit; fi
    [[ $choice =~ ^(playit|server|router)$ ]] || die add_site "$CTX"
    printf -v "SERVER_${n}_CONNECTION" %s "$choice"
    printf -v "SERVER_${n}_PORT" %s "$port"
    printf -v "SERVER_${n}_LAN" %s "$(saved "LAN_$id")"
    if [ "$choice" = playit ]; then
      # Rediscover its existing local destination from the agent by public endpoint.
      address=''
    elif ! valid_ip "$address"; then die add_site "$CTX"
    fi
    printf -v "SERVER_${n}_IP" %s "$address"
    unset "SERVER_${n}_ORIGIN" "SERVER_${n}_IP_ACL_PATH" "SERVER_${n}_EDGE_CIDR"
  done
  if [ -n "$pending" ] && [ "$count" -gt 0 ] && [ "${SERVERS[count-1]}" = "$pending" ]; then
    SERVER_COUNT=$count
    return
  fi
  SERVER_COUNT=$((count + 1))
  problem=$(count_problem "$SERVER_COUNT")
  [ -z "$problem" ] || stop "$problem"
  problem=$(id_problem "$ADD_SERVER")
  [ -z "$problem" ] || stop "$problem"
  n=$SERVER_COUNT
  id=$(setting "$n" ID)
  [[ -z $id || $id = "$ADD_SERVER" ]] || die add_site "$CTX"
  SERVERS+=("$ADD_SERVER")
  for key in CONNECTION PORT IP ORIGIN LAN IP_ACL_PATH EDGE_CIDR; do unset "SERVER_${n}_$key"; done
  ask method "$(msg add_connection "$ADD_SERVER")" ''
  case $method in
    1)
      printf -v "SERVER_${n}_CONNECTION" %s playit
      check_add_agents
      ask_valid TUNNEL_IP "$(msg add_tunnel_ip)" '' public_ip_problem
      ask "SERVER_${n}_PORT" "$(msg add_tunnel_port)" ''
      valid_port "$(setting "$n" PORT)" || die value_invalid "SERVER_${n}_PORT"
      ;;
    2|3)
      [[ $WSL = no && -z ${NODE2_DISTRO:-} ]] || die add_router
      printf -v "SERVER_${n}_CONNECTION" %s router
      if [ "$method" = 2 ]; then ADD_FORWARDING=upnp; else ADD_FORWARDING=manual; fi
      ;;
    *) die value_invalid "$method" ;;
  esac
}

select_forwarding() {
  local id=$1 forwarding='' previous enrolled
  previous=$(saved "FORWARD_$id")
  enrolled=$(acl_saved "FORWARD_$id")
  if [[ -n $previous && -n $enrolled && $previous != "$enrolled" ]]; then die acl_error "$id"; fi
  previous=${previous:-$enrolled}
  if [ "$id" = "$ADD_SERVER" ] && [ -n "$ADD_FORWARDING" ]; then
    [[ -z $previous || $previous = "$ADD_FORWARDING" ]] || die acl_fenced "$id"
    previous=$ADD_FORWARDING
  fi
  if [ -n "$previous" ]; then
    [[ $previous = upnp || $previous = manual ]] || die acl_error "$id"
    FORWARDING[$id]=$previous
  elif [ "$WSL" = no ] && [ "$ASSUME_YES" = no ] && [ -z "$(saved "PORT_$id")" ]; then
    ask_valid forwarding "$(msg forward_method "$id")" 1 forwarding_problem
    if [ "$forwarding" = 2 ]; then FORWARDING[$id]=manual; else FORWARDING[$id]=upnp; fi
  fi
}

# Classify each listener before looking up any external address or agent.
select_connections() {
  local n id choice previous default suggested lan='' tunnel=no router=no local_only=no target
  [[ ${PLAYIT:-yes} =~ ^(yes|no)$ ]] || die playit_answer
  default=${PLAYIT:-}
  if [ -z "$default" ] && [ -n "${PLAYIT_KEY_1:-}" ]; then default=yes; fi
  suggested=$default
  MIXED=no
  FORWARDING=()
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    id=${SERVERS[n - 1]}
    previous=$(saved "CONNECTION_$id")
    if [ -z "$previous" ] && [ -n "$(saved "PORT_$id")" ]; then
      if [ "$(saved PLAYIT)" = no ]; then previous=router; else previous=playit; fi
    fi
    choice=$(setting "$n" CONNECTION)
    if [ -z "$choice" ]; then
      if [ -n "$previous" ]; then choice=$previous
      elif [ "$ASSUME_YES" = yes ]; then
        if [ -z "$suggested" ]; then suggested=$(default_playit); fi
        if [ "$suggested" = yes ]; then choice=playit; else choice=router; fi
      fi
    fi
    printf -v "SERVER_${n}_CONNECTION" %s "$choice"
    local method=3
    if [ "$WSL" = no ] && [ "$default" != yes ]; then method=2; fi
    ask_valid "SERVER_${n}_CONNECTION" "$(msg connection "$id")" "$method" connection_problem
    case $(setting "$n" CONNECTION) in
      1|playit) choice=playit; tunnel=yes ;;
      2|router) choice=router; router=yes ;;
      3|server) choice=server; local_only=yes ;;
    esac
    printf -v "SERVER_${n}_CONNECTION" %s "$choice"
    if [ "$choice" != router ] && [[ $(saved "FORWARD_$id") = manual || $(acl_saved "FORWARD_$id") = manual ]]; then
      die acl_fenced "$id"
    fi
    if [ "$choice" != playit ]; then
      if [ -z "$lan" ]; then lan=$(host_ip); fi
      if [ "$choice" = server ] && [ -z "$(setting "$n" IP)" ]; then
        target=$(saved "ADDRESS_$id")
        if [ "$previous" != server ]; then target=; fi
        ask_valid "SERVER_${n}_IP" "$(msg local_address "$id")" "${target:-$lan}" public_ip_problem
      elif [ "$choice" = router ]; then
        target=$lan
        if [ "$WSL" = yes ]; then target=$(saved "LAN_$id"); fi
        if [ "$ASSUME_YES" = no ] || [ -n "$target" ] || [ -n "$(setting "$n" LAN)" ]; then
          ask_valid "SERVER_${n}_LAN" "$(msg lan_target "$id")" "$target" public_ip_problem
        fi
        select_forwarding "$id"
      fi
    fi
  done
  if [ "$tunnel" = yes ]; then
    PLAYIT=yes
    if [ "$router" = yes ] || [ "$local_only" = yes ]; then MIXED=yes; fi
  else PLAYIT=no; fi
  if has_direct && [ -n "${NODE2_DISTRO:-}" ]; then die mixed_nodes; fi
  if [ "$router" = yes ]; then
    if [ "$WSL" = yes ]; then note wsl_direct; fi
    if [ -z "${PUBLIC_IP:-}" ]; then
      suggested=$(default_public_ip)
      if [ -z "$suggested" ] || private_ip "$suggested"; then note nat_warning; fi
    fi
    ask_valid PUBLIC_IP "$(msg ask_public_ip)" "$suggested" public_ip_problem
    if valid_ip "$suggested" && [ "$suggested" != "$PUBLIC_IP" ]; then
      for id in "${SERVERS[@]}"; do
        [ "${FORWARDING[$id]:-}" != manual ] || die acl_fenced "$id"
      done
    fi
    if private_ip "$PUBLIC_IP"; then note nat_warning; fi
  fi
}

# Print "domain port local_ip local_port" for each UDP port. Extra ports of a range follow
# the first ports of all tunnels. The key is sent on stdin.
list_tunnels() {
  printf 'Authorization: Agent-Key %s' "$1" |
    curl -fsS -m 20 -X POST -H @- -H 'Content-Type: application/json' -d '{}' \
      https://api.playit.gg/v1/agents/rundata |
    node -e '
      let body = ""
      process.stdin.on("data", (d) => (body += d)).on("end", () => {
        const ports = []
        for (const t of JSON.parse(body).data.tunnels) {
          if (t.port_type !== "udp" || t.disabled_reason) continue
          const [host, port] = t.display_address.split(":")
          const f = Object.fromEntries(t.agent_config.fields.map((x) => [x.name, x.value]))
          for (let i = 0; i < (t.port_count || 1); i++)
            ports.push([i, host, parseInt(port) + i, f.local_ip, parseInt(f.local_port) + i])
        }
        ports.sort((a, b) => a[0] - b[0]).forEach((p) => console.log(...p.slice(1)))
      })' 2>/dev/null
}

use_tunnel() {  # PREFIX "domain port local_ip local_port" [expected-ip]
  local host port origin local_port ip
  read -r host port origin local_port <<< "$2"
  ip=$(getent ahostsv4 "$host" | awk 'NR==1{print $1}' || true)
  [[ -z ${3:-} || $ip = "$3" ]] || return 1
  [ "$port" = "$local_port" ] || die tunnel_port "$host" "$local_port" "$port"
  [[ $origin == 10.43.* ]] || die tunnel_ip "$host" "$origin"
  [ -n "$ip" ] || die tunnel_host "$host"
  printf -v "$1_IP" %s "$ip"; printf -v "$1_PORT" %s "$port"; printf -v "$1_ORIGIN" %s "$origin"
}

# Give a server the first free port, or only the wanted one. TAKEN belongs to find_tunnels.
take_port() {  # server-number wanted-port-or-empty "domain port local_ip local_port"...
  local prefix=SERVER_$1 wanted=$2 entry port expected=''
  if [ -n "$ADD_SERVER" ]; then
    expected=$(saved "ADDRESS_${SERVERS[$1-1]}")
    if [ "$1" = "$SERVER_COUNT" ] && [ -n "$TUNNEL_IP" ]; then expected=$TUNNEL_IP; fi
  fi
  shift 2
  for entry in "$@"; do
    port=${entry#* }; port=${port%% *}
    if retired_port "$port"; then continue; fi
    [ -z "${TAKEN[$port]:-}" ] && [ "$port" = "${wanted:-$port}" ] || continue
    use_tunnel "$prefix" "$entry" "$expected" || continue
    TAKEN[$port]=yes
    return 0
  done
  return 1
}

# Public port of a server in the last run, or in a cluster of an earlier installer.
last_port() {  # id
  if [ -e "$WORK/servers.env" ]; then saved "PORT_$1"
  else k -n astro-servers get service "$1-game" -o jsonpath='{.spec.ports[0].port}' 2>/dev/null || true; fi
}

# Give every server one UDP port. Known ports stay, so adding a tunnel moves no server.
find_tunnels() {
  local n port out missing=0 first=() second=()
  local -A TAKEN=() free=()
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    if [ "$(connection "$n")" != playit ]; then
      port=$(setting "$n" PORT); port=${port:-$(last_port "${SERVERS[n - 1]}")}
      if [ -n "$port" ]; then TAKEN[$port]=yes; fi
    elif [ -z "$(setting "$n" IP)" ]; then missing=$((missing + 1))
    elif [ -n "$(setting "$n" PORT)" ]; then TAKEN[$(setting "$n" PORT)]=yes; fi
  done
  [ "$missing" -gt 0 ] || return 0
  out=$(list_tunnels "$PLAYIT_KEY_1") || die tunnel_lookup
  if [ -n "$out" ]; then mapfile -t first <<< "$out"; fi
  if [ -n "${PLAYIT_KEY_2:-}" ]; then
    out=$(list_tunnels "$PLAYIT_KEY_2") || die tunnel_lookup
    if [ -n "$out" ]; then mapfile -t second <<< "$out"; fi
  fi
  if [ -z "$TUNNEL_IP" ] && ((${#first[@]} + ${#second[@]} == 0)); then die no_tunnel; fi
  for port in "${first[@]}" "${second[@]}"; do
    port=${port#* }; port=${port%% *}
    if retired_port "$port"; then continue; fi
    [ -n "${TAKEN[$port]:-}" ] || free[$port]=yes
  done
  if [ "${#free[@]}" -lt "$missing" ]; then
    if [ -n "$TUNNEL_IP" ]; then
      port=$(setting "$SERVER_COUNT" PORT)
      die add_tunnel_missing "$TUNNEL_IP" "$port"
    fi
    die tunnel_count "$missing" "${#free[@]}"
  fi
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    [ "$(connection "$n")" = playit ] && [ -z "$(setting "$n" IP)" ] || continue
    port=$(last_port "${SERVERS[n - 1]}")
    if [ -n "$port" ]; then
      take_port "$n" "$port" "${first[@]}" "${second[@]}" || die no_tunnel
    fi
  done
  # With two agents, odd servers prefer the first one and even servers the second.
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    [ "$(connection "$n")" = playit ] && [ -z "$(setting "$n" IP)" ] || continue
    port=$(setting "$n" PORT)
    if [ -z "$port" ] && [ "$ASSUME_YES" = no ] && [ -n "$(setting "$n" CONNECTION)" ]; then
      local available=() candidate
      for candidate in "${!free[@]}"; do
        if [ -z "${TAKEN[$candidate]:-}" ]; then available+=("$candidate"); fi
      done
      if [ "${#available[@]}" -gt 1 ]; then
        ask port "$(msg pick_tunnel "${SERVERS[n - 1]}" "${available[*]}")" "${available[0]}"
      fi
    fi
    if [ -n "$port" ]; then
      if ! take_port "$n" "$port" "${first[@]}" "${second[@]}"; then
        if [ -n "$TUNNEL_IP" ]; then die add_tunnel_missing "$TUNNEL_IP" "$port"; fi
        die no_tunnel
      fi
      continue
    fi
    if ((n % 2)); then take_port "$n" '' "${first[@]}" "${second[@]}"
    else take_port "$n" '' "${second[@]}" "${first[@]}"; fi
  done
}

port_used() { [ "$1" = 8472 ] || ss -lunH | awk '{print $4}' | grep -q ":$1\$"; }  # K3s connects its nodes through 8472

# Without Playit, every server gets a UDP port of this computer. Known ports stay.
find_ports() {
  local n port next=8777
  local -A taken=()
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    port=$(setting "$n" PORT)
    # A tunnel must be complete before allocating any direct ports in a mixed site.
    if [ "$(connection "$n")" = playit ]; then
      valid_ip "$(setting "$n" IP)" || die value_invalid "SERVER_${n}_IP"
      valid_port "$port" || die value_invalid "SERVER_${n}_PORT"
      valid_ip "$(setting "$n" ORIGIN)" || die value_invalid "SERVER_${n}_ORIGIN"
    else
      [ -n "$(setting "$n" IP)" ] || printf -v "SERVER_${n}_IP" %s "$PUBLIC_IP"
      [ -n "$(setting "$n" ORIGIN)" ] || printf -v "SERVER_${n}_ORIGIN" %s "$RELAY_IP"
    fi
    [ -z "$port" ] || taken[$port]=yes
  done
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    [ -z "$(setting "$n" PORT)" ] || continue
    port=$(last_port "${SERVERS[n - 1]}")
    [ -n "$port" ] || continue
    if [ -n "${taken[$port]:-}" ]; then die port_used "$port" "SERVER_${n}_PORT"; fi
    printf -v "SERVER_${n}_PORT" %s "$port"
    taken[$port]=yes
  done
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    [ -z "$(setting "$n" PORT)" ] || continue
    while [ -n "${taken[$next]:-}" ] || retired_port "$next" || port_used "$next"; do next=$((next + 1)); done
    printf -v "SERVER_${n}_PORT" %s "$next"
    taken[$next]=yes
  done
}

check_values() {
  local n p v
  local -A ports=()
  direct || valid_key "$PLAYIT_KEY_1" || die key_1_format
  [ -z "${PLAYIT_KEY_2:-}" ] || valid_key "$PLAYIT_KEY_2" || die key_2_format
  direct || [ "${PLAYIT_KEY_2:-}" != "$PLAYIT_KEY_1" ] || die keys_equal
  [ -z "${NODE2_DISTRO:-}" ] || [ -n "${PLAYIT_KEY_2:-}" ] || die node2_needs_key
  [ -z "${PLAYIT_KEY_2:-}" ] || [ -n "${NODE2_DISTRO:-}" ] || die key_needs_node2
  # An Ingress needs a name. The addresses of this computer work besides it.
  [[ $API_HOST =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] && ! valid_ip "$API_HOST" || die host_format
  STORAGE_CLASS=${STORAGE_CLASS:-local-path}
  valid_object "$STORAGE_CLASS" || die value_invalid "STORAGE_CLASS"
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    p=SERVER_$n
    v=${p}_NODE; [ -z "${!v:-}" ] || valid_object "${!v}" || die value_invalid "$v"
    # The uninstaller saves and deletes only the worlds of the first distribution.
    [ -z "${!v:-}" ] || [ "$WSL" = no ] || die node_wsl "$v"
    v=${p}_IP; valid_ip "${!v:-}" || die value_invalid "$v"
    v=${p}_PORT; valid_port "${!v:-}" || die value_invalid "$v"
    if retired_port "${!v}"; then die retired_port "${!v}"; fi
    [ -z "${ports[${!v}]:-}" ] || die ports_equal "${ports[${!v}]}" "${SERVERS[n - 1]}" "${!v}"
    ports[${!v}]=${SERVERS[n - 1]}
    if [ "$(connection "$n")" != playit ] && port_used "${!v}"; then die port_used "${!v}" "$v"; fi
    v=${p}_ORIGIN; [[ ${!v:-} == 10.43.* ]] && valid_ip "${!v}" || die origin_range "$v"
  done
}

ask_game() {  # server-number
  local p=SERVER_$1 id=${SERVERS[$1 - 1]}
  ask_valid "${p}_NAME" "$(msg ask_name "$id")" "Astroneer $id" text_problem
  ask_valid "${p}_PASSWORD" "$(msg ask_password "$id")" '' text_problem secret
  ask_valid "${p}_OWNER" "$(msg ask_owner "$id")" '' text_problem
  ask_valid "${p}_MAX_PLAYERS" "$(msg ask_players "$id")" 8 players_problem
}

# Windows reaches WSL at 127.0.0.1. The other address of WSL changes with every start.
choose_api_ips() {
  local ip
  API_IPS=(127.0.0.1)
  for ip in "$(if [ "$WSL" = no ]; then host_ip; fi)" "$(if has_direct; then echo "${PUBLIC_IP:-}"; fi)"; do
    if [ -n "$ip" ] && [[ " ${API_IPS[*]} " != *" $ip "* ]]; then API_IPS+=("$ip"); fi
  done
}

# ---------------------------------------------------------------- host

host_warnings() {
  local root=$1 file
  for file in "$root"/sys/devices/system/cpu/cpu*/thermal_throttle/package_throttle_total_time_ms; do
    if [ -r "$file" ] && awk 'NR == 1 {uptime = $1} NR == 2 {hot = uptime > 0 && $1 > uptime * 10} END {exit !hot}' "$root/proc/uptime" "$file" 2>/dev/null; then
      note heat
      break
    fi
  done
  if awk '/^SwapTotal:/ {total = $2} /^SwapFree:/ {used = total > $2} END {exit !used}' "$root/proc/meminfo" 2>/dev/null; then
    note swap
  fi
  if command -v docker >/dev/null && [ -n "$(docker --context default ps -q 2>/dev/null || true)" ]; then
    note docker
  fi
}

select_host() {
  case $(uname -m) in
    x86_64) NODE_ARCH=x64 ;;
    aarch64)
      [ "$WSL" = no ] && [ -z "${NODE2_DISTRO:-}" ] &&
        grep -qx 'ID=ubuntu' "$1" && grep -qx 'VERSION_ID="24.04"' "$1" || die cpu_unsupported
      NODE_ARCH=arm64 ;;
    *) die cpu_unsupported ;;
  esac
}

preflight() {
  local port tool missing=no
  say check
  host_warnings ''
  if [ "$(ps -p 1 -o comm=)" != systemd ]; then
    [ "$WSL" = no ] || die wsl_systemd
    die no_systemd
  fi
  grep -q 'ID=ubuntu' /etc/os-release || die ubuntu_only
  if [ -e "$HOME/.kube/config" ] && ! grep -qE "name: $CTX\$" "$HOME/.kube/config"; then
    die other_cluster "$HOME/.kube/config"
  fi
  [ ! -e /etc/systemd/system/k3s-agent.service ] || die is_agent
  # A host can allow commands without a password but require one for sudo -v.
  sudo true || return 1
  for tool in curl openssl xz ss; do command -v "$tool" >/dev/null || missing=yes; done
  if [ "$missing" = yes ]; then
    say packages
    sudo apt-get update -qq
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl openssl xz-utils iproute2 ca-certificates >/dev/null
  fi
  # WSL distributions share one network, so this also finds K3s in another distribution.
  if ! systemctl is-active --quiet k3s; then
    port=$(ss -lntH | awk '{print $4}' | grep -oE ':(80|443|6443|10250)$' | sort -u | xargs || true)
    [ -z "$port" ] || die ports_used "$port"
    # A distribution that is deleted or stopped with its K3s leaves rules that send port 443 to a Pod that is gone.
    if [ "$WSL" = yes ] && ! systemctl cat k3s >/dev/null 2>&1 && ip link show cni0 >/dev/null 2>&1; then die network_left; fi
  fi
  if command -v ufw >/dev/null && sudo ufw status | grep -q '^Status: active' &&
    ! sudo ufw status | grep -q '10\.42\.0\.0/16'; then
    die ufw_blocks
  fi
}

install_node() {
  local base file entry
  # astroctl needs Node.js 22.14 or later.
  if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 14) ? 0 : 1)' 2>/dev/null; then
    say install 'Node.js 24'
    base=https://nodejs.org/dist/latest-v24.x
    curl -fsS "$base/SHASUMS256.txt" -o "$RUN/SHASUMS256.txt" || die node_archive "$NODE_ARCH"
    entry=$(awk -v arch="$NODE_ARCH" '
      $2 ~ ("^node-v24\\.[0-9]+\\.[0-9]+-linux-" arch "\\.tar\\.xz$") {
        if (++matches > 1 || NF != 2 || length($1) != 64 || $1 !~ /^[[:xdigit:]]+$/) exit 1
        print $1 "  " $2
      }
      END { if (matches != 1) exit 1 }
    ' "$RUN/SHASUMS256.txt") || die node_archive "$NODE_ARCH"
    file=${entry##* }
    curl -fsS "$base/$file" -o "$RUN/$file" || die node_archive "$NODE_ARCH"
    (cd "$RUN" && printf '%s\n' "$entry" | sha256sum -c -) || die node_archive "$NODE_ARCH"
    sudo tar -xJf "$RUN/$file" -C /usr/local --strip-components=1 --no-same-owner
    rm "$RUN/SHASUMS256.txt" "$RUN/$file"
  fi
}

install_astroctl() {
  [ -z "$ADD_SERVER" ] || return 0
  local have; have=$(astroctl --version 2>/dev/null || true)
  # Keep a newer version that is already installed.
  if [ -n "$have" ] && dpkg --compare-versions "$have" ge "$ASTROCTL_VERSION"; then return; fi
  say install "astroctl $ASTROCTL_VERSION"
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

storage_set() { [[ $(k -n kube-system get configmap local-path-config -o jsonpath='{.data.config\.json}') == *"\"$STORAGE\""* ]]; }

install_k3s() {
  local restart=no config=/etc/rancher/k3s/config.yaml
  local wanted=$'node-ip: 10.77.0.1\nflannel-iface: astro-br0\ntls-san: [10.77.0.1]'
  if command -v k3s >/dev/null && [[ $(k3s --version) != *"$K3S_VERSION"* ]]; then
    die k3s_version "$K3S_VERSION"
  fi
  if [ -n "${NODE2_DISTRO:-}" ]; then
    if sudo test -e "$config" && [ "$(sudo cat "$config")" != "$wanted" ]; then
      die k3s_config "$config"
    fi
    say bridge
    bridge_script | put /usr/local/sbin/astro-bridge 755 || true
    if bridge_unit | put /etc/systemd/system/astro-bridge.service 644; then sudo systemctl daemon-reload; fi
    sudo systemctl enable --now astro-bridge.service 2>/dev/null
    if printf '%s\n' "$wanted" | put "$config" 600; then restart=yes; fi
  fi
  # kubectl of K3s warns on every use when it cannot read a file in this folder.
  (umask 077; mkdir -p "$STORAGE")
  echo "default-local-storage-path: $STORAGE" | put /etc/rancher/k3s/config.yaml.d/astro-storage.yaml 644 || true
  # Every game server is a Pod on this node, and K3s allows 110 Pods by default.
  if [ "$SERVER_COUNT" -gt 80 ] && echo 'kubelet-arg+: [max-pods=250]' | put /etc/rancher/k3s/config.yaml.d/astro-max-pods.yaml 644; then
    restart=yes
  fi
  if ! command -v k3s >/dev/null; then
    say install "K3s $K3S_VERSION"
    curl -fsSL https://get.k3s.io -o "$RUN/k3s-install.sh"
    sudo env INSTALL_K3S_VERSION="$K3S_VERSION" sh "$RUN/k3s-install.sh" server
    restart=no
  # Ask K3s itself, because an earlier run may have stopped before the restart. K3s renews its certificates when it starts.
  elif [ "$restart" = yes ] || k3s_ends || ! storage_set 2>/dev/null; then
    say k3s_restart
    sudo systemctl restart k3s
    restart=yes
  else
    sudo systemctl start k3s
  fi
  sync_kubeconfig
  set_kubeconfig
  note wait_nodes
  wait_for 180 "$(msg node_1)" node_ready "$NODE1_NAME"
  wait_for 300 'Traefik' k -n kube-system rollout status deploy/traefik --timeout=5s
  wait_for 120 'local-path' storage_set
  # A running provisioner notices a new folder late and would create the next world in the old one.
  if [ "$restart" = yes ]; then
    k -n kube-system rollout restart deploy/local-path-provisioner >/dev/null
    k -n kube-system rollout status deploy/local-path-provisioner --timeout=120s
  fi
  if [ -n "${NODE2_DISTRO:-}" ]; then sudo /usr/local/sbin/astro-bridge; fi
}

# Without this variable the kubectl of K3s reads only the file of root. A setting of the user stays.
set_kubeconfig() {
  local line='export KUBECONFIG=~/.kube/config' fish=${XDG_CONFIG_HOME:-$HOME/.config}/fish
  if ! grep -qs 'KUBECONFIG=' "$HOME"/.{bashrc,bash_aliases,bash_profile,bash_login,profile}; then add_line "$HOME/.bashrc" "$line"; fi
  if [ -e "$HOME/.zshrc" ] && ! grep -qs 'KUBECONFIG=' "$HOME/.zshenv" "$HOME/.zprofile" "$HOME/.zshrc"; then
    add_line "$HOME/.zshrc" "$line"
  fi
  if [ -d "$fish" ] && ! grep -Rqs KUBECONFIG "$fish"; then
    add_line "$fish/conf.d/astroctl.fish" 'set -q KUBECONFIG; or set -gx KUBECONFIG ~/.kube/config'
  fi
}
# Other programs may manage the settings of a shell. That is no reason to stop, because astroctl works without them.
add_line() {  # file line
  if ! {
    mkdir -p "${1%/*}" &&
      # The last line of the file may have no end.
      { [ ! -s "$1" ] || [ -z "$(tail -c 1 "$1")" ] || echo >> "$1"; } &&
      echo "$2" >> "$1"
  } 2>/dev/null; then note line_missing "$1" "$2"; fi
}

k3s_value() { sudo sed -n "s/^ *$1: //p" "$K3S_KUBECONFIG"; }  # name
k3s_ends() { sudo test -s "$K3S_KUBECONFIG" && ! k3s_value client-certificate-data | base64 -d | lasts "$RENEW_DAYS" /dev/stdin; }
has_context() { grep -qF "$(k3s_value certificate-authority-data)" "$KUBECONFIG" && kubectl config get-contexts "$CTX" >/dev/null 2>&1; }

context_user() { kubectl config view -o jsonpath="{.contexts[?(@.name==\"$CTX\")].context.user}"; }
user_certificate() { kubectl config view --raw -o jsonpath="{.users[?(@.name==\"$1\")].user.client-certificate-data}"; }  # user

# K3s renews its certificates when it starts. The copy for the user does not follow, and its access would end after a year.
renew_kubeconfig() {
  local user old new
  user=$(context_user)
  old=$(user_certificate "$user")
  new=$(k3s_value client-certificate-data)
  if [ "$old" = "$new" ] || base64 -d <<< "$old" | lasts "$RENEW_DAYS" /dev/stdin; then return; fi
  # The user may have chosen another account.
  [ "$(base64 -d <<< "$old" | subject)" = "$(base64 -d <<< "$new" | subject)" ] || return 0
  kubectl config set-credentials "$user" --embed-certs=true --client-certificate=<(base64 -d <<< "$new") \
    --client-key=<(k3s_value client-key-data | base64 -d) >/dev/null
  note kubeconfig_renewed "$KUBECONFIG"
}

# A reinstalled K3s has a new CA, so an older copy of the kubeconfig stops working.
sync_kubeconfig() {
  local backup
  mkdir -p "$HOME/.kube"
  wait_for 60 'K3s kubeconfig' sudo test -s "$K3S_KUBECONFIG"
  if [ -e "$KUBECONFIG" ]; then
    if has_context; then renew_kubeconfig; return; fi
    [ "$(kubectl config get-contexts -o name | wc -l)" -le 1 ] || die old_context "$KUBECONFIG" "$CTX"
    backup=$KUBECONFIG.$(date +%Y%m%d-%H%M%S).bak
    mv "$KUBECONFIG" "$backup"; note kubeconfig_kept "$backup"
  fi
  sudo cat "$K3S_KUBECONFIG" | (umask 077; cat > "$KUBECONFIG")
  kubectl config rename-context default "$CTX" >/dev/null
}

node_ready() { [ "$(k get node "$1" -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" = True ]; }

wait_for() {  # seconds label command...
  local end=$((SECONDS + $1)) label=$2; shift 2
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -lt $end ] || die wait_timeout "$label"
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

# The confirmed bindings survive interruptions separately from servers.env and the live policy.
acl_enabled() { [ "${STATIC_IP_ACL:-no}" = yes ]; }
check_acl_cli() { astroctl capabilities 2>/dev/null | grep -x 'static-ip-acl/v1' >/dev/null || die acl_cli; }
declare -A ACL_PATH=() ACL_BINDING=() ACL_EDGE=() ACL_NEW=() ACL_SOURCES=() ACL_INITIAL=()
acl_saved() { sed -n "s/^$1=//p" "$WORK/acl.env" 2>/dev/null || true; }

acl_sources() {
  local id=${SERVERS[$1-1]:-}
  # Older versions recognize the command but cannot parse all supported gateways.
  install_astroctl >&2 || return 1
  local options=()
  if [ -n "$id" ] && [ "${FORWARDING[$id]:-}" = manual ]; then
    options+=(--manual)
  elif ! command -v upnpc >/dev/null; then
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends miniupnpc >&2 || return 1
  fi
  astroctl gateway-sources "$(setting "$1" LAN)" "$(setting "$1" IP)" "$(setting "$1" PORT)" "${options[@]}"
}

confirm_manual_wan() {
  note manual_wan "$1" "$2" "$3"
  confirm manual_confirm || die acl_fenced "$1"
}

approve_sources() {
  local n=$1 id=$2 facts lan wan prefix dev via
  [ "$WSL" = no ] && [ "$ASSUME_YES" = no ] || die acl_fenced "$id"
  facts=$(acl_sources "$n") || die acl_fenced "$id"
  # A retry can find a pending enrollment before the inventory was saved.
  [[ -z ${ACL_SOURCES[$id]:-} || ${ACL_SOURCES[$id]} = "$facts" ]] || die acl_fenced "$id"
  read -r lan wan prefix dev via <<< "$facts"
  [[ $lan = "$(setting "$n" LAN)" && $wan = "$(setting "$n" IP)" && -n $prefix && -n $via ]] || die acl_fenced "$id"
  if [ "${FORWARDING[$id]:-}" = manual ]; then
    confirm_manual_wan "$id" "$via" "$wan"
    note manual_sources "$id" "$via" "$wan" "$dev" "$lan" "$prefix"
  else
    note acl_sources "$id" "$via" "$wan" "$dev" "$lan" "$prefix"
  fi
  confirm acl_confirm || die acl_fenced "$id"
  ACL_SOURCES[$id]=$facts
}

check_sources() {
  local id=$1 facts
  if [ "${FORWARDING[$id]:-}" = manual ]; then
    [[ -n ${ACL_SOURCES[$id]:-} && $(saved "FORWARD_$id") = manual && $(acl_saved "FORWARD_$id") = manual ]] || die acl_fenced "$id"
  fi
  [ -n "${ACL_SOURCES[$id]:-}" ] || return 0
  [ "$WSL" = no ] && facts=$(acl_sources "$(number_of "$id")") &&
    [ "$facts" = "${ACL_SOURCES[$id]}" ] || die acl_fenced "$id"
}

acl_plan() {
  local id n choice old edge stored binding
  if [ -f "$WORK/acl.env" ]; then STATIC_IP_ACL=${STATIC_IP_ACL:-yes}; fi
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]}
    if [ "$(connection "$n")" = router ] && [[ -z $(saved "PORT_$id") || ${FORWARDING[$id]:-} = manual ]]; then
      STATIC_IP_ACL=${STATIC_IP_ACL:-yes}
      choice=$(setting "$n" IP_ACL_PATH)
      acl_enabled && [ "${choice:-managed}" = managed ] || die acl_fenced "$id"
    fi
  done
  if ! acl_enabled; then
    [ "${STATIC_IP_ACL:-no}" = no ] && [ ! -e "$WORK/acl.env" ] && [ -z "${ACL_ROUTER_DIGEST:-}${ACL_API_DIGEST:-}" ] || die acl_error "STATIC_IP_ACL"
    for ((n=1; n<=SERVER_COUNT; n++)); do
      [ -z "$(setting "$n" IP_ACL_PATH)$(setting "$n" EDGE_CIDR)" ] || die acl_error "${SERVERS[n-1]}"
    done
    return 0
  fi
  # Use one reviewed pair. Never mix an override with a bundled image.
  if [[ ! -v ACL_API_DIGEST && ! -v ACL_ROUTER_DIGEST ]]; then
    ACL_API_DIGEST=${API_DIGEST:-} ACL_ROUTER_DIGEST=${ROUTER_DIGEST:-}
  fi
  [[ -z ${NODE2_NAME:-} && ${ACL_ROUTER_DIGEST:-} =~ ^sha256:[0-9a-f]{64}$ && ${ACL_API_DIGEST:-} =~ ^sha256:[0-9a-f]{64}$ ]] ||
    die acl_error "STATIC_IP_ACL / ACL_API_DIGEST / ACL_ROUTER_DIGEST"
  API_DIGEST=$ACL_API_DIGEST ROUTER_DIGEST=$ACL_ROUTER_DIGEST
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]}
    choice=$(setting "$n" IP_ACL_PATH) edge=$(setting "$n" EDGE_CIDR)
    old=$(acl_saved "PATH_$id") binding=$(acl_saved "BINDING_$id") stored=$(acl_saved "EDGE_$id")
    ACL_SOURCES[$id]=$(acl_saved "SOURCES_$id")
    if [ -n "$old" ]; then
      choice=${choice:-$old}
      [[ $old = "$choice" || $old = legacy && $choice = managed ]] || die acl_error "$id"
    fi
    if [ "$(connection "$n")" = playit ]; then
      choice=${choice:-upstream}
      [ "$choice" = upstream ] && [ -z "$edge$stored" ] || die acl_error "$id"
    elif [ -z "$choice" ] && [ -n "$(saved "PORT_$id")" ]; then choice=legacy
    elif [ -z "$choice" ] && [ "$(connection "$n")" = router ]; then choice=managed
    elif [ -z "$choice" ] && [ "$(connection "$n")" = server ]; then choice=legacy; fi
    [[ $choice =~ ^(managed|upstream|legacy)$ ]] || die acl_error "$id"
    if [ "${FORWARDING[$id]:-}" = manual ]; then
      [[ $choice = managed && $WSL = no && $ASSUME_YES = no && ${PUBLIC_IP:-} = "$(setting "$n" IP)" ]] || die acl_fenced "$id"
      if [ -n "$old" ]; then
        [[ $old = managed && -n ${ACL_SOURCES[$id]} ]] || die acl_fenced "$id"
        if [ -n "$(saved "PORT_$id")" ]; then check_sources "$id"; fi
      fi
    fi
    edge=${edge:-$stored}
    if [ -n "$edge" ]; then
      [[ -z $stored || $stored = "$edge" ]] && valid_ip "${edge%/*}" && [[ $edge =~ /(3[0-2]|[12][0-9]|[1-9])$ ]] || die acl_error "$id"
      node -e 'const [ip,n]=process.argv[1].split("/"); if (ip.split(".").reduce((x,b)=>x*256+Number(b),0)%2**(32-n)) process.exit(1)' "$edge" || die acl_error "$id"
      note acl_edge "$id" "$edge"
    fi
    if [ "$choice" = managed ]; then
      if [ "$old" = managed ]; then
        [[ $binding =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] &&
          [ "$(acl_saved "PORT_$id")" = "$(setting "$n" PORT)" ] || die acl_error "$id"
        ACL_NEW[$id]=$(acl_saved "NEW_$id")
      else
        binding=$(node -p "require('crypto').randomUUID()")
        ACL_NEW[$id]=yes
      fi
      if [ "${ACL_NEW[$id]:-}" = yes ]; then
        if [ "$(connection "$n")" = router ] && { [ -z "$(saved "PORT_$id")" ] || [ -n "${ACL_SOURCES[$id]}" ]; }; then
          approve_sources "$n" "$id"
        else note acl_new "$id"; fi
      elif [ "${FORWARDING[$id]:-}" = manual ]; then
        confirm_manual_wan "$id" "${ACL_SOURCES[$id]##* }" "$PUBLIC_IP"
      fi
    else
      [ -z "$binding" ] || die acl_error "$id"
      note acl_skip "$id"
    fi
    ACL_PATH[$id]=$choice ACL_BINDING[$id]=$binding ACL_EDGE[$id]=$edge
    show "$id · IP ACL $choice · UDP $(setting "$n" PORT)"
  done
}

save_acl() {
  local id n next
  next=$(mktemp "$WORK/acl.XXXXXXXX")
  {
    for ((n=1; n<=SERVER_COUNT; n++)); do
      id=${SERVERS[n-1]}
      echo "PATH_$id=${ACL_PATH[$id]}"
      echo "PORT_$id=$(setting "$n" PORT)"
      echo "BINDING_$id=${ACL_BINDING[$id]}"
      echo "NEW_$id=${ACL_NEW[$id]:-no}"
      echo "EDGE_$id=${ACL_EDGE[$id]}"
      if [ -n "${FORWARDING[$id]:-}" ]; then echo "FORWARD_$id=${FORWARDING[$id]}"; fi
      if [ -n "${ACL_SOURCES[$id]:-}" ]; then echo "SOURCES_$id=${ACL_SOURCES[$id]}"; fi
    done
  } > "$next"
  mv "$next" "$WORK/acl.env"
}

acl_applied() { # id port binding
  curl --silent --fail --max-time 8 --cacert "$PKI/ingress-ca.crt" \
    -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$PKI/operator.token")") \
    "https://$API_HOST/api/$1/ip-acl" | node -e '
      const [id, port, binding, initial, sources] = process.argv.slice(1)
      const p = JSON.parse(require("fs").readFileSync(0,"utf8"))
      if (p.status !== "applied" || p.binding_id !== binding || p.server_id !== id ||
          p.listener_port !== Number(port) || !Number.isSafeInteger(p.desired_revision) ||
          p.desired_revision < 1 || p.desired_revision !== p.applied_revision) process.exit(1)
      if (initial && (p.mode !== "allowlist" || p.desired_revision !== 1 ||
          !require("util").isDeepStrictEqual(p.entries,JSON.parse(initial)))) process.exit(1)
      if (!initial && sources && p.desired_revision === 1) {
        const [,wan,prefix] = sources.split(" ")
        if (p.mode !== "allowlist" || p.entries.length !== 2 ||
            ![wan+"/32", prefix].every(cidr => p.entries.some(e => e.cidr === cidr && e.expires_at === null))) process.exit(1)
      }
    ' "$@" "${ACL_INITIAL[$1]:-}" "${ACL_SOURCES[$1]:-}"
}

verify_acl() {
  local id n
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]}
    [ "${ACL_PATH[$id]}" = managed ] || continue
    check_sources "$id"
    wait_for 90 "IP ACL $id (astroctl acl list $id)" acl_applied "$id" "$(setting "$n" PORT)" "${ACL_BINDING[$id]}"
    if [ -n "${ACL_SOURCES[$id]:-}" ] && [ -z "${ACL_INITIAL[$id]:-}" ]; then
      astroctl acl list "$id" || die acl_fenced "$id"
    fi
    note acl_ready "$id"
  done
}

# A create may extend only the installed static routes. Include stopped servers
# and shared relay Services. A retry may find part of the new deployment.
check_add_inventory() {
  local n id pending='' endpoints=()
  if [ -f "$WORK/pending-create" ]; then pending=$(cat "$WORK/pending-create"); fi
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]}
    endpoints+=("$id $(setting "$n" IP) $(setting "$n" PORT) $(setting "$n" ORIGIN)")
  done
  k -n astro-servers get statefulsets -o json | node -e '
    const fs = require("fs")
    const [registry, services, add, pending, ...args] = process.argv.slice(1)
    const expected = new Map(args.map(s => {
      const [id, ip, port, origin] = s.split(" ")
      return [id, {endpoint: ip + ":" + port, port: Number(port), origin}]
    }))
    const read = path => JSON.parse(fs.readFileSync(path, "utf8"))
    const known = id => expected.has(id) && (id !== add || add === pending)
    const sets = new Set()
    for (const {metadata, spec} of read(0).items) {
      const id = metadata.name
      if (!known(id) || metadata.deletionTimestamp || metadata.ownerReferences?.length ||
          metadata.labels?.["app.kubernetes.io/name"] !== "astroneer-game" ||
          Object.keys(metadata.labels).some(k => k.includes("registration")) ||
          spec.template.spec.volumes?.some(v => v.name === "build-cache")) process.exit(1)
      sets.add(id)
    }
    const routes = new Set()
    for (const {server_id: id, endpoint, listener_port} of read(registry).servers) {
      if (!known(id) || routes.has(id) || expected.get(id).endpoint !== endpoint ||
          expected.get(id).port !== listener_port) process.exit(1)
      routes.add(id)
    }
    const relays = read(services).items.filter(s =>
      s.spec.selector?.["app.kubernetes.io/name"] === "astro-router-relay")
    for (const [id, {port, origin}] of expected) {
      if (id === add) continue
      if (!sets.has(id) || !routes.has(id) || !relays.some(({spec}) =>
          spec.clusterIP === origin && spec.ports.some(p => p.protocol === "UDP" && p.port === port)))
        process.exit(1)
    }
  ' "$RUN/acl-live.json" <(k -n astro-router get services -o json) "$ADD_SERVER" "$pending" "${endpoints[@]}" ||
    die add_site "$CTX"
}

# Refuse to replace a managed registry, even after loss of the local configuration.
check_acl_site() {
  local name id n path ns
  name=$(k -n astro-router get deployment astro-router-relay --ignore-not-found \
    -o jsonpath='{.spec.template.spec.volumes[?(@.name=="registry")].configMap.name}') || die cluster_lookup
  if [ -n "$ADD_SERVER" ] && [ -z "$name" ]; then die add_site "$CTX"; fi
  if [ -n "$name" ]; then
    [[ $name =~ ^astro-router-registry(-[a-z0-9]+)?$ ]] || die acl_error "$name"
    k -n astro-router get configmap "$name" -o jsonpath='{.data.registry\.json}' > "$RUN/acl-live.json" || die cluster_lookup
    if [ -n "$ADD_SERVER" ]; then check_add_inventory; fi
    if grep -q '"ip_acl_path"' "$RUN/acl-live.json"; then
      acl_enabled && [ -f "$WORK/acl.env" ] || die acl_error "$name"
      node - "$RUN/acl-live.json" "$WORK/acl.env" <<'EOF' || die acl_error "$name"
const fs = require('fs')
const [registry, saved] = process.argv.slice(2).map(file => fs.readFileSync(file,'utf8'))
const old = new Map(saved.trim().split('\n').map(row => row.split('=')))
for (const route of JSON.parse(registry).servers) {
  const key = route.server_id
  if (route.ip_acl_path === 'legacy' && old.get('PATH_'+key) === 'managed' && !route.ip_acl_binding_id) continue
  if (old.get('PATH_'+key) !== route.ip_acl_path ||
      old.get('BINDING_'+key) !== (route.ip_acl_binding_id || '') ||
      Number(old.get('PORT_'+key)) !== route.listener_port) process.exit(1)
}
EOF
    fi
  fi
  acl_enabled || return 0
  # A broader matching grant in either namespace defeats a narrower edge rule.
  for ns in astro-router astro-servers; do
    k -n "$ns" get networkpolicies -o json | node -e '
      const router = process.argv[1] === "astro-router"
      const owned = router ? ["relay-from-game-ingress","relay-from-outside","relay-from-playit","control-from-relay",
        "api-from-traefik","control-from-api"] : ["game-ingress","checker-management-from-api"]
      for (const p of JSON.parse(require("fs").readFileSync(0,"utf8")).items) {
        if (p.spec.ingress?.length && !owned.includes(p.metadata.name)) process.exit(1)
      }
    ' "$ns" || die acl_error "$ns"
  done
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]} path=${ACL_PATH[$id]}
    [ -z "$(k -n astro-router get configmap "astroctl-retired-$id" --ignore-not-found -o name || echo failed)" ] || die acl_error "$id"
    k -n astro-router get configmap "astro-router-acl-$id" --ignore-not-found -o json > "$RUN/acl-$id.json" || die cluster_lookup
    if [ -s "$RUN/acl-$id.json" ]; then
      [ "$path" = managed ] || die acl_error "$id"
      node - "$RUN/acl-$id.json" "$id" "$(setting "$n" PORT)" "${ACL_BINDING[$id]}" <<'EOF' || die acl_error "$id"
const [file, id, port, binding] = process.argv.slice(2)
const cm = JSON.parse(require('fs').readFileSync(file,'utf8'))
const p = JSON.parse(cm.data['acl.json'])
if (cm.immutable || cm.metadata.deletionTimestamp || cm.metadata.ownerReferences?.length ||
    p.server_id !== id || p.listener_port !== Number(port) || p.binding_id !== binding ||
    !Number.isSafeInteger(p.desired_revision) || p.desired_revision < 1 ||
    !['open','allowlist'].includes(p.mode) || !Array.isArray(p.entries) || !Array.isArray(p.replays)) process.exit(1)
EOF
      ACL_NEW[$id]=no
    elif [ "$path" = managed ]; then
      [ "${ACL_NEW[$id]}" = yes ] || die acl_error "$id"
    fi
  done
}

# Compare the effective ingress after apply and pruning, before restoring the first replica.
audit_acl_ingress() {
  local ns
  for ns in astro-router astro-servers; do
    k -n "$ns" get networkpolicies -o json | node -e '
      const fs = require("fs"), equal = require("util").isDeepStrictEqual
      const [file, ns] = process.argv.slice(1)
      const policies = items => items.filter(p => p.kind === "NetworkPolicy" && p.metadata.namespace === ns)
      const desired = policies(JSON.parse(fs.readFileSync(file,"utf8")).items)
      const live = policies(JSON.parse(fs.readFileSync(0,"utf8")).items)
      for (const p of desired) {
        const spec = live.find(o => o.metadata.name === p.metadata.name)?.spec
        if (!spec || !equal(spec.podSelector, p.spec.podSelector) ||
            !equal(spec.ingress || [], p.spec.ingress || []) ||
            !equal(spec.policyTypes, p.spec.policyTypes)) process.exit(1)
      }
      if (live.some(o => o.spec.ingress?.length && !desired.some(p => p.metadata.name === o.metadata.name))) process.exit(1)
    ' "$RUN/site.json" "$ns" || die acl_error "$ns"
  done
}

# New state is create-only. Never include the mutable ConfigMaps in apply or pruning.
seed_acl() {
  local id n entries wan prefix
  for ((n=1; n<=SERVER_COUNT; n++)); do
    id=${SERVERS[n-1]}
    [ "${ACL_NEW[$id]:-}" = yes ] || continue
    entries='[]'
    if [ -n "${ACL_SOURCES[$id]:-}" ]; then
      check_sources "$id"
      read -r _ wan prefix _ <<< "${ACL_SOURCES[$id]}"
      entries=$(node -e '
        const {randomUUID}=require("node:crypto")
        console.log(JSON.stringify(process.argv.slice(1).map(cidr => ({entry_id: randomUUID(),cidr,expires_at:null}))))
      ' "$wan/32" "$prefix") || die acl_fenced "$id"
      ACL_INITIAL[$id]=$entries
    fi
    k -n astro-router create configmap "astro-router-acl-$id" \
      --from-literal=acl.json="{\"server_id\":\"$id\",\"binding_id\":\"${ACL_BINDING[$id]}\",\"listener_port\":$(setting "$n" PORT),\"mode\":\"allowlist\",\"entries\":$entries,\"desired_revision\":1,\"replays\":[]}" || die acl_error "$id"
    ACL_NEW[$id]=no
  done
  save_acl
}

# Run the approved digest without credentials. A legacy capability report is insufficient.
check_acl_image() {
  local name="acl-check-$RANDOM-$RANDOM" result=
  k -n astro-router run "$name" --restart=Never \
    --image="$ROUTER_IMAGE@$ROUTER_DIGEST" --image-pull-policy=IfNotPresent \
    --overrides='{"spec":{"automountServiceAccountToken":false,"activeDeadlineSeconds":60,"securityContext":{"runAsNonRoot":true,"runAsUser":1000,"seccompProfile":{"type":"RuntimeDefault"}}}}' \
    -- capabilities >/dev/null || die acl_error "$ROUTER_IMAGE"
  # The process can finish before kubectl attaches. Read its retained logs after completion.
  if k -n astro-router wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$name" --timeout=75s >/dev/null; then
    result=$(k -n astro-router logs "$name") || result=
  fi
  k -n astro-router delete --ignore-not-found "pod/$name" >/dev/null
  grep -qx 'static-ip-acl/v1' <<< "$result" || die acl_error "$ROUTER_IMAGE"
}

# Remove the old host ports before the controller, registry or edge policies can change.
drain_acl_relay() {
  local current
  current=$(k -n astro-router get deployment astro-router-relay --ignore-not-found -o name) || die cluster_lookup
  [ -n "$current" ] || return 0
  k -n astro-router scale deployment/astro-router-relay --replicas=0
  wait_for 120 astro-router-relay acl_relay_gone
  sleep 15
}
acl_relay_gone() {
  local pods
  pods=$(k -n astro-router get pods -l app.kubernetes.io/name=astro-router-relay -o name) && [ -z "$pods" ]
}

# List the chosen servers in the registry and the API. kustomize names both ConfigMaps after their content.
server_lists() {  # overlays-dir "id ip port origin"...
  ASTRO_VIEWER_ID=$(saved VIEWER_ID) node - "$@" <<'EOF'
const fs = require('fs')
const [base, ...args] = process.argv.slice(2)
const servers = args.map((s) => s.split(' ')).map(([id, ip, port, , , path, binding]) =>
  ({ id, ip, port: Number(port), path, binding }))
const read = (file) => JSON.parse(fs.readFileSync(base + file, 'utf8'))
const write = (file, data) => fs.writeFileSync(base + '/site-setup/' + file, JSON.stringify(data, null, 2) + '\n')
const registry = read('/site/registry.json'), config = read('/single-node-lifecycle/config.json')
const route = registry.servers.find((s) => s.server_id === 'factory')
registry.servers = servers.map(({ id, ip, port, path, binding }) =>
  ({ ...route, server_id: id, endpoint: ip + ':' + port, listener_port: port, game_service_port: port,
    ...(path && { ip_acl_path: path }), ...(binding && { ip_acl_binding_id: binding }) }))
config.servers = servers.map(({ id }) => ({ id, checker_url: `https://${id}-checker.astro-servers.svc:8444` }))
// The template grants a caller either both servers or only the first one.
for (const caller of config.callers) {
  const { factory, second } = caller.permissions
  const first = process.env.ASTRO_VIEWER_ID || servers[0]?.id
  caller.permissions = Object.fromEntries((second ? servers : servers.filter(s => s.id === first)).map(({ id }) => [id, factory]))
}
write('registry.json', registry)
write('config.json', config)
EOF
}

# The templates describe the servers factory and second. Copy the first for every chosen server,
# drop the second and put all servers where the shared objects list these two.
place_servers() {  # rendered-yaml output-json "id ip port origin"...
  local yaml=$1; shift
  kubectl patch --local --type=merge -p '{}' -f "$yaml" -o json > "$1.tmp" || return 1
  ACL_NODE=${NODE1_NAME:-} node - "$@" <<'EOF'
const fs = require('fs')
const [output, ...args] = process.argv.slice(2)
const servers = args.map((s) => s.split(' ')).map(([id, ip, port, origin, mode, path, , edge]) =>
  ({ id, ip, port: Number(port), origin, direct: mode !== 'playit', path, edge }))
// kubectl prints the objects one after another. Only their last line is a brace without indentation.
const objects = fs.readFileSync(output + '.tmp', 'utf8').split(/(?<=^\})\n/m).filter((text) => text.trim())
  .map((text) => JSON.parse(text)).flatMap((o) => (o.kind === 'List' ? o.items : [o]))
fs.unlinkSync(output + '.tmp')

const isServer = (o) => ['StatefulSet', 'Service'].includes(o.kind) && /^(factory|second)(-|$)/.test(o.metadata.name)
const template = objects.filter((o) => isServer(o) && o.metadata.name.startsWith('factory'))
const found = template.map((o) => o.kind + ' ' + o.metadata.name).sort().join()
if (found !== 'Service factory-checker,Service factory-game,Service factory-pods,Service factory-relay,StatefulSet factory')
  throw Error('Unexpected server template: ' + found)
const named = (list, name) => list.find((item) => item.name === name)
const relays = new Map()
const copies = servers.flatMap(({ id, ip, port, origin }) => template.map((o) =>
  JSON.parse(JSON.stringify(o), (key, value) => (typeof value === 'string' ? value.replace(/^factory(?=-|$)/, id) : value))
).filter((o) => {
  if (o.kind === 'StatefulSet') {
    const { containers, initContainers } = o.spec.template.spec
    const { env } = named(initContainers, 'configure-game')
    named(env, 'PUBLIC_IP').value = ip
    named(env, 'SERVER_PORT').value = String(port)
    named(named(containers, 'game').ports, 'game').containerPort = port
  } else if (o.metadata.name === id + '-game') o.spec.ports[0].port = port
  else if (o.metadata.name === id + '-relay') {
    o.spec.ports[0].port = port
    // Tunnels may share a Local IP, so one Service has to serve all ports of an address.
    if (relays.has(origin)) {
      relays.get(origin).spec.ports.push({ ...o.spec.ports[0], name: id })
      return false
    }
    o.spec.clusterIP = origin
    relays.set(origin, o)
  }
  return true
}))

const each = (list, name, copy, targets = servers) => list.filter((item) => !/\bsecond\b/.test(name(item)))
  .flatMap((item) => (/\bfactory\b/.test(name(item)) ? targets.map(({ id }) => copy(item, id)) : [item]))
const shared = objects.filter((o) => !isServer(o))
for (const o of shared) {
  if (o.kind === 'Role') {
    for (const rule of o.rules)
      if (rule.resourceNames) rule.resourceNames = each(rule.resourceNames, (name) => name, (name, id) => name.replace('factory', id))
  } else if (o.kind === 'NetworkPolicy') {
    const policy = o.metadata.name
    const targets = policy === 'relay-from-outside' ? servers.filter(s => s.direct)
      : /^(relay-from-playit|playit-egress|playit-2-egress)/.test(policy) ? servers.filter(s => !s.direct) : servers
    for (const rule of [...(o.spec.ingress ?? []), ...(o.spec.egress ?? [])])
      if (rule.ports) rule.ports = each(rule.ports, (p) => String(p.port), (p, id) => ({ ...p, port: id }), targets)
  } else if (o.kind === 'Deployment' && o.metadata.name === 'astro-router-relay') {
    const relay = named(o.spec.template.spec.containers, 'relay')
    const { hostPort } = named(relay.ports, 'factory')
    relay.ports = servers.map(({ id, port, direct }) => ({ name: id, containerPort: port, ...(direct && hostPort && { hostPort: port }), protocol: 'UDP' }))
  }
}
// The static site uses the private controller identity and a dedicated relay client CA.
if (servers.some(s => s.path)) {
  const ns = 'astro-router', control = 'astro-router-control', relay = 'astro-router-relay'
  const select = (kind, name) => shared.find(o => o.kind === kind && o.metadata.name === name && o.metadata.namespace === ns)
  const pod = name => select('Deployment', name).spec.template.spec
  const target = (name, container, settings, secret) => {
    const spec = pod(name), c = named(spec.containers, container)
    spec.securityContext.fsGroup = 1000
    spec.volumes.push({ name: 'relay-tls', secret: { secretName: secret, defaultMode: 0o440 } })
    c.volumeMounts.push({ name: 'relay-tls', mountPath: '/tls/relay', readOnly: true })
    c.env.push(...Object.entries({ STATIC_IP_ACL_ENABLED:'true', ...settings }).map(([key,value]) => ({name:'ROUTER_'+key,value})))
    return c
  }
  target(control, 'control', {
    SINGLE_NODE_HOSTNAME: process.env.ACL_NODE,
    RELAY_CONTROL_LISTEN:'0.0.0.0:8445', RELAY_CLIENT_CA_FILE:'/tls/relay/client-ca.crt'
  }, 'astro-relay-client-ca')
  const client = target(relay, 'relay', {
    RELAY_SERVER_CA_FILE:'/tls/relay/ca.crt', RELAY_CLIENT_CERT_FILE:'/tls/relay/tls.crt', RELAY_CLIENT_KEY_FILE:'/tls/relay/tls.key'
  }, 'astro-relay-client')
  // Keep host ports closed until all assignments, roles and NetworkPolicies have been applied.
  select('Deployment',relay).spec.replicas = 0
  for (const field of ['name','uid']) client.env.push({
    name: 'ROUTER_POD_'+field.toUpperCase(), valueFrom:{fieldRef:{fieldPath:'metadata.'+field}}
  })
  select('Service', control).spec.ports.push({ name:'relay', port:8445, targetPort:8445, protocol:'TCP' })
  const labels = name => ({ matchLabels:{'app.kubernetes.io/name':name} })
  shared.push({apiVersion:'networking.k8s.io/v1', kind:'NetworkPolicy',
    metadata:{namespace:ns,name:'control-from-relay'}, spec:{
      podSelector:labels(control),policyTypes:['Ingress'],
      ingress:[{from:[{podSelector:labels(relay)}],ports:[{protocol:'TCP',port:8445}]}]
    }})
  const role = (name, rules) => {
    const meta = {apiVersion:'rbac.authorization.k8s.io/v1', metadata:{namespace:ns,name}}
    shared.push({...meta,kind:'Role',rules}, {...meta,kind:'RoleBinding',
      subjects:[{kind:'ServiceAccount',name:control,namespace:ns}],
      roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name}})
  }
  const resourceNames = servers.filter(s=>s.path==='managed').map(s=>'astro-router-acl-'+s.id)
  role('astro-router-acl',resourceNames.length ? [{apiGroups:[''],resources:['configmaps'],resourceNames,verbs:['get','update']}] : [])
  role('astro-router-relay-identity',[{apiGroups:[''],resources:['pods'],verbs:['get']}])
  select('NetworkPolicy','relay-from-game-ingress').spec.ingress = []
  const outside = select('NetworkPolicy','relay-from-outside')
  if (outside) outside.spec.ingress = servers.filter(s=>s.direct).map(({id,edge})=>({
    from:[{ipBlock:{cidr:edge || '0.0.0.0/0'}}],ports:[{protocol:'UDP',port:id}]
  }))
}
fs.writeFileSync(output, JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...shared, ...copies] }))
console.log(shared.length + copies.length)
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

# Reach the services from outside K3s. Requests that name an address instead of the host get the default certificate of Traefik.
outside_manifest() {
  cat <<'EOF'
apiVersion: traefik.io/v1alpha1
kind: TLSStore
metadata: {name: default, namespace: astro-router}
spec:
  defaultCertificate: {secretName: astro-api-ingress-tls}
EOF
  has_direct || return 0
  cat <<'EOF'
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: relay-from-outside, namespace: astro-router}
spec:
  podSelector:
    matchLabels: {app.kubernetes.io/name: astro-router-relay}
  policyTypes: [Ingress]
  ingress:
    - from:
        - ipBlock: {cidr: 0.0.0.0/0}
      ports:
        - {protocol: UDP, port: factory}
EOF
}

# Final overlay: server lists, image pins, the restart fix and optional second-node placement.
final_overlay() {  # overlays-dir node1 node2-or-empty
  local dir=$1/site-setup version kind name
  (umask 077; mkdir -p "$dir")
  {
    cat <<EOF
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../site
  - outside.yaml
EOF
    if [ -n "$3" ]; then echo '  - agent-2.yaml'; fi
    cat <<EOF
configMapGenerator:
  - {name: astro-router-registry, namespace: astro-router, behavior: merge, files: [registry.json]}
  - {name: astro-api-config, namespace: astro-router, behavior: merge, files: [config.json]}
images:
  - {name: astro-api, newName: $API_IMAGE, digest: "$API_DIGEST"}
  - {name: astro-router, newName: $ROUTER_IMAGE, digest: "$ROUTER_DIGEST"}
  - {name: astro-checker, newName: $CHECKER_IMAGE, digest: "$CHECKER_DIGEST"}
  - {name: $OLD_GAME_IMAGE, newName: $GAME_IMAGE, digest: "$GAME_DIGEST"}
EOF
    if [ -n "$3" ]; then echo 'replicas: [{name: astro-router-relay, count: 2}]'; fi
    cat <<'EOF'
patches:
  # A site staged earlier by astroctl 0.2.0 copies the hook binary without cp -f, so Pods fail after a reboot (#62).
  - target: {kind: StatefulSet, name: factory|second, namespace: astro-servers}
    patch: |-
      - {op: test, path: /spec/template/spec/initContainers/1/name, value: stage-stop}
      - op: replace
        path: /spec/template/spec/initContainers/1/command/2
        value: cp -f "$(command -v deno)" /hook/deno && chmod 0555 /hook/deno
  # A site staged by astroctl only starts the earlier game image. astroctl cluster upgrade writes the same command.
  - target: {kind: StatefulSet, name: factory, namespace: astro-servers}
    patch: |-
      - {op: test, path: /spec/template/spec/containers/0/name, value: game}
      - op: replace
        path: /spec/template/spec/containers/0/args
        value:
          - |
            cp /config/launcher.toml /astrotux/launcher.toml
            if [ -x /usr/local/bin/astro-game-launcher ]; then exec /usr/local/bin/astro-game-launcher serve; fi
            exec /entrypoint.sh
  - target: {kind: Ingress, name: astro-api, namespace: astro-router}
    patch: |-
      - op: add
        path: /spec/rules/-
        value: {http: {paths: [{path: /api, pathType: Prefix, backend: {service: {name: astro-api, port: {name: http}}}}]}}
EOF
    if has_direct; then
      # A port of the computer keeps the address of the player, which the relay needs for its limits.
      # Routers forward the port to this node, so the relay stays here.
      cat <<EOF
  - target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
    patch: |-
      - {op: test, path: /spec/template/spec/containers/0/ports/0/name, value: factory}
      - {op: add, path: /spec/template/spec/containers/0/ports/0/hostPort, value: 8777}
      - {op: add, path: /spec/template/spec/nodeSelector, value: {kubernetes.io/hostname: "$2"}}
EOF
    fi
    if direct; then
      while read -r version kind name; do
        cat <<EOF
  - patch: |-
      apiVersion: $version
      kind: $kind
      metadata: {name: $name, namespace: astro-router}
      \$patch: delete
EOF
      done <<'EOF'
apps/v1 Deployment playit-agent
v1 ServiceAccount playit-agent
networking.k8s.io/v1 NetworkPolicy relay-from-playit
networking.k8s.io/v1 NetworkPolicy playit-egress
EOF
    fi
    if [ -n "$3" ]; then
      cat <<EOF
  - target: {kind: Deployment, name: playit-agent\$, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/template/spec/nodeSelector, value: {kubernetes.io/hostname: "$2"}}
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
  outside_manifest > "$dir/outside.yaml"
  if [ -n "$3" ]; then agent_manifest "$3" > "$dir/agent-2.yaml"; fi
}

stage_site() {
  local overlays=$SITE_HOME/cluster/deploy/k3s/overlays n resources servers=() address id
  say stage
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    id=${SERVERS[n - 1]}
    servers+=("$id $(setting "$n" IP) $(setting "$n" PORT) $(setting "$n" ORIGIN) $(connection "$n") ${ACL_PATH[$id]:-} ${ACL_BINDING[$id]:-} ${ACL_EDGE[$id]:-}")
  done
  # astroctl refuses a new address for an existing site. The site is only a template here, so repeat its own.
  address=${servers[0]#* }
  # It also refuses private addresses, which are fine without Playit.
  if [ "$(connection 1)" != playit ]; then address="203.0.113.1 ${address#* }"; fi
  if [ -f "$overlays/site/settings.json" ]; then
    address=$(node -p 'const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); [s.publicIp, s.publicPort, s.originIp].join(" ")' "$overlays/site/settings.json")
  fi
  read -ra address <<< "$address"
  astroctl cluster install --home "$SITE_HOME" --ingress playit --public-ip "${address[0]}" \
    --public-port "${address[1]}" --origin-ip "${address[2]}" >/dev/null ||
    die stage_failed
  final_overlay "$overlays" "$NODE1_NAME" "$NODE2_NAME"
  server_lists "$overlays" "${servers[@]}"
  if [ "$API_HOST" != astro.example.test ]; then
    cat >> "$overlays/site-setup/kustomization.yaml" <<EOF
  - target: {kind: Ingress, name: astro-api, namespace: astro-router}
    patch: |-
      - {op: replace, path: /spec/tls/0/hosts/0, value: $API_HOST}
      - {op: replace, path: /spec/rules/0/host, value: $API_HOST}
EOF
  fi
  kubectl kustomize "$overlays/site-setup" > "$RUN/site.yaml"
  if grep -qE 'image: .*:local' "$RUN/site.yaml"; then die image_left; fi
  resources=$(place_servers "$RUN/site.yaml" "$RUN/site.json" "${servers[@]}")
  note rendered "$resources"
}

AUTHORITIES=(checker-server-ca control-server-ca ingress-ca health-client-ca management-client-ca control-client-ca)

# Every certificate with its authority, use and names.
leaves() {  # hostname ids...
  local id
  if acl_enabled; then echo "router-relay relay-client-ca clientAuth astro-router-relay"; fi
  cat <<EOF
router-control control-server-ca serverAuth astro-router-control.astro-router.svc
ingress ingress-ca serverAuth $1${API_IPS[*]:+ ${API_IPS[*]}}
router-health health-client-ca clientAuth astro-router-control
api-management management-client-ca clientAuth astro-api
api-control control-client-ca clientAuth astro-api
EOF
  shift
  for id in "$@"; do echo "$id-checker checker-server-ca serverAuth $id-checker.astro-servers.svc"; done
}

# The functions below work in the current folder. A key that exists stays, and a file appears only when it is complete.
# So an interrupted run never leaves a certificate that does not belong to its key.
private_key() {  # name
  [ ! -s "$1.key" ] || return 0
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1.key.new" 2>/dev/null
  mv "$1.key.new" "$1.key"
}

authority() {  # name
  private_key "$1"
  openssl req -x509 -new -key "$1.key" -sha256 -days "$CA_DAYS" -subj "/CN=astro-$1" -out "$1.crt.new" \
    -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
  mv "$1.crt.new" "$1.crt"
}

alt_names() {  # names and addresses in one argument
  local name list=
  for name in $1; do
    if valid_ip "$name"; then list+=,IP:$name; else list+=,DNS:$name; fi
  done
  echo "${list#,}"
}

leaf() {  # name ca usage names
  # An authority has to outlast what it signs.
  if own_authority "$2" && ! lasts "$LEAF_DAYS" "$2.crt"; then renew_authority "$2"; fi
  private_key "$1"
  openssl req -new -key "$1.key" -sha256 -subj "/CN=$1" -out "$1.csr" 2>/dev/null
  openssl x509 -req -in "$1.csr" -CA "$2.crt" -CAkey "$2.key" -CAcreateserial -sha256 -days "$LEAF_DAYS" \
    -out "$1.crt.new" -extfile <(printf '%s\n' 'basicConstraints=critical,CA:FALSE' \
      'keyUsage=critical,digitalSignature' "extendedKeyUsage=$3" "subjectAltName=$(alt_names "$4")") 2>/dev/null
  openssl verify -CAfile "$2.crt" "$1.crt.new" | sed 's/\.new: /: /'
  mv "$1.crt.new" "$1.crt"
  rm "$1.csr"
}

make_pki() {  # output-dir hostname
  local name ca usage dns
  if acl_enabled; then
    AUTHORITIES+=(relay-client-ca)
    if [ -d "$1" ]; then
      (
        umask 077; cd "$1"
        if [ ! -s relay-client-ca.crt ]; then authority relay-client-ca; fi
        if [ ! -s router-relay.crt ]; then leaf router-relay relay-client-ca clientAuth astro-router-relay; fi
        own_certificate router-relay relay-client-ca || die acl_error "router-relay"
      )
    fi
  fi
  [ -e "$1" ] && return
  say pki
  # An interrupted run leaves certificates of CAs that are created again here.
  rm -rf "${1:?}.tmp"
  mkdir -p "$1.tmp"
  (
    umask 077; cd "$1.tmp"
    for name in "${AUTHORITIES[@]}"; do authority "$name"; done
    while read -r name ca usage dns; do leaf "$name" "$ca" "$usage" "$dns"; done < <(leaves "$2")
    openssl rand -hex 32 | tr -d '\n' > operator.token
    openssl rand -hex 32 | tr -d '\n' > viewer.token
  )
  chmod 700 "$1.tmp"
  mv "$1.tmp" "$1"
}

# A server added later gets its certificate from the existing authority.
server_certificates() {  # pki-dir hostname ids...
  local pki=$1 name ca usage dns; shift
  while read -r name ca usage dns; do
    if [ -s "$pki/$name.key" ] && [ -s "$pki/$name.crt" ]; then continue; fi
    (umask 077; cd "$pki"; leaf "$name" "$ca" "$usage" "$dns")
  done < <(leaves "$@" | grep -- '-checker ')
}

# The next functions read certificates.
lasts() { openssl x509 -noout -checkend $(($1 * 86400)) -in "$2" >/dev/null 2>&1; }  # days file
end_of() { openssl x509 -noout -enddate -dateopt iso_8601 -in "$1" 2>/dev/null | sed 's/^notAfter=//; s/ .*//' || true; }  # file
public_key() { openssl x509 -noout -pubkey 2>/dev/null || true; }
origin() { openssl x509 -noout -pubkey -issuer -nameopt RFC2253 2>/dev/null || true; }
subject() { openssl x509 -noout -subject -nameopt RFC2253 2>/dev/null || true; }
has_key() { [ -s "$1.key" ] && [ -s "$1.crt" ] && [ "$(public_key < "$1.crt")" = "$(openssl pkey -in "$1.key" -passin pass: -pubout 2>/dev/null)" ]; }  # name
own_authority() { has_key "$1" && [ "$(subject < "$1.crt")" = "subject=CN=astro-$1" ]; }  # name
is_for() {  # file names
  local name check
  for name in $2; do
    if valid_ip "$name"; then check=-checkip; else check=-checkhost; fi
    [[ $(openssl x509 -noout "$check" "$name" -in "$1" 2>/dev/null) == *'does match'* ]] || return 1
  done
}
# Only our authority counts, not those that this computer trusts.
own_certificate() {  # name ca
  own_authority "$2" && has_key "$1" &&
    openssl verify -no_check_time -no-CApath -no-CAstore -CAfile "$2.crt" "$1.crt" >/dev/null 2>&1
}

# A renewed certificate has the same key and name, so it works together with every certificate and copy that is still valid.
renew_certificates() {  # pki-dir hostname ids...
  local pki=$1; shift
  (
    umask 077; cd "$pki"
    due=()
    while read -r name ca usage dns; do
      [ -s "$name.crt" ] || continue
      # The host name or the addresses of the management API may be others than in the last run.
      if ! lasts "$RENEW_DAYS" "$name.crt" || { ! is_for "$name.crt" "$dns" && own_certificate "$name" "$ca"; }; then due+=("$name $ca $usage $dns"); fi
    done < <(leaves "$@")
    for name in "${AUTHORITIES[@]}"; do
      if [ -s "$name.crt" ] && ! lasts "$RENEW_DAYS" "$name.crt"; then due+=("$name"); fi
    done
    [ ${#due[@]} -gt 0 ] || exit 0
    say renew
    for entry in "${due[@]}"; do
      read -r name ca usage dns <<< "$entry"
      if [ -n "$ca" ] && own_certificate "$name" "$ca"; then leaf "$name" "$ca" "$usage" "$dns"
      # The authority of a renewed certificate may be renewed already.
      elif [ -z "$ca" ] && lasts "$RENEW_DAYS" "$name.crt"; then continue
      elif [ -z "$ca" ] && own_authority "$name"; then renew_authority "$name"
      else note not_renewed "$pki/$name.crt" "$(end_of "$name.crt")"; fi
    done
  )
}
renew_authority() { authority "$1"; echo "$1.crt: OK"; }

secret() {  # namespace name args...
  local ns=$1 name=$2 data; shift 2
  if data=$(k -n "$ns" get secret "$name" -o jsonpath='{.data}' 2>/dev/null); then renew_secret "$ns" "$name" "$data" "$@"
  else k -n "$ns" create secret generic "$name" "$@"; fi
}

# Put renewed certificates into a Secret that exists. One with another key or issuer comes from the user and stays, like all other values.
renew_secret() {  # namespace name current-data args...
  local ns=$1 name=$2 data=$3 arg key file old new from patch=; shift 3
  for arg in "$@"; do
    [[ $arg =~ ^--from-file=(.+\.crt)=(.+)$ ]] || continue
    key=${BASH_REMATCH[1]} file=${BASH_REMATCH[2]}
    [ -s "$file" ] || continue
    new=$(base64 -w 0 "$file"); old=${data#*"\"$key\":\""}; old=${old%%\"*}
    [ "$old" != "$new" ] || continue
    from=$(origin < "$file")
    if [ -n "$from" ] && [ "$from" = "$(base64 -d <<< "$old" 2>/dev/null | origin)" ]; then patch+="${patch:+,}\"$key\":\"$new\""; fi
  done
  if [ -z "$patch" ]; then note secret_kept "$ns/$name"; return; fi
  k -n "$ns" patch secret "$name" --type=merge -p "{\"data\":{$patch}}"
  RENEWED+="$ns/$name "
}

# Services read their certificates only when they start. One that started before the certificate was issued uses the old one,
# also when an earlier run stopped halfway.
started_before() {  # start-time file
  [ -n "$1" ] && [ -s "$2" ] &&
    [ "$(date -d "$1" +%s)" -le "$(date -d "$(openssl x509 -noout -startdate -in "$2" | cut -d= -f2)" +%s)" ]
}

restart_services() {
  local started time name old=no
  started=$(k -n astro-router get pods -l 'app.kubernetes.io/name in (astro-api, astro-router-control)' --field-selector=status.phase!=Failed,status.phase!=Succeeded \
    -o jsonpath='{.items[*].status.startTime}')
  [ -n "$started" ] || return 0
  if [[ $RENEWED == *' astro-router/'* ]]; then old=yes; fi
  for time in $started; do
    for name in api-management api-control router-control router-health; do
      if started_before "$time" "$PKI/$name.crt"; then old=yes; fi
    done
  done
  [ "$old" = yes ] || return 0
  k -n astro-router rollout restart deployment/astro-api deployment/astro-router-control
}

checker_state() { k -n astro-servers get pod "$1-0" --ignore-not-found -o jsonpath='{range .status.containerStatuses[?(@.name=="checker")]}{.state.running.startedAt} {.ready}{end}'; }
checker_restarted() { local state; state=$(checker_state "$1"); [[ $state == *' true' && $state != "$2 "* ]]; }  # id old-start
has_certificate() { k -n astro-servers exec "$1-0" -c checker -- cat /tls/health/tls.crt | cmp -s - "$PKI/$1-checker.crt"; }  # id

# Only the container of the checker restarts. The game in the same Pod goes on, so nobody is disconnected.
restart_checkers() {
  local s file started stored
  for s in $RUNNING; do
    file=$PKI/$s-checker.crt
    [ -s "$file" ] || continue
    started=$(checker_state "$s"); started=${started%% *}
    # A checker that does not run reads the new files when it starts.
    [ -n "$started" ] || continue
    if [[ $RENEWED != *" astro-servers/$s-checker-health-tls "* ]] && ! started_before "$started" "$file"; then continue; fi
    stored=$(k -n astro-servers get secret "$s-checker-health-tls" -o jsonpath='{.data.tls\.crt}')
    [ "$stored" = "$(base64 -w 0 "$file")" ] || continue
    say checker "$s"
    # Kubernetes copies a changed Secret into a running Pod after about a minute.
    wait_for 180 "$s" has_certificate "$s"
    # The end of the container may also end this command with an error.
    k -n astro-servers exec "$s-0" -c checker -- sh -c 'kill 1' || true
    wait_for 120 "$s" checker_restarted "$s" "$started"
  done
}

create_secrets() {
  local s
  say secrets
  k apply -f "$SITE_HOME/cluster/deploy/k3s/base/namespaces.yaml"
  if acl_enabled; then
    check_acl_image
    drain_acl_relay
    seed_acl
    secret astro-router astro-relay-client --from-file=tls.crt="$PKI/router-relay.crt" \
      --from-file=tls.key="$PKI/router-relay.key" --from-file=ca.crt="$PKI/control-server-ca.crt"
    secret astro-router astro-relay-client-ca --from-file=client-ca.crt="$PKI/relay-client-ca.crt"
  fi
  for s in "${SERVERS[@]}"; do
    # The same initial state as astroctl cluster bootstrap, which knows only the default IDs.
    if [ -z "$(k -n astro-router get configmap "astro-router-state-$s" --ignore-not-found -o name)" ]; then
      k -n astro-router create configmap "astro-router-state-$s" \
        --from-literal=state.json="{\"server_id\":\"$s\",\"intent\":\"automatic\",\"operations\":[]}"
    fi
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
  secret astro-router astro-api-ingress-tls --type=kubernetes.io/tls --from-file=tls.crt="$PKI/ingress.crt" --from-file=tls.key="$PKI/ingress.key"
  # The key reaches kubectl through a file descriptor, never through arguments.
  if [ -n "$ADD_SERVER" ]; then return 0; fi
  direct || secret astro-router playit-agent --from-file=secret-key=<(printf %s "$PLAYIT_KEY_1")
  if [ -n "${PLAYIT_KEY_2:-}" ]; then
    secret astro-router playit-agent-2 --from-file=secret-key=<(printf %s "$PLAYIT_KEY_2")
  fi
}

# ---------------------------------------------------------------- second node

# Runs as root inside the second distribution. Variables, also the translated errors, come from the caller.
node2_guard() {
  cat <<'EOF'
set -eu
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[ "$(ps -p 1 -o comm=)" = systemd ] || { echo "$NO_SYSTEMD" >&2; exit 1; }
[ ! -e /etc/systemd/system/k3s.service ] || { echo "$HAS_SERVER" >&2; exit 1; }
agent=/etc/systemd/system/k3s-agent.service
token=/etc/rancher/node/join-token
marker=/etc/systemd/system/astro-node-net.service
foreign() { echo "$HAS_AGENT" >&2; exit 1; }
check_overrides() {
  # A second source of server or token settings makes the saved URL ambiguous.
  local file
  for file in /etc/default/k3s-agent /etc/sysconfig/k3s-agent /etc/rancher/k3s/config.yaml.d/*.yaml \
      "$agent".d/*.conf /run/systemd/system/k3s-agent.service.d/*.conf; do
    [[ -e $file || -L $file ]] || continue
    [[ $file == "$agent.d/netns.conf" && ! -L $file ]] || foreign
    [[ $(cat "$file") == "$(printf '[Unit]\nRequires=astro-node-net.service\nAfter=astro-node-net.service\n\n[Service]\nNetworkNamespacePath=/run/netns/astro-node2')" ]] || foreign
  done
  file=/etc/rancher/k3s/config.yaml
  if [[ -e $file || -L $file ]]; then
    [[ -f $file && ! -L $file ]] || foreign
    [[ $(cat "$file") == "$(printf 'node-ip: 10.77.0.2\nflannel-iface: eth0')" ]] || foreign
  fi
}
check_agent() {
  check_overrides
  # The address and network unit are shared by every installation. Compare
  # the CA identity of secure K3s tokens without sending the secret in preflight.
  if [[ ! -e $agent && ! -e $agent.env && ! -e $token && ! -e $marker &&
        ! -e /etc/rancher/k3s/config.yaml && ! -e /var/lib/rancher/k3s/agent ]] &&
      ! command -v k3s >/dev/null; then return; fi
  [[ -f $token && ! -L $token && $SERVER_CA =~ ^[[:xdigit:]]{64}$ ]] || foreign
  saved=$(cat "$token") || foreign
  [[ $saved == "K10$SERVER_CA::"* ]] || foreign
  if [[ ! -e $agent && ! -e $agent.env && ! -e /var/lib/rancher/k3s/agent ]]; then return; fi
  [[ -f $marker && -f $agent.env && ! -L $agent.env ]] || foreign
  # The installer writes one quoted environment entry for each setting.
  grep -Fxq "K3S_URL='https://10.77.0.1:6443'" "$agent.env" || foreign
  grep -Fxq "K3S_TOKEN_FILE='/etc/rancher/node/join-token'" "$agent.env" || foreign
  [[ $(grep -c '^K3S_' "$agent.env") == 2 ]] || foreign
  # K3s writes the environment file before the service unit.
  if [[ ! -e $agent && ! -e /var/lib/rancher/k3s/agent ]]; then return; fi
  [[ -f $agent && ! -L $agent ]] || foreign
  # Join the continuation used by the K3s installer. Only its plain agent
  # command and standard environment files can establish ownership.
  awk '
    /\\$/ { sub(/\\$/, ""); line = line $0; next }
    { line = line $0; gsub(/[[:space:]]+/, " ", line); sub(/^ /, "", line); sub(/ $/, "", line) }
    line ~ /^ExecStart=/ {
      if (line != "ExecStart=/usr/local/bin/k3s agent") exit 1
      starts++
    }
    line ~ /^Environment/ && line != "EnvironmentFile=-/etc/default/%N" &&
      line != "EnvironmentFile=-/etc/sysconfig/%N" && line != "EnvironmentFile=-" envfile { exit 1 }
    { line = "" }
    END { if (starts != 1 || line != "") exit 1 }
  ' envfile="$agent.env" "$agent" || foreign
}
check_agent
EOF
}

node2_script() {
  node2_guard
  cat <<'EOF'
install -d -m 700 /etc/rancher/node
(umask 077; printf '%s\n' "$JOIN_TOKEN" > /etc/rancher/node/join-token)
install -d -m 755 /usr/local/sbin /etc/rancher/k3s /etc/systemd/system/k3s-agent.service.d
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
systemctl daemon-reload
systemctl enable --now astro-node-net.service
if [[ ! -f $agent ]]; then
  curl -fsSL https://get.k3s.io -o /root/k3s-install.sh
  env INSTALL_K3S_VERSION="$K3S_VERSION" K3S_URL=https://10.77.0.1:6443 \
    K3S_TOKEN_FILE=/etc/rancher/node/join-token sh /root/k3s-install.sh agent
else
  # An agent that runs without a connection may have certificates that have ended. It gets new ones when it starts.
  systemctl restart k3s-agent
fi
EOF
}

node2_messages() {
  printf 'NO_SYSTEMD=%q\nHAS_SERVER=%q\n' "$(msg node2_systemd "$NODE2_DISTRO")" "$(msg node2_server "$NODE2_DISTRO")"
  printf 'HAS_AGENT=%q\n' "$(msg node2_agent "$NODE2_DISTRO")"
}

node2_ca() {
  local ca=''
  if [[ $1 =~ ^K10([[:xdigit:]]{64}):: ]]; then ca=${BASH_REMATCH[1]}; fi
  printf 'SERVER_CA=%q\n' "$ca"
}

# The join token travels over stdin and stays out of process arguments.
node2_input() {
  local token
  token=$(sudo cat /var/lib/rancher/k3s/server/node-token) || return 1
  printf 'K3S_VERSION=%q\nJOIN_TOKEN=%q\n' "$K3S_VERSION" "$token"
  node2_ca "$token"
  node2_messages
  node2_script
}

in_node2() { wsl.exe -d "$NODE2_DISTRO" -u root --cd / -- "$@"; }

check_node2() {
  # Kubernetes stores node names in lower case.
  NODE1_NAME=$(hostname); NODE1_NAME=${NODE1_NAME,,}
  NODE2_NAME=
  [ -n "${NODE2_DISTRO:-}" ] || return 0
  [ "$WSL" = yes ] || die node2_wsl
  command -v wsl.exe >/dev/null || die node2_interop
  NODE2_NAME=$(in_node2 hostname </dev/null 2>/dev/null | tr -d '\r\n' || true)
  NODE2_NAME=${NODE2_NAME,,}
  [ -n "$NODE2_NAME" ] || die node2_unreachable "$NODE2_DISTRO"
  [ "$NODE2_NAME" != "$NODE1_NAME" ] || die node2_same_host
  [ "$(in_node2 ps -p 1 -o comm= </dev/null | tr -d '\r\n ' || true)" = systemd ] || die node2_systemd "$NODE2_DISTRO"
  local token
  token=$(sudo cat /var/lib/rancher/k3s/server/node-token 2>/dev/null || true)
  { node2_ca "$token"; node2_messages; node2_guard; } | in_node2 bash -s || exit 1
}

join_node2() {
  [ -n "${NODE2_DISTRO:-}" ] || return 0
  if node_ready "$NODE2_NAME"; then note node2_ready "$NODE2_NAME"; return; fi
  say node2_join "$NODE2_DISTRO"
  node2_input | in_node2 bash -s
  wait_for 180 "$(msg node_2)" node_ready "$NODE2_NAME"
}

# ---------------------------------------------------------------- deployment

# Print the rendered List without the named objects of one kind.
drop_objects() {  # rendered-file kind names...
  node - "$@" <<'EOF'
const [file, kind, ...names] = process.argv.slice(2)
const list = JSON.parse(require('fs').readFileSync(file, 'utf8'))
list.items = list.items.filter((o) => o.kind !== kind || !names.includes(o.metadata.name))
console.log(JSON.stringify(list))
EOF
}

# Point StatefulSets at the game image they already use, so a rerun keeps an upgrade.
keep_images() {  # rendered-file name=image...
  node - "$@" <<'EOF'
const [file, ...live] = process.argv.slice(2)
const images = new Map(live.map((entry) => entry.split(/=(.*)/s)))
const list = JSON.parse(require('fs').readFileSync(file, 'utf8'))
for (const o of list.items) {
  const image = o.kind === 'StatefulSet' && images.get(o.metadata.name)
  if (image) o.spec.template.spec.containers.find((c) => c.name === 'game').image = image
}
console.log(JSON.stringify(list))
EOF
}

# Give the claim of each StatefulSet its storage class.
place_worlds() {  # rendered-file name=class...
  node - "$@" <<'EOF'
const [file, ...placed] = process.argv.slice(2)
const classes = new Map(placed.map((entry) => entry.split('=')))
const list = JSON.parse(require('fs').readFileSync(file, 'utf8'))
for (const o of list.items) {
  if (o.kind === 'StatefulSet' && classes.has(o.metadata.name)) o.spec.volumeClaimTemplates[0].spec.storageClassName = classes.get(o.metadata.name)
}
console.log(JSON.stringify(list))
EOF
}

# The storage class in the claim and in the StatefulSet of each server. Kubernetes lets neither change, and they differ when somebody
# made the claim. So STORAGE_CLASS and SERVER_n_NODE count only for a new world.
declare -A CLASS_OF=() SET_CLASS=()
check_placement() {
  local n s sets claims entry node class
  local -A phase=()
  CLASS_OF=() SET_CLASS=()
  sets=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[*]}{.metadata.name}={.spec.volumeClaimTemplates[0].spec.storageClassName} {end}') || die cluster_lookup
  claims=$(k -n astro-servers get pvc -o jsonpath='{range .items[*]}{.metadata.name}={.status.phase}={.spec.storageClassName} {end}') || die cluster_lookup
  for entry in $sets; do SET_CLASS[${entry%%=*}]=${entry#*=}; done
  for entry in $claims; do
    if [[ $entry =~ ^saved-(.+)-0=([A-Za-z]*)=(.*)$ ]]; then
      phase[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]} CLASS_OF[${BASH_REMATCH[1]}]=${BASH_REMATCH[3]}
    fi
  done
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    s=${SERVERS[n - 1]} node=$(setting "$n" NODE)
    class=${CLASS_OF[$s]:-${SET_CLASS[$s]:-$STORAGE_CLASS}}
    CLASS_OF[$s]=$class SET_CLASS[$s]=${SET_CLASS[$s]:-$class}
    # Only a claim without a volume has no world yet.
    case ${phase[$s]:-Pending} in Pending) ;; *) continue ;; esac
    [ "$class" = "$STORAGE_CLASS" ] ||
      die class_kept "$s" "$class" "kubectl --kubeconfig ~/.kube/config --context $CTX -n astro-servers delete statefulset/$s pod/$s-initial-settings pvc/saved-$s-0 --ignore-not-found"
    [ -n "$(k get storageclass "$class" --ignore-not-found -o name)" ] ||
      die class_missing "$class" "$(k get storageclass -o jsonpath='{range .items[*]}{.metadata.name} {end}')"
    if [ -n "$node" ]; then
      [ -n "$(k get nodes -l "kubernetes.io/hostname=$node" -o name)" ] ||
        die node_missing "$node" "$(k get nodes -o jsonpath='{range .items[*]}{.metadata.name} {end}')"
    fi
    if [ "$class" != local-path ] || [ -n "$node" ]; then note new_world "$s" "$class" "${node:-$NODE1_NAME}"; fi
  done
}

# Refuse a run that would take away something the cluster already serves.
# A failed lookup must stop the run: treating it as "absent" would scale live games to 0.
check_deployed() {
  local s n ip port init args namespace worlds agent
  RUNNING=
  namespace=$(k get namespace astro-servers --ignore-not-found -o name) || die cluster_lookup
  [ -n "$namespace" ] || return 0
  local lock
  lock=$(k -n astro-router get configmap astroctl-deletion --ignore-not-found -o name) || die cluster_lookup
  [ -z "$lock" ] || die deletion_lock
  local restricted
  restricted=$(k -n astro-servers get statefulsets -l astroneer.io/egress=restricted -o name) || die cluster_lookup
  [ -z "$restricted" ] || die restricted_game
  worlds=$(k -n astro-servers get pvc -o jsonpath='{range .items[*]}{.metadata.name} {end}') || die cluster_lookup
  for s in $worlds; do
    [[ $s =~ ^saved-(.+)-0$ ]] || continue
    s=${BASH_REMATCH[1]}
    [ -n "$(number_of "$s")" ] || die world_left "$s"
  done
  agent=$(k -n astro-router get deployment playit-agent-2 --ignore-not-found -o name) || die cluster_lookup
  if [ -z "${NODE2_DISTRO:-}" ] && [ -n "$agent" ]; then
    die node2_missing
  fi
  RUNNING=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[?(@.spec.replicas>0)]}{.metadata.name} {end}') || die cluster_lookup
  for s in $RUNNING; do
    n=$(number_of "$s"); ip=$(setting "${n:-0}" IP) port=$(setting "${n:-0}" PORT)
    # Earlier installers kept the address of the second server in args instead of env.
    init='.spec.template.spec.initContainers[?(@.name=="configure-game")]'
    args=$(k -n astro-servers get statefulset "$s" -o jsonpath="{$init.args} {$init.env}") || die cluster_lookup
    [[ $args == *"\"$ip\""*"\"$port\""* ]] || die server_moved "$s" "$ip:$port"
  done
}

# Print relay Services that have a wrong address, hold one that another server needs or are no longer used.
stale_relays() {  # rendered-file name=ip...
  node - "$@" <<'EOF'
const [file, ...live] = process.argv.slice(2)
const { items } = JSON.parse(require('fs').readFileSync(file, 'utf8'))
const servers = items.filter((o) => o.kind === 'StatefulSet').map((o) => o.metadata.name + '-relay')
const wanted = new Map(items.filter((o) => o.kind === 'Service' && servers.includes(o.metadata.name)).map((o) => [o.metadata.name, o.spec.clusterIP]))
for (const [name, ip] of live.map((entry) => entry.split('='))) {
  if (!name.endsWith('-relay') || wanted.get(name) === ip) continue
  if (servers.includes(name) || [...wanted.values()].includes(ip)) console.log(name)
}
EOF
}

# Take away what only the other way to connect needs, also the key of an agent that is not used any more.
drop_unused() {
  if direct; then
    k -n astro-router delete --ignore-not-found deployment/playit-agent serviceaccount/playit-agent secret/playit-agent \
      networkpolicy/relay-from-playit networkpolicy/playit-egress
  elif ! has_direct; then k -n astro-router delete --ignore-not-found networkpolicy/relay-from-outside; fi
}

deploy() {
  local s images before live stale stores classes=()
  say deploy
  # A game may have been started since the first check.
  check_deployed
  images=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[*]}{.metadata.name}={.spec.template.spec.containers[?(@.name=="game")].image} {end}')
  # A running game keeps its replica count and Pod. A stopped one takes the new template.
  if [ -n "$RUNNING" ]; then note running_kept "${RUNNING% }"; fi
  # shellcheck disable=SC2086
  keep_images "$RUN/site.json" $images > "$RUN/kept.json"
  for s in "${!SET_CLASS[@]}"; do classes+=("$s=${SET_CLASS[$s]}"); done
  place_worlds "$RUN/kept.json" "${classes[@]}" > "$RUN/placed.json"
  if [ -n "$ADD_SERVER" ]; then
    # A retry might also find the new game already running.
    # shellcheck disable=SC2086
    drop_objects "$RUN/placed.json" StatefulSet "${SERVERS[@]:0:SERVER_COUNT-1}" $RUNNING > "$RUN/ready.json"
  else
    # shellcheck disable=SC2086
    drop_objects "$RUN/placed.json" StatefulSet $RUNNING > "$RUN/ready.json"
  fi
  # Traefik uses no default certificate when two namespaces have one. The one of the user stays.
  stores=$(k get tlsstores.traefik.io -A -o jsonpath='{range .items[?(@.metadata.name=="default")]}{.metadata.namespace}{"\n"}{end}') || die cluster_lookup
  if grep -qvx 'astro-router' <<< "${stores:-astro-router}"; then
    drop_objects "$RUN/ready.json" TLSStore default > "$RUN/apply.json"
    k -n astro-router delete --ignore-not-found tlsstores.traefik.io/default
  else mv "$RUN/ready.json" "$RUN/apply.json"; fi
  # A Service address cannot change in place, so check everything else before replacing it.
  live=$(k -n astro-router get services -o jsonpath='{range .items[*]}{.metadata.name}={.spec.clusterIP} {end}')
  # shellcheck disable=SC2086
  stale=$(stale_relays "$RUN/site.json" $live)
  if [ -n "$stale" ]; then
    drop_objects "$RUN/apply.json" Service "${SERVERS[@]/%/-relay}" | k apply --dry-run=server -f - >/dev/null
    # shellcheck disable=SC2086
    k -n astro-router delete service $stale
  fi
  k apply --dry-run=server -f "$RUN/apply.json" >/dev/null
  # A game started during these checks would go back to 0 replicas.
  before=$RUNNING
  check_deployed
  [ "$RUNNING" = "$before" ] || die games_changed
  k apply -f "$RUN/apply.json" > "$WORK/apply.log"
  grep -v unchanged "$WORK/apply.log" || true
  drop_unused
  if acl_enabled; then
    audit_acl_ingress
    k -n astro-router rollout status deploy/astro-router-control --timeout=300s
    for s in "${SERVERS[@]}"; do check_sources "$s"; done
    k -n astro-router scale deployment/astro-router-relay --replicas=1
  fi
  for s in astro-api astro-router-control astro-router-relay playit-agent ${NODE2_NAME:+playit-agent-2}; do
    if direct && [ "$s" = playit-agent ]; then continue; fi
    k -n astro-router rollout status "deploy/$s" --timeout=300s
  done
  for s in $images; do
    if [[ $s == *"=$OLD_GAME_IMAGE@"* ]]; then
      s=${s%%=*}
      note old_game "$s" "astroctl cluster upgrade $s --context $CTX --image $GAME_IMAGE@$GAME_DIGEST --apply"
    fi
  done
}

sign_in() {
  astroctl auth login --url "https://$API_HOST" --token-file "$PKI/operator.token" --ca "$PKI/ingress-ca.crt" >/dev/null &&
    astroctl list
}

login() {
  say login
  wait_for 90 'HTTPS' curl -s -o /dev/null --cacert "$PKI/ingress-ca.crt" "https://$API_HOST/api/me"
  # Requests may go to the replaced API Pod for a moment after an update.
  sign_in 2>/dev/null || { sleep 5; sign_in; }
}

# Instructions and skills for coding assistants. The servers run without them, so a problem here does not stop the installation.
write_agent_files() { astroctl --home "${WORK%/*}" init >/dev/null || true; }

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
configure_game() {  # id server-number
  local pvc unfinished node place
  pvc=$(k -n astro-servers get pvc "saved-$1-0" --ignore-not-found -o jsonpath='{.metadata.name} {.status.phase}')
  # The Secret is removed last, so its presence means an earlier run stopped halfway.
  unfinished=$(k -n astro-servers get secret "$1-initial-settings" --ignore-not-found -o name)
  if [ -n "$pvc" ] && [ -z "$unfinished" ]; then
    note settings_kept "$1"
    return
  fi
  [[ " $RUNNING " != *" $1 "* ]] || die settings_unfinished "$1"
  say settings "$1"
  k -n astro-servers delete pod "$1-initial-settings" --ignore-not-found >/dev/null
  k -n astro-servers create secret generic "$1-initial-settings" --dry-run=client -o yaml \
    --from-file=name=<(setting "$2" NAME) --from-file=password=<(setting "$2" PASSWORD) \
    --from-file=owner=<(setting "$2" OWNER) --from-file=players=<(setting "$2" MAX_PLAYERS) | k apply -f - >/dev/null
  settings_script | sed 's/^/          /' > "$RUN/settings.js"
  # The first Pod decides about the node of a local volume. A volume that exists brings its own node.
  node=$(setting "$2" NODE)
  if [[ $pvc == *' Bound' ]]; then place=
  elif [ -n "$node" ]; then place="kubernetes.io/hostname: \"$node\""
  else place='node-role.kubernetes.io/control-plane: "true"'; fi
  sed -e "s/@SERVER@/$1/g; s#@NODE_IMAGE@#$NODE_IMAGE#; s#@CLASS@#${CLASS_OF[$1]}#; s#@PLACE@#$place#" -e "/@SCRIPT@/{r $RUN/settings.js" -e 'd}' <<'EOF' | k apply -f - >/dev/null
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: saved-@SERVER@-0
  namespace: astro-servers
  labels: {app.kubernetes.io/name: astroneer-game, app.kubernetes.io/instance: "@SERVER@"}
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: @CLASS@
  resources: {requests: {storage: 5Gi}}
---
apiVersion: v1
kind: Pod
metadata: {name: @SERVER@-initial-settings, namespace: astro-servers}
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  nodeSelector: {@PLACE@}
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
  k -n astro-servers wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$1-initial-settings" --timeout=300s
  k -n astro-servers delete pod "$1-initial-settings" >/dev/null
  k -n astro-servers delete secret "$1-initial-settings" >/dev/null
}

start_games() {
  local s
  say start
  for s in "$@"; do
    if [ -n "${ACL_SOURCES[$s]:-}" ]; then
      check_sources "$s"
      acl_applied "$s" "$(setting "$(number_of "$s")" PORT)" "${ACL_BINDING[$s]}" || die acl_fenced "$s"
    fi
    if astroctl status "$s" --json 2>/dev/null | grep -q '"state":"ready"'; then note started "$s"; continue; fi
    if [ -n "$ADD_SERVER" ]; then
      astroctl start "$s" --wait --timeout 1500 || die start_failed "$s"
    else
      astroctl start "$s" --wait --timeout 1500 >/dev/null || die start_failed "$s"
    fi
    show "$s: ready"
  done
}

# A ready game answers any datagram, so a reply proves the whole public path.
# Print the number of replies of each address on its own line.
probe_public() {  # "ip port"...
  node -e '
    const { createSocket } = require("dgram")
    const replies = process.argv.slice(1).map((address) => {
      const [ip, port] = address.split(" "), s = createSocket("udp4"), result = { n: 0 }
      s.on("message", () => result.n++).on("error", () => {})
      for (let i = 0; i < 15; i++) setTimeout(() => s.send("probe-" + i, Number(port), ip, () => {}), i * 100)
      return result
    })
    setTimeout(() => { console.log(replies.map((r) => r.n).join("\n")); process.exit() }, 5000)' "$@"
}

register_autostart() {  # distribution
  [[ $1 =~ ^[A-Za-z0-9._-]+$ ]] || die autostart_name
  powershell.exe -NoProfile -NonInteractive -Command "
    \$ErrorActionPreference = 'Stop'
    \$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless wsl.exe -d $1 --exec /bin/sleep infinity'
    \$t = New-ScheduledTaskTrigger -AtLogOn -User (\"\$env:USERDOMAIN\\\$env:USERNAME\")
    \$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0
    Register-ScheduledTask -TaskName 'Astroneer WSL $1' -Action \$a -Trigger \$t -Settings \$s -Force | Out-Null
    Start-ScheduledTask -TaskName 'Astroneer WSL $1'" </dev/null || die autostart_failed "$1"
  note autostart_done "Astroneer WSL $1"
}

# WSL stops a distribution that has no open session, which also stops K3s.
autostart() {
  [ "$AUTOSTART" = yes ] || return 0
  command -v powershell.exe >/dev/null || { note no_powershell; return; }
  say autostart
  register_autostart "$WSL_DISTRO_NAME"
  if [ -n "${NODE2_DISTRO:-}" ]; then register_autostart "$NODE2_DISTRO"; fi
}

# The first day on which a certificate of the installation or the access to K3s ends.
first_end() {
  local name ca _
  {
    (cd "$PKI"; while read -r name ca _; do if own_certificate "$name" "$ca"; then end_of "$name.crt"; fi; done < <(leaves "$API_HOST" "${SERVERS[@]}"))
    { user_certificate "$(context_user)" | base64 -d | end_of /dev/stdin; } 2>/dev/null || true
  } | sort | sed -n 1p
}

offer_gateway() { astroctl --home "${WORK%/*}" gateway "$1" --context "$CTX" </dev/tty; }

summary() {
  local n end host port lan id first_game=1 addresses=() probes=() replies=()
  if [ -n "$ADD_SERVER" ]; then first_game=$SERVER_COUNT; fi
  say finished
  host=$(host_ip)
  for ((n = first_game; n <= SERVER_COUNT; n++)); do
    addresses[n-1]="$(setting "$n" IP) $(setting "$n" PORT)"
    # Many routers do not send a packet to their public address back inside, so ask the port of this computer.
    if [ "$(connection "$n")" != playit ]; then probes+=("${host:-127.0.0.1} $(setting "$n" PORT)"); else probes+=("${addresses[n - 1]}"); fi
  done
  if [ "$START" = yes ]; then mapfile -t -O "$((first_game - 1))" replies < <(probe_public "${probes[@]}"); fi
  for ((n = first_game-1; n < SERVER_COUNT; n++)); do
    printf '    %-15s %s' "${SERVERS[n]}" "${addresses[n]/ /:}"
    if [ "$START" != yes ]; then printf '  %s\n' "$(msg not_started)"
    elif [ "$(connection "$((n+1))")" != playit ] && [ "${replies[n]:-0}" -gt 0 ]; then printf '  %s\n' "$(msg reply_direct "${replies[n]}")"
    elif [ "$(connection "$((n+1))")" != playit ]; then printf '  %s\n' "$(msg no_reply_direct)"
    elif [ "${replies[n]:-0}" -gt 0 ]; then printf '  %s\n' "$(msg reply "${replies[n]}")"
    else printf '  %s\n' "$(msg no_reply)"; fi
  done
  for ((n = first_game; n <= SERVER_COUNT; n++)); do
    [ "$(connection "$n")" = router ] || continue
    id=${SERVERS[n-1]}; port=$(setting "$n" PORT); lan=$(setting "$n" LAN)
    if [ "$WSL" = no ]; then lan=${lan:-$host}; fi
    if [ -z "$lan" ]; then note missing_lan "$id" "$n" "$port"; continue; fi
    if [ "${FORWARDING[$id]:-}" = manual ]; then
      check_sources "$id"
      acl_applied "$id" "$port" "${ACL_BINDING[$id]}" || die acl_fenced "$id"
      note manual_rule "$id" "$port" "$lan"
      continue
    fi
    if [ "$WSL" = no ] && [ "$ASSUME_YES" = no ] && [ "$START" = yes ] &&
       astroctl gateway --help >/dev/null 2>&1; then
      if [ -n "${ACL_SOURCES[$id]:-}" ]; then
        check_sources "$id"
        acl_applied "$id" "$port" "${ACL_BINDING[$id]}" || die acl_fenced "$id"
      fi
      if ! command -v upnpc >/dev/null; then
        sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends miniupnpc >/dev/null || true
      fi
      if offer_gateway "$id"; then continue; fi
    fi
    if [ -n "$ADD_SERVER" ]; then die add_gateway "$id" "$CTX"; fi
    note manual_rule "$id" "$port" "$lan"
  done
  note manage "${SERVERS[first_game-1]}"
  if [ -n "$ADD_SERVER" ]; then
    host=$(setting "$first_game" IP)
    port=$(setting "$first_game" PORT)
    note add_join "$host" "$port"
    return
  fi
  if [ "$WSL" = no ] && [ -n "$host" ]; then note api_direct "$host" "$PKI"; fi
  note pki_note "$PKI"
  end=$(first_end)
  if [ -n "$end" ]; then note pki_end "$end" "$RENEW_DAYS"; fi
  if [ -e "${WORK%/*}/AGENTS.md" ]; then note agents_note "${WORK%/*}"; fi
  if [ "$WSL" = yes ] && [ "$AUTOSTART" != yes ]; then note wsl_closes; fi
}

collect() {
  use_old_names
  if [ "$ASSUME_YES" = no ] && ! { : </dev/tty; } 2>/dev/null; then die no_terminal; fi
  if [ -n "$ADD_SERVER" ]; then add_server; else ask_servers; fi
  select_connections
  if direct; then
    PLAYIT_KEY_1='' PLAYIT_KEY_2=''
  elif [ -n "$ADD_SERVER" ]; then
    if [ "$WSL" = yes ]; then ask_valid NODE2_DISTRO "$(msg ask_node2)" '' node2_problem; fi
    check_add_agents
  else
    ask PLAYIT_KEY_1 "$(msg ask_key_1)" '' secret
    if [ "$WSL" = yes ]; then ask_valid NODE2_DISTRO "$(msg ask_node2)" '' node2_problem; fi
    if [ -n "${NODE2_DISTRO:-}" ]; then ask PLAYIT_KEY_2 "$(msg ask_key_2)" '' secret
    else PLAYIT_KEY_2=; fi
  fi
  ask API_HOST "$(msg ask_host)" astro.example.test
  direct || valid_key "$PLAYIT_KEY_1" || die key_1_format
  if has_direct && [ -n "${NODE2_DISTRO:-}" ]; then die mixed_nodes; fi
  check_node2
}

# Runs at the end, also after a problem or a signal. The files of a failed run stay for the operator until the next one.
leave() {
  local failed=$WORK/failed-run
  trap - ERR
  set +e
  rm -f "$RUN/askpass"
  if [ "$FINISHED" = yes ]; then rm -rf "$RUN" "$failed"
  # A run that wrote nothing leaves nothing.
  elif ! rmdir "$RUN" 2>/dev/null; then
    rm -rf "$failed"
    if mv -T "$RUN" "$failed"; then note run_kept "$failed" >&2
    else
      # The disk is full, for example. The files stay in the folder for temporary files.
      rm -rf "$failed"
      note run_left "$RUN" >&2
    fi
  fi
}

# The CLI is adding a game to this machine's existing installer site. Verify
# the selected context itself even when other contexts share the kubeconfig.
check_add_site() {
  local ca host found
  systemctl is-active --quiet k3s && sudo test -s "$K3S_KUBECONFIG" || die add_site "$CTX"
  ca=$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}') || die add_site "$CTX"
  [[ -n $ca && $ca = "$(k3s_value certificate-authority-data)" ]] || die add_site "$CTX"
  host=$(k -n astro-router get ingress astro-api -o jsonpath='{.spec.rules[0].host}') || die add_site "$CTX"
  [[ -n $host && $host = "${API_HOST:-$host}" ]] || die add_site "$CTX"
  API_HOST=$host
  found=$(k -n astro-servers get configmap astro-route-reservations --ignore-not-found -o name) || die cluster_lookup
  [ -z "$found" ] || die add_site "$CTX"
  # An interrupted inventory write is recoverable. The marker alone cannot
  # establish ownership of a workload or world that already exists.
  found=$(k -n astro-servers get "statefulset/$ADD_SERVER" "pvc/saved-$ADD_SERVER-0" --ignore-not-found -o name) || die cluster_lookup
  [ -z "$found" ] || die id_used "$ADD_SERVER"
}

# The regular installer preserves existing agent secrets. Never select a tunnel
# with a different key, which would silently route through another agent.
check_add_agents() {
  local number agent key found credential
  export -n PLAYIT_KEY_1 PLAYIT_KEY_2
  for number in 1 2; do
    key=PLAYIT_KEY_$number
    agent=playit-agent
    if [ "$number" = 2 ]; then
      [ -n "${NODE2_DISTRO:-}" ] || continue
      agent=playit-agent-2
    fi
    found=$(k -n astro-router get deployment "$agent" --ignore-not-found \
      -o jsonpath='{.spec.template.spec.volumes[?(@.name=="credential")].secret.secretName}') || die cluster_lookup
    [ "$found" = "$agent" ] || die add_agent_missing "$number"
    credential=$(k -n astro-router get secret "$agent" --ignore-not-found -o jsonpath='{.data.secret-key}' |
      base64 -d) || die cluster_lookup
    valid_key "$credential" || die add_agent_missing "$number"
    [[ -z ${!key:-} || ${!key} = "$credential" ]] || die add_agent "$number"
    printf -v "$key" %s "$credential"
  done
}

main() {
  local n context='' first_game=1
  while [ $# -gt 0 ]; do
    case $1 in
      --add-server) valid_id "${2:-}" || die id_format "${2:-}"; ADD_SERVER=$2; shift ;;
      --context) [ -n "${2:-}" ] || die add_site "$CTX"; context=$2; shift ;;
      --config) [ -n "${2:-}" ] || die config_argument; CONFIG=$2; shift ;;
      --yes) ASSUME_YES=yes ;;
      --no-start) START=no ;;
      --help) "usage_$ASTROCTL_LANG"; return ;;
      *) "usage_$ASTROCTL_LANG" >&2; die unknown_option "$1" ;;
    esac
    shift
  done
  # Never stop without a message.
  set -E
  trap 'printf "\n%s: %s\n" "${MESSAGES[error]}" "$(msg line_failed "$LINENO")" >&2' ERR
  [ "$(id -u)" -ne 0 ] || die not_root
  select_host /etc/os-release
  if [ -n "$ADD_SERVER" ]; then
    [[ $context = "$CTX" && $ASSUME_YES = no && $START = yes && -z $CONFIG && -s $WORK/servers.env &&
       -s $PKI/operator.token && -s $PKI/ingress-ca.crt ]] || die add_site "$CTX"
    [ -t 0 ] && [ -t 2 ] || die no_terminal
  else
    [ -z "$context" ] || die add_site "$CTX"
    move_old_folders
    (umask 077; mkdir -p "$WORK")
  fi
  # Reject concurrent inventory changes before asking about the next port.
  exec {site_lock}< "$WORK"
  flock -n "$site_lock" || die site_busy
  RUN=$(mktemp -d)
  trap leave EXIT
  # A shell opened before the first installation does not have it, and the questions already look at the cluster.
  export KUBECONFIG=$HOME/.kube/config
  read_settings
  preflight
  if [ -n "$ADD_SERVER" ]; then check_add_site; fi
  # The questions already look at the cluster.
  if [ -e "$KUBECONFIG" ] && sudo test -s "$K3S_KUBECONFIG" && has_context; then renew_kubeconfig; fi
  collect
  if [ -n "$ADD_SERVER" ]; then
    first_game=$SERVER_COUNT
    AUTOSTART=no
    if [ -n "$NODE2_NAME" ]; then node_ready "$NODE2_NAME" || die add_site "$CTX"; fi
  else install_node; fi
  if ! direct; then find_tunnels; fi
  if has_direct; then find_ports; fi
  for ((n = first_game; n <= SERVER_COUNT; n++)); do ask_game "$n"; done
  if [ "$WSL" = no ]; then AUTOSTART=no; fi
  ask AUTOSTART "$(msg ask_autostart)" no
  check_values

  say plan
  acl_plan
  if acl_enabled; then install_astroctl; check_acl_cli; fi
  if [ -n "$NODE2_NAME" ]; then note plan_nodes "$NODE1_NAME" "$NODE2_NAME"; else note plan_node "$NODE1_NAME"; fi
  for ((n = 1; n <= SERVER_COUNT; n++)); do
    show "${SERVERS[n - 1]}: $(setting "$n" IP):$(setting "$n" PORT) → $(setting "$n" ORIGIN)"
    if [ "$(connection "$n")" = router ] && [ -n "$(setting "$n" LAN)" ]; then
      show "UDP $(setting "$n" PORT) → $(setting "$n" LAN):$(setting "$n" PORT)"
    fi
  done
  confirm ask_continue || die cancelled
  choose_api_ips

  if [ -z "$ADD_SERVER" ]; then install_k3s; fi
  check_deployed
  check_placement
  check_acl_site
  if [ -n "$ADD_SERVER" ]; then
    check_add_site
    if ! direct; then check_add_agents; fi
    printf '%s\n' "$ADD_SERVER" > "$WORK/pending-create"
  fi
  # Persist enrollment before writing any new server IDs so a retry cannot treat them as legacy.
  if acl_enabled; then save_acl; fi
  save_servers
  if ! acl_enabled; then install_astroctl; fi
  persist_host
  stage_site
  make_pki "$PKI" "$API_HOST"
  server_certificates "$PKI" "$API_HOST" "${SERVERS[@]}"
  renew_certificates "$PKI" "$API_HOST" "${SERVERS[@]}"
  create_secrets
  restart_services
  if [ -z "$ADD_SERVER" ]; then join_node2; fi
  deploy
  restart_checkers
  login
  if acl_enabled; then verify_acl; fi
  write_agent_files
  if [ -z "$ADD_SERVER" ]; then create_settings; fi
  for ((n = first_game; n <= SERVER_COUNT; n++)); do configure_game "${SERVERS[n - 1]}" "$n"; done
  if [ -n "$ADD_SERVER" ]; then rm -f "$WORK/pending-create"; fi
  if [ "$START" = yes ]; then start_games "${SERVERS[@]:first_game-1}"; fi
  autostart
  summary
  FINISHED=yes
}

# Keep this last, so a download cut short runs nothing. Piped to bash, BASH_SOURCE is unset.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then main "$@"; fi
