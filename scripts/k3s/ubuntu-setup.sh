#!/usr/bin/env bash
# Install K3s, astroctl, Playit and the Astroneer game servers on Ubuntu in one run.
# Runs inside Ubuntu, either installed directly or as a WSL 2 distribution.
# Usage: bash ubuntu-setup.sh [--config FILE] [--yes] [--no-start] | --help
#    or: curl -fsSL URL | bash -s -- [options]
# Guide: https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md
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
ASTROCTL_VERSION='0.4.0'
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
KEYS=(PLAYIT_KEY_1 PLAYIT_KEY_2 API_HOST NODE2_DISTRO AUTOSTART SERVER_COUNT FACTORY_ID SECOND_ID
  FACTORY_IP FACTORY_PORT FACTORY_ORIGIN FACTORY_NAME FACTORY_PASSWORD FACTORY_OWNER FACTORY_MAX_PLAYERS
  SECOND_IP SECOND_PORT SECOND_ORIGIN SECOND_NAME SECOND_PASSWORD SECOND_OWNER SECOND_MAX_PLAYERS)
ASSUME_YES=no
START=yes
CONFIG=
SERVERS=()

# ---------------------------------------------------------------- messages

# One block per language with the same keys. {1}, {2}, ... are replaced with values.

usage_en() {
  cat <<'TEXT'
Usage: bash ubuntu-setup.sh [options]
       curl -fsSL <address>/ubuntu-setup.sh | bash -s -- [options]

  --config FILE  settings file with KEY=value lines. You are asked for missing values.
  --yes          skip the questions. The installer stops if a required value is missing.
  --no-start     deploy everything but do not start the games.
  --help         show this help

Language
  Set ASTROCTL_LANG to en, ko or ja. Without it, the installer follows your locale.
  curl -fsSL <address>/ubuntu-setup.sh | ASTROCTL_LANG=ja bash

Setting keys
  PLAYIT_KEY_1          key of the first Playit agent (required)
  PLAYIT_KEY_2          key of the second agent, which runs on node 2
  NODE2_DISTRO          WSL distribution to use as node 2 (WSL only)
  API_HOST              host name of the management API (default astro.example.test)
  SERVER_COUNT          number of game servers, 1 or 2 (default 1)
  FACTORY_ID, SECOND_ID management IDs of the servers (default factory and second)
  FACTORY_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   settings of the first game server
  SECOND_NAME,  _PASSWORD, _OWNER, _MAX_PLAYERS   settings of the second game server
  FACTORY_IP, _PORT, _ORIGIN, SECOND_IP, _PORT, _ORIGIN
                        tunnel addresses. Looked up from Playit when empty.
  AUTOSTART             yes starts the distributions when you sign in to Windows. (WSL only)
TEXT
}

messages_en() {
  MESSAGES=(
    [error]='Error'
    [line_failed]='The command on line {1} failed. Fix the problem and run the same command again.'
    [unknown_option]='Unknown option: {1}'
    [config_argument]='--config needs a file.'
    [config_missing]='The settings file does not exist: {1}'
    [config_line]='The settings file has a line that is not KEY=value.'
    [config_key]='The settings file has an unknown key: {1}'
    [no_terminal]='There is no terminal. Use --config together with --yes.'

    [ask_key_1]='Key of the first Playit agent'
    [ask_key_2]='Key of the second Playit agent'
    [ask_node2]='WSL distribution to use as node 2 (press Enter for none)'
    [ask_host]='Host name of the management API'
    [ask_count]='How many game servers do you want to install? (1-2)'
    [ask_id_1]='Management ID of server 1, used in commands such as astroctl start (a-z, 0-9 and hyphens)'
    [ask_id_2]='Management ID of server 2'
    [ask_name]='{1}: server name shown in the game (ASCII characters only)'
    [ask_password]='{1}: password to join (press Enter for none)'
    [ask_owner]='{1}: Steam display name of the owner (press Enter for none)'
    [ask_players]='{1}: maximum number of players (1-8)'
    [ask_autostart]='Start automatically when you sign in to Windows? (yes/no)'
    [ask_continue]='Continue?'
    [cancelled]='Cancelled.'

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
    [ports_equal]='Both servers have the same port.'
    [count_format]='SERVER_COUNT must be 1 or 2.'
    [id_format]='The management ID {1} cannot be used. Use 1-15 lowercase letters, digits or single hyphens and start with a letter.'
    [ids_equal]='Both servers have the same management ID.'

    [tunnel_lookup]='Could not look up the tunnels from Playit. Check the key and the internet connection.'
    [tunnel_port]='Tunnel {1}: change the Local port ({2}) to the public port ({3}).'
    [tunnel_ip]='Tunnel {1}: change the Local IP ({2}) to an unused address in 10.43.0.0/16.'
    [tunnel_host]='Could not find the public address of {1}.'
    [first_no_tunnel]='The first agent has no UDP tunnel. See how to prepare the Playit tunnels in the manual.'
    [tunnel_count]='{1} game servers need {1} UDP ports, but Playit has {2}. Set Port count to 2 on one UDP tunnel or add another UDP tunnel.'

    [check]='Checking this computer'
    [not_root]='Run this as a regular user, not as root.'
    [wsl_systemd]='Set systemd=true under [boot] in /etc/wsl.conf and restart the distribution.'
    [no_systemd]='Ubuntu must be booted with systemd.'
    [x86_only]='Only x86_64 is supported.'
    [ubuntu_only]='Run this on Ubuntu.'
    [other_cluster]='{1} has the settings of another cluster. Move the file and run this again.'
    [is_agent]='This Ubuntu is a node of another cluster. Run this on node 1.'
    [packages]='Installing required packages'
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

    [stage]='Preparing deployment files'
    [stage_failed]='Could not prepare the site files. This installer cannot change the public address or Local IP of {1} after the first installation.'
    [image_left]='An image was not replaced.'
    [rendered]='Resources rendered: {1}'
    [pki]='Creating certificates and tokens'
    [secrets]='Creating namespaces, initial state and Secrets'
    [secret_kept]='Kept: {1}'

    [node2_wsl]='NODE2_DISTRO works only on WSL.'
    [node2_interop]='wsl.exe was not found. Enable WSL interop and run this again.'
    [node2_unreachable]='Could not open the distribution {1}.'
    [node2_same_host]='Both distributions have the same host name. Change one of them in /etc/wsl.conf.'
    [node2_systemd]='systemd is off in {1}.'
    [node2_server]='{1} has a K3s server. Back it up, remove it there with k3s-uninstall.sh, restart WSL with wsl.exe --shutdown and run this again.'
    [node2_ready]='Node 2 is already ready: {1}'
    [node2_join]='Joining node 2: {1}'

    [cluster_lookup]='Could not read the state of the cluster. Nothing was deployed. Run this again.'
    [world_left]='The existing server {1} is missing from your answers. Enter the same number of servers and management IDs as in the first installation.'
    [node2_missing]='This cluster has a second node. Enter NODE2_DISTRO and PLAYIT_KEY_2.'
    [first_moved]='The address of the running {1} server differs from its tunnel ({2}). This installer cannot change the address of {1}.'
    [server_moved]='The address of the running {1} server differs from its tunnel ({2}). Stop it with astroctl stop {1} --wait and run this again.'
    [deploy]='Deploying'
    [running_kept]='Running game servers are left as they are: {1}'
    [games_changed]='The state of the game servers changed during the check. Run this again.'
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
    [not_started]='game not started'
    [manage]='Manage: astroctl status {1} (in a new terminal)'
    [pki_note]='Certificates and tokens: {1} (back them up and never share them)'
    [wsl_closes]='The servers stop when you close every WSL window. To start them automatically, run this again and answer yes to the question about automatic start.'
  )
}

usage_ko() {
  cat <<'TEXT'
사용법: bash ubuntu-setup.sh [옵션]
        curl -fsSL <주소>/ubuntu-setup.sh | bash -s -- [옵션]

  --config FILE  KEY=값 형식의 설정 파일. 없는 값은 물어봅니다.
  --yes          확인 질문을 건너뜁니다. 필요한 값이 없으면 중단합니다.
  --no-start     배포까지만 하고 게임은 켜지 않습니다.
  --help         이 도움말

언어
  ASTROCTL_LANG에 en, ko, ja 중 하나를 지정합니다. 없으면 로캘을 따릅니다.
  curl -fsSL <주소>/ubuntu-setup.sh | ASTROCTL_LANG=ko bash

설정 키
  PLAYIT_KEY_1          첫 번째 Playit 에이전트 키 (필수)
  PLAYIT_KEY_2          노드 2에서 실행할 두 번째 에이전트 키
  NODE2_DISTRO          노드 2로 쓸 WSL 배포판 이름 (WSL 전용)
  API_HOST              관리 API 호스트 이름 (기본 astro.example.test)
  SERVER_COUNT          게임 서버 수, 1 또는 2 (기본 1)
  FACTORY_ID, SECOND_ID 서버의 관리용 ID (기본 factory와 second)
  FACTORY_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   첫 번째 게임 서버 설정
  SECOND_NAME,  _PASSWORD, _OWNER, _MAX_PLAYERS   두 번째 게임 서버 설정
  FACTORY_IP, _PORT, _ORIGIN, SECOND_IP, _PORT, _ORIGIN
                        터널 주소. 비워 두면 Playit에서 조회합니다.
  AUTOSTART             yes이면 Windows 로그인 때 배포판을 자동으로 켭니다. (WSL 전용)
TEXT
}

messages_ko() {
  MESSAGES=(
    [error]='오류'
    [line_failed]='{1}번째 줄의 명령이 실패했습니다. 고친 뒤 같은 명령을 다시 실행하세요.'
    [unknown_option]='알 수 없는 옵션: {1}'
    [config_argument]='--config에 파일이 필요합니다.'
    [config_missing]='설정 파일이 없습니다: {1}'
    [config_line]='설정 파일에 KEY=값 형식이 아닌 줄이 있습니다.'
    [config_key]='설정 파일에 알 수 없는 키가 있습니다: {1}'
    [no_terminal]='터미널이 없습니다. --config와 --yes를 함께 쓰세요.'

    [ask_key_1]='첫 번째 Playit 에이전트 키'
    [ask_key_2]='두 번째 Playit 에이전트 키'
    [ask_node2]='노드 2로 쓸 WSL 배포판 이름(없으면 Enter)'
    [ask_host]='관리 API 호스트 이름'
    [ask_count]='게임 서버를 몇 대 설치할까요? (1-2)'
    [ask_id_1]='첫 번째 서버의 관리용 ID. astroctl start 같은 명령에 씁니다. (a-z, 0-9, 하이픈)'
    [ask_id_2]='두 번째 서버의 관리용 ID'
    [ask_name]='{1}: 게임에 표시할 서버 이름(영문)'
    [ask_password]='{1} 접속 암호(없으면 Enter)'
    [ask_owner]='{1} 소유자의 Steam 표시 이름(없으면 Enter)'
    [ask_players]='{1} 최대 인원(1-8)'
    [ask_autostart]='Windows 로그인 때 자동으로 켤까요? (yes/no)'
    [ask_continue]='계속할까요?'
    [cancelled]='취소했습니다.'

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
    [ports_equal]='두 서버의 포트가 같습니다.'
    [count_format]='SERVER_COUNT는 1 또는 2여야 합니다.'
    [id_format]='관리용 ID {1} 은 쓸 수 없습니다. 영문 소문자로 시작하고 소문자, 숫자, 하이픈으로 1-15자를 입력하세요. 하이픈은 연달아 쓰거나 끝에 쓸 수 없습니다.'
    [ids_equal]='두 서버의 관리용 ID가 같습니다.'

    [tunnel_lookup]='Playit에서 터널을 조회하지 못했습니다. 키와 인터넷 연결을 확인하세요.'
    [tunnel_port]='{1} 터널의 Local port({2})를 공개 포트({3})와 같게 바꾸세요.'
    [tunnel_ip]='{1} 터널의 Local IP({2})를 10.43.0.0/16의 비어 있는 주소로 바꾸세요.'
    [tunnel_host]='{1} 의 공인 주소를 찾지 못했습니다.'
    [first_no_tunnel]='첫 번째 에이전트에 UDP 터널이 없습니다. 매뉴얼의 Playit 터널 준비 단계를 확인하세요.'
    [tunnel_count]='게임 서버 {1}대에는 UDP 포트 {1}개가 필요하지만 Playit에는 {2}개 있습니다. UDP 터널 하나의 Port count를 2로 하거나 UDP 터널을 추가하세요.'

    [check]='환경 확인'
    [not_root]='root가 아닌 일반 사용자로 실행하세요.'
    [wsl_systemd]='/etc/wsl.conf에 [boot] systemd=true를 설정하고 배포판을 다시 시작하세요.'
    [no_systemd]='systemd로 부팅한 Ubuntu가 필요합니다.'
    [x86_only]='x86_64만 지원합니다.'
    [ubuntu_only]='Ubuntu에서 실행하세요.'
    [other_cluster]='{1} 에 다른 클러스터 설정이 있습니다. 옮긴 뒤 다시 실행하세요.'
    [is_agent]='이 Ubuntu는 다른 클러스터의 노드입니다. 노드 1에서 실행하세요.'
    [packages]='필요한 패키지 설치'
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

    [stage]='배포 파일 준비'
    [stage_failed]='사이트 파일을 준비하지 못했습니다. {1} 서버의 공인 주소나 Local IP를 처음 설치한 뒤에 바꾸는 것은 이 스크립트가 지원하지 않습니다.'
    [image_left]='교체되지 않은 이미지가 있습니다.'
    [rendered]='렌더링 완료: {1}개 리소스'
    [pki]='인증서와 토큰 생성'
    [secrets]='네임스페이스, 초기 상태와 Secret 등록'
    [secret_kept]='유지: {1}'

    [node2_wsl]='NODE2_DISTRO는 WSL에서만 쓸 수 있습니다.'
    [node2_interop]='wsl.exe를 찾을 수 없습니다. WSL interop을 켜고 다시 실행하세요.'
    [node2_unreachable]='배포판 {1} 에 접속하지 못했습니다.'
    [node2_same_host]='두 배포판의 호스트 이름이 같습니다. 하나를 /etc/wsl.conf에서 바꾸세요.'
    [node2_systemd]='{1} 에서 systemd가 꺼져 있습니다.'
    [node2_server]='{1} 에 K3s 서버가 있습니다. 백업한 뒤 그곳에서 k3s-uninstall.sh로 제거하고, wsl.exe --shutdown으로 WSL을 재시작한 다음 다시 실행하세요.'
    [node2_ready]='노드 2가 이미 준비돼 있습니다: {1}'
    [node2_join]='노드 2 참여: {1}'

    [cluster_lookup]='클러스터 상태를 조회하지 못했습니다. 아무것도 배포하지 않았습니다. 다시 실행하세요.'
    [world_left]='이미 설치한 {1} 서버가 입력에서 빠졌습니다. 처음 설치할 때와 같은 서버 수와 관리용 ID를 입력하세요.'
    [node2_missing]='노드 2가 연결된 클러스터입니다. NODE2_DISTRO와 PLAYIT_KEY_2를 입력하세요.'
    [first_moved]='실행 중인 {1} 서버의 주소가 터널({2})과 다릅니다. {1} 서버의 주소 변경은 이 스크립트가 지원하지 않습니다.'
    [server_moved]='실행 중인 {1} 서버의 주소가 터널({2})과 다릅니다. astroctl stop {1} --wait 로 중지한 뒤 다시 실행하세요.'
    [deploy]='배포'
    [running_kept]='실행 중인 게임 서버는 그대로 둡니다: {1}'
    [games_changed]='확인하는 동안 게임 서버 상태가 바뀌었습니다. 다시 실행하세요.'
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
    [not_started]='게임 시작 안 함'
    [manage]='관리: astroctl status {1} (새 터미널에서 실행)'
    [pki_note]='인증서와 토큰: {1} (백업하고 공유하지 마세요)'
    [wsl_closes]='WSL 창을 모두 닫으면 서버가 꺼집니다. 자동으로 켜려면 다시 실행해 자동 시작 질문에 yes로 답하세요.'
  )
}

usage_ja() {
  cat <<'TEXT'
使い方: bash ubuntu-setup.sh [オプション]
        curl -fsSL <アドレス>/ubuntu-setup.sh | bash -s -- [オプション]

  --config FILE  KEY=値 形式の設定ファイル。足りない値は質問します。
  --yes          質問を省略します。必要な値がない場合は中止します。
  --no-start     デプロイまで行い、ゲームは起動しません。
  --help         このヘルプを表示

言語
  ASTROCTL_LANG に en、ko、ja のいずれかを指定します。未指定ならロケールに従います。
  curl -fsSL <アドレス>/ubuntu-setup.sh | ASTROCTL_LANG=ja bash

設定キー
  PLAYIT_KEY_1          1 つ目の Playit エージェントのキー (必須)
  PLAYIT_KEY_2          ノード 2 で実行する 2 つ目のエージェントのキー
  NODE2_DISTRO          ノード 2 にする WSL ディストリビューション名 (WSL 専用)
  API_HOST              管理 API のホスト名 (既定値 astro.example.test)
  SERVER_COUNT          ゲームサーバーの台数、1 または 2 (既定値 1)
  FACTORY_ID, SECOND_ID サーバーの管理用 ID (既定値 factory と second)
  FACTORY_NAME, _PASSWORD, _OWNER, _MAX_PLAYERS   1 台目のゲームサーバーの設定
  SECOND_NAME,  _PASSWORD, _OWNER, _MAX_PLAYERS   2 台目のゲームサーバーの設定
  FACTORY_IP, _PORT, _ORIGIN, SECOND_IP, _PORT, _ORIGIN
                        トンネルのアドレス。空の場合は Playit から取得します。
  AUTOSTART             yes なら Windows へのサインイン時に自動で起動します。(WSL 専用)
TEXT
}

messages_ja() {
  MESSAGES=(
    [error]='エラー'
    [line_failed]='{1} 行目のコマンドが失敗しました。問題を解決してから、同じコマンドをもう一度実行してください。'
    [unknown_option]='不明なオプション: {1}'
    [config_argument]='--config にはファイルが必要です。'
    [config_missing]='設定ファイルがありません: {1}'
    [config_line]='設定ファイルに KEY=値 形式ではない行があります。'
    [config_key]='設定ファイルに不明なキーがあります: {1}'
    [no_terminal]='ターミナルがありません。--config と --yes を一緒に使用してください。'

    [ask_key_1]='1 つ目の Playit エージェントのキー'
    [ask_key_2]='2 つ目の Playit エージェントのキー'
    [ask_node2]='ノード 2 にする WSL ディストリビューション名 (なければ Enter)'
    [ask_host]='管理 API のホスト名'
    [ask_count]='ゲームサーバーを何台インストールしますか? (1-2)'
    [ask_id_1]='1 台目のサーバーの管理用 ID。astroctl start などのコマンドで使います (a-z、0-9、ハイフン)'
    [ask_id_2]='2 台目のサーバーの管理用 ID'
    [ask_name]='{1}: ゲームに表示するサーバー名 (半角英数字と記号)'
    [ask_password]='{1} の参加パスワード (なければ Enter)'
    [ask_owner]='{1} の所有者の Steam 表示名 (なければ Enter)'
    [ask_players]='{1} の最大人数 (1-8)'
    [ask_autostart]='Windows へのサインイン時に自動で起動しますか? (yes/no)'
    [ask_continue]='続行しますか?'
    [cancelled]='キャンセルしました。'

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
    [ports_equal]='2 台のサーバーのポートが同じです。'
    [count_format]='SERVER_COUNT には 1 または 2 を指定してください。'
    [id_format]='管理用 ID {1} は使えません。英小文字で始め、英小文字、数字、ハイフンで 1-15 文字にしてください。ハイフンは連続して使ったり末尾に置いたりできません。'
    [ids_equal]='2 台のサーバーの管理用 ID が同じです。'

    [tunnel_lookup]='Playit からトンネルを取得できませんでした。キーとインターネット接続を確認してください。'
    [tunnel_port]='トンネル {1} の Local port ({2}) を公開ポート ({3}) と同じ値に変更してください。'
    [tunnel_ip]='トンネル {1} の Local IP ({2}) を 10.43.0.0/16 の未使用のアドレスに変更してください。'
    [tunnel_host]='{1} の公開アドレスが見つかりませんでした。'
    [first_no_tunnel]='1 つ目のエージェントに UDP トンネルがありません。マニュアルの Playit トンネルの準備手順を確認してください。'
    [tunnel_count]='ゲームサーバー {1} 台には UDP ポートが {1} 個必要ですが、Playit には {2} 個しかありません。UDP トンネル 1 つの Port count を 2 にするか、UDP トンネルを追加してください。'

    [check]='環境の確認'
    [not_root]='root ではなく一般ユーザーで実行してください。'
    [wsl_systemd]='/etc/wsl.conf の [boot] に systemd=true を設定し、ディストリビューションを再起動してください。'
    [no_systemd]='systemd で起動した Ubuntu が必要です。'
    [x86_only]='x86_64 のみ対応しています。'
    [ubuntu_only]='Ubuntu で実行してください。'
    [other_cluster]='{1} に別のクラスターの設定があります。ファイルを移動してから、もう一度実行してください。'
    [is_agent]='この Ubuntu は別のクラスターのノードです。ノード 1 で実行してください。'
    [packages]='必要なパッケージのインストール'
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

    [stage]='デプロイファイルの準備'
    [stage_failed]='サイトのファイルを準備できませんでした。初回インストール後に {1} の公開アドレスや Local IP を変更することは、このスクリプトではできません。'
    [image_left]='置き換えられていないイメージがあります。'
    [rendered]='レンダリング完了: リソース {1} 個'
    [pki]='証明書とトークンの作成'
    [secrets]='Namespace、初期状態、Secret の登録'
    [secret_kept]='維持: {1}'

    [node2_wsl]='NODE2_DISTRO は WSL でのみ使用できます。'
    [node2_interop]='wsl.exe が見つかりません。WSL interop を有効にして、もう一度実行してください。'
    [node2_unreachable]='ディストリビューション {1} に接続できませんでした。'
    [node2_same_host]='2 つのディストリビューションのホスト名が同じです。どちらかを /etc/wsl.conf で変更してください。'
    [node2_systemd]='{1} で systemd が無効になっています。'
    [node2_server]='{1} に K3s サーバーがあります。バックアップしてから、そこで k3s-uninstall.sh を実行して削除し、wsl.exe --shutdown で WSL を再起動して、もう一度実行してください。'
    [node2_ready]='ノード 2 は既に準備ができています: {1}'
    [node2_join]='ノード 2 の参加: {1}'

    [cluster_lookup]='クラスターの状態を取得できませんでした。何もデプロイしていません。もう一度実行してください。'
    [world_left]='インストール済みのサーバー {1} が入力にありません。初回と同じ台数と管理用 ID を入力してください。'
    [node2_missing]='このクラスターにはノード 2 が接続されています。NODE2_DISTRO と PLAYIT_KEY_2 を入力してください。'
    [first_moved]='実行中の {1} サーバーのアドレスがトンネル ({2}) と異なります。このスクリプトでは {1} のアドレスを変更できません。'
    [server_moved]='実行中の {1} サーバーのアドレスがトンネル ({2}) と異なります。astroctl stop {1} --wait で停止してから、もう一度実行してください。'
    [deploy]='デプロイ'
    [running_kept]='実行中のゲームサーバーはそのままにします: {1}'
    [games_changed]='確認中にゲームサーバーの状態が変わりました。もう一度実行してください。'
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
    [not_started]='ゲームは起動していません'
    [manage]='管理: astroctl status {1} (新しいターミナルで実行)'
    [pki_note]='証明書とトークン: {1} (バックアップし、共有しないでください)'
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
die() { printf '\n%s: %s\n' "${MESSAGES[error]}" "$(msg "$@")" >&2; exit 1; }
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
    if [[ " ${KEYS[*]} " == *" $key "* ]]; then printf -v "$key" %s "$value"
    elif [[ $key != *.* ]]; then die config_key "$key"; fi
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
  read -rp "$(msg "$1") [y/N]: " answer </dev/tty
  [[ $answer =~ ^[Yy]$ ]]
}

valid_key() { [[ $1 =~ ^[0-9a-f]{64}$ ]]; }
valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }
valid_ip() { [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

# The ID becomes a port name (15 characters) and unquoted YAML, and must not match a name in use.
valid_id() {
  [[ $1 =~ ^[a-z]([a-z0-9-]*[a-z0-9])?$ ]] && [ ${#1} -le 15 ] && [[ $1 != *--* ]] &&
    [[ ! $1 =~ ^(servers|game|unused-server|true|false|yes|no|on|off|null|y|n)$ ]]
}

prefix_of() { if [ "$1" = "$FACTORY_ID" ]; then echo FACTORY; else echo SECOND; fi; }

saved() { sed -n "s/^$1=//p" "$WORK/servers.env" 2>/dev/null || true; }

# Offer the answers of the last run. Earlier installers kept none and always used the default IDs.
ask_servers() {
  local count
  count=$(saved SERVER_COUNT)
  if [ -z "$count" ]; then
    count=1
    if [ -n "${SECOND_ID:-}${SECOND_NAME:-}${SECOND_IP:-}" ] ||
      { command -v kubectl && k -n astro-servers get pvc saved-second-0; } >/dev/null 2>&1; then count=2; fi
  fi
  ask SERVER_COUNT "$(msg ask_count)" "$count"
  [[ $SERVER_COUNT =~ ^[12]$ ]] || die count_format
  count=$(saved FACTORY_ID); ask FACTORY_ID "$(msg ask_id_1)" "${count:-factory}"
  valid_id "$FACTORY_ID" || die id_format "$FACTORY_ID"
  SERVERS=("$FACTORY_ID")
  if [ "$SERVER_COUNT" = 1 ]; then SECOND_ID=unused-server SECOND_IP=; return; fi
  count=$(saved SECOND_ID); ask SECOND_ID "$(msg ask_id_2)" "${count:-second}"
  valid_id "$SECOND_ID" || die id_format "$SECOND_ID"
  [ "$SECOND_ID" != "$FACTORY_ID" ] || die ids_equal
  SERVERS+=("$SECOND_ID")
}

save_servers() {
  {
    echo "SERVER_COUNT=$SERVER_COUNT"; echo "FACTORY_ID=$FACTORY_ID"
    if [ "$SERVER_COUNT" = 2 ]; then echo "SECOND_ID=$SECOND_ID"; fi
  } > "$WORK/servers.env"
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

use_tunnel() {  # PREFIX "domain port local_ip local_port"
  local host port origin local_port ip
  read -r host port origin local_port <<< "$2"
  [ "$port" = "$local_port" ] || die tunnel_port "$host" "$local_port" "$port"
  [[ $origin == 10.43.* ]] || die tunnel_ip "$host" "$origin"
  ip=$(getent ahostsv4 "$host" | awk 'NR==1{print $1}' || true)
  [ -n "$ip" ] || die tunnel_host "$host"
  printf -v "$1_IP" %s "$ip"; printf -v "$1_PORT" %s "$port"; printf -v "$1_ORIGIN" %s "$origin"
}

# Take the first listed port that the other server does not use.
pick_port() {  # PREFIX used-port "domain port local_ip local_port"...
  local prefix=$1 used=$2 entry port; shift 2
  for entry in "$@"; do
    read -r _ port _ <<< "$entry"
    [ "$port" != "$used" ] || continue
    use_tunnel "$prefix" "$entry"
    return
  done
  return 1
}

find_tunnels() {
  local out first=() second=()
  if [ -z "${FACTORY_IP:-}" ] || { [ "$SERVER_COUNT" = 2 ] && [ -z "${SECOND_IP:-}" ]; }; then
    out=$(list_tunnels "$PLAYIT_KEY_1") || die tunnel_lookup
    if [ -n "$out" ]; then mapfile -t first <<< "$out"; fi
  fi
  if [ -z "${FACTORY_IP:-}" ]; then
    pick_port FACTORY "${SECOND_PORT:-}" "${first[@]}" || die first_no_tunnel
  fi
  if [ "$SERVER_COUNT" = 2 ] && [ -z "${SECOND_IP:-}" ]; then
    if [ -n "${PLAYIT_KEY_2:-}" ]; then
      out=$(list_tunnels "$PLAYIT_KEY_2") || die tunnel_lookup
      if [ -n "$out" ]; then mapfile -t second <<< "$out"; fi
    fi
    pick_port SECOND "$FACTORY_PORT" "${second[@]}" "${first[@]}" || die tunnel_count "$SERVER_COUNT" "1"
  fi
}

check_values() {
  local p v
  valid_key "$PLAYIT_KEY_1" || die key_1_format
  [ -z "${PLAYIT_KEY_2:-}" ] || valid_key "$PLAYIT_KEY_2" || die key_2_format
  [ "${PLAYIT_KEY_2:-}" != "$PLAYIT_KEY_1" ] || die keys_equal
  [ -z "${NODE2_DISTRO:-}" ] || [ -n "${PLAYIT_KEY_2:-}" ] || die node2_needs_key
  [ -z "${PLAYIT_KEY_2:-}" ] || [ -n "${NODE2_DISTRO:-}" ] || die key_needs_node2
  [[ $API_HOST =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die host_format
  for p in FACTORY SECOND; do
    v=${p}_IP; [ -n "${!v:-}" ] || continue
    valid_ip "${!v}" || die value_invalid "$v"
    v=${p}_PORT; valid_port "${!v:-}" || die value_invalid "$v"
    v=${p}_ORIGIN; [[ ${!v:-} == 10.43.* ]] && valid_ip "${!v}" || die origin_range "$v"
    v=${p}_MAX_PLAYERS; [[ ${!v:-8} =~ ^[1-8]$ ]] || die players_range "$v"
    for v in "${p}_NAME" "${p}_PASSWORD" "${p}_OWNER"; do
      [[ ${!v:-} =~ ^[\ -~]*$ ]] || die ascii_only "$v"
    done
  done
  [ -z "${SECOND_IP:-}" ] || [ "$SECOND_PORT" != "$FACTORY_PORT" ] || die ports_equal
}

ask_game() {  # PREFIX label
  ask "$1_NAME" "$(msg ask_name "$2")" "Astroneer $2"
  ask "$1_PASSWORD" "$(msg ask_password "$2")" '' secret
  ask "$1_OWNER" "$(msg ask_owner "$2")" ''
  ask "$1_MAX_PLAYERS" "$(msg ask_players "$2")" 8
}

# ---------------------------------------------------------------- host

preflight() {
  local port tool missing=no
  say check
  [ "$(id -u)" -ne 0 ] || die not_root
  if [ "$(ps -p 1 -o comm=)" != systemd ]; then
    [ "$WSL" = no ] || die wsl_systemd
    die no_systemd
  fi
  [ "$(uname -m)" = x86_64 ] || die x86_only
  grep -q 'ID=ubuntu' /etc/os-release || die ubuntu_only
  if [ -e "$HOME/.kube/config" ] && ! grep -qE "name: $CTX\$" "$HOME/.kube/config"; then
    die other_cluster "$HOME/.kube/config"
  fi
  [ ! -e /etc/systemd/system/k3s-agent.service ] || die is_agent
  sudo -v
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
  fi
  if command -v ufw >/dev/null && sudo ufw status | grep -q '^Status: active' &&
    ! sudo ufw status | grep -q '10\.42\.0\.0/16'; then
    die ufw_blocks
  fi
}

install_node() {
  local base file
  # astroctl needs Node.js 22.14 or later.
  if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 14) ? 0 : 1)' 2>/dev/null; then
    say install 'Node.js 24'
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
  if ! command -v k3s >/dev/null; then
    say install "K3s $K3S_VERSION"
    curl -fsSL https://get.k3s.io -o "$WORK/k3s-install.sh"
    sudo env INSTALL_K3S_VERSION="$K3S_VERSION" sh "$WORK/k3s-install.sh" server
  elif [ "$restart" = yes ]; then
    say k3s_restart
    sudo systemctl restart k3s
  else
    sudo systemctl start k3s
  fi
  sync_kubeconfig
  grep -q 'KUBECONFIG=' "$HOME/.bashrc" || echo 'export KUBECONFIG=~/.kube/config' >> "$HOME/.bashrc"
  note wait_nodes
  wait_for 180 "$(msg node_1)" node_ready "$NODE1_NAME"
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
    [ "$(kubectl config get-contexts -o name | wc -l)" -le 1 ] || die old_context "$KUBECONFIG" "$CTX"
    backup=$KUBECONFIG.$(date +%Y%m%d-%H%M%S).bak
    mv "$KUBECONFIG" "$backup"; note kubeconfig_kept "$backup"
  fi
  sudo cat /etc/rancher/k3s/k3s.yaml | (umask 077; cat > "$KUBECONFIG")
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

# Remove the second server from the API, the registry and the workloads.
one_overlay() {  # overlays-dir
  local dir=$1/site-one
  (umask 077; mkdir -p "$dir")
  node - "$1" <<'EOF'
const fs = require('fs')
const base = process.argv[2]
const read = (file) => JSON.parse(fs.readFileSync(base + file, 'utf8'))
const write = (file, data) => fs.writeFileSync(base + '/site-one/' + file, JSON.stringify(data, null, 2) + '\n')
const registry = read('/site/registry.json'), config = read('/single-node-lifecycle/config.json')
registry.servers = registry.servers.filter((s) => s.server_id !== 'second')
config.servers = config.servers.filter((s) => s.id !== 'second')
for (const caller of config.callers) delete caller.permissions.second
write('registry.json', registry)
write('config.json', config)
EOF
  cat > "$dir/kustomization.yaml" <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [../site]
configMapGenerator:
  - {name: astro-router-registry, namespace: astro-router, behavior: merge, files: [registry.json]}
  - {name: astro-api-config, namespace: astro-router, behavior: merge, files: [config.json]}
patches:
  - patch: |-
      $patch: delete
      apiVersion: apps/v1
      kind: StatefulSet
      metadata: {name: second, namespace: astro-servers}
EOF
  local service
  for service in second-pods:astro-servers second-game:astro-servers second-checker:astro-servers second-relay:astro-router; do
    cat >> "$dir/kustomization.yaml" <<EOF
  - patch: |-
      \$patch: delete
      apiVersion: v1
      kind: Service
      metadata: {name: ${service%:*}, namespace: ${service#*:}}
EOF
  done
}

# The templates call the servers factory and second. Replace both at once, so IDs may be swapped.
rename_servers() {  # rendered-file
  node - "$1" "$FACTORY_ID" "$SECOND_ID" <<'EOF'
const fs = require('fs')
const [file, factory, second] = process.argv.slice(2)
const text = fs.readFileSync(file, 'utf8')
fs.writeFileSync(file, text.replace(/\b(factory|second)\b/g, (name) => (name === 'factory' ? factory : second)))
EOF
}

second_overlay() {  # overlays-dir ip port origin factory-origin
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
  # Ports of one tunnel share a Local IP, so one Service has to serve both.
  if [ "$4" = "$5" ]; then
    sed -i '/^  - target: {kind: Service, name: second-relay,/,/clusterIP/d' "$dir/kustomization.yaml"
    cat >> "$dir/kustomization.yaml" <<EOF
  - target: {kind: Service, name: factory-relay, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/ports/-, value: {name: second, port: $3, protocol: UDP, targetPort: second}}
  - patch: |-
      \$patch: delete
      apiVersion: v1
      kind: Service
      metadata: {name: second-relay, namespace: astro-router}
EOF
  fi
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
  local resources
  say stage
  astroctl cluster install --home "$SITE_HOME" --ingress playit --public-ip "$FACTORY_IP" \
    --public-port "$FACTORY_PORT" --origin-ip "$FACTORY_ORIGIN" >/dev/null ||
    die stage_failed "$FACTORY_ID"
  local overlays=$SITE_HOME/cluster/deploy/k3s/overlays base=site-one
  # Earlier manual steps may have appended image pins to the site itself.
  if [ -n "${SECOND_IP:-}" ]; then
    second_overlay "$overlays" "$SECOND_IP" "$SECOND_PORT" "$SECOND_ORIGIN" "$FACTORY_ORIGIN"
    base=site-two
  else one_overlay "$overlays"; fi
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
  rename_servers "$WORK/site.yaml"
  if grep -qE 'image: .*:local' "$WORK/site.yaml"; then die image_left; fi
  resources=$(grep -c '^kind:' "$WORK/site.yaml")
  note rendered "$resources"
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

make_pki() {  # output-dir hostname
  local name
  [ -e "$1" ] && return
  say pki
  mkdir -p "$1.tmp"
  (
    umask 077; cd "$1.tmp"
    ca() {
      openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 -days 825 \
        -subj "/CN=astro-$1" -keyout "$1.key" -out "$1.crt" \
        -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
        -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
    }
    for name in checker-server-ca control-server-ca ingress-ca \
                health-client-ca management-client-ca control-client-ca; do ca "$name"; done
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

# A server added later gets its certificate from the existing authority.
server_certificates() {  # pki-dir ids...
  local pki=$1 id; shift
  for id in "$@"; do
    if [ -s "$pki/$id-checker.key" ] && [ -s "$pki/$id-checker.crt" ]; then continue; fi
    (umask 077; cd "$pki"; leaf "$id-checker" checker-server-ca serverAuth "$id-checker.astro-servers.svc")
  done
}

secret() {  # namespace name args...
  local ns=$1 name=$2; shift 2
  if k -n "$ns" get secret "$name" >/dev/null 2>&1; then note secret_kept "$ns/$name"
  else k -n "$ns" create secret generic "$name" "$@"; fi
}

create_secrets() {
  local s
  say secrets
  k apply -f "$SITE_HOME/cluster/deploy/k3s/base/namespaces.yaml"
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

# Runs as root inside the second distribution. Variables, also the translated errors, come from the caller.
node2_script() {
  cat <<'EOF'
set -eu
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[ "$(ps -p 1 -o comm=)" = systemd ] || { echo "$NO_SYSTEMD" >&2; exit 1; }
[ ! -e /etc/systemd/system/k3s.service ] || { echo "$HAS_SERVER" >&2; exit 1; }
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

# The join token travels over stdin and stays out of process arguments.
node2_input() {
  printf 'K3S_VERSION=%q\nJOIN_TOKEN=%q\n' "$K3S_VERSION" "$(sudo cat /var/lib/rancher/k3s/server/node-token)"
  printf 'NO_SYSTEMD=%q\nHAS_SERVER=%q\n' "$(msg node2_systemd "$NODE2_DISTRO")" "$(msg node2_server "$NODE2_DISTRO")"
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
  if in_node2 test -e /etc/systemd/system/k3s.service </dev/null; then
    die node2_server "$NODE2_DISTRO"
  fi
}

join_node2() {
  [ -n "${NODE2_DISTRO:-}" ] || return 0
  if node_ready "$NODE2_NAME"; then note node2_ready "$NODE2_NAME"; return; fi
  say node2_join "$NODE2_DISTRO"
  node2_input | in_node2 bash -s
  wait_for 180 "$(msg node_2)" node_ready "$NODE2_NAME"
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
  local s ip port init args namespace world agent live
  RUNNING=
  namespace=$(k get namespace astro-servers --ignore-not-found -o name) || die cluster_lookup
  [ -n "$namespace" ] || return 0
  live=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[*]}{.metadata.name} {end}') || die cluster_lookup
  for s in $live factory second; do
    [[ " ${SERVERS[*]} " != *" $s "* ]] || continue
    world=$(k -n astro-servers get pvc "saved-$s-0" --ignore-not-found -o name) || die cluster_lookup
    [ -z "$world" ] || die world_left "$s"
  done
  agent=$(k -n astro-router get deployment playit-agent-2 --ignore-not-found -o name) || die cluster_lookup
  if [ -z "${NODE2_DISTRO:-}" ] && [ -n "$agent" ]; then
    die node2_missing
  fi
  RUNNING=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[?(@.spec.replicas>0)]}{.metadata.name} {end}') || die cluster_lookup
  for s in $RUNNING; do
    ip=$(prefix_of "$s")_IP port=$(prefix_of "$s")_PORT
    # The first server keeps its address in env, the second in args.
    init='.spec.template.spec.initContainers[?(@.name=="configure-game")]'
    args=$(k -n astro-servers get statefulset "$s" -o jsonpath="{$init.args} {$init.env}") || die cluster_lookup
    [[ $args == *"\"${!ip:-}\""*"\"${!port:-}\""* ]] && continue
    [ "$s" != "$FACTORY_ID" ] || die first_moved "$s" "${!ip:-}:${!port:-}"
    die server_moved "$s" "${!ip:-}:${!port:-}"
  done
}

# Print relay Services that hold an address another one needs or have a different one themselves.
stale_relays() {  # name=ip...
  local entry name ip
  for entry in "$@"; do
    name=${entry%%=*} ip=${entry#*=}
    case $name in
      "$FACTORY_ID-relay") [ "$ip" = "$FACTORY_ORIGIN" ] || echo "$name" ;;
      "$SECOND_ID-relay") [ "$ip" = "$SECOND_ORIGIN" ] && [ "$ip" != "$FACTORY_ORIGIN" ] || echo "$name" ;;
      *-relay) if [ "$ip" = "$FACTORY_ORIGIN" ] || [ "$ip" = "${SECOND_ORIGIN:-}" ]; then echo "$name"; fi ;;
    esac
  done
}

deploy() {
  local ip images before live stale
  say deploy
  # A game may have been started since the first check.
  check_deployed
  images=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[*]}{.metadata.name}={.spec.template.spec.containers[?(@.name=="game")].image} {end}')
  # A running game keeps its replica count and Pod. A stopped one takes the new template.
  if [ -n "$RUNNING" ]; then note running_kept "$RUNNING"; fi
  # shellcheck disable=SC2086
  keep_images "$WORK/site.yaml" $images > "$WORK/kept.yaml"
  # shellcheck disable=SC2086
  drop_documents "$WORK/kept.yaml" StatefulSet $RUNNING > "$WORK/apply.yaml"
  # A Service address cannot change in place, so check everything else before replacing it.
  live=$(k -n astro-router get services -o jsonpath='{range .items[*]}{.metadata.name}={.spec.clusterIP} {end}')
  # shellcheck disable=SC2086
  stale=$(stale_relays $live)
  if [ -n "$stale" ]; then
    drop_documents "$WORK/apply.yaml" Service "$FACTORY_ID-relay" "$SECOND_ID-relay" | k apply --dry-run=server -f - >/dev/null
    # shellcheck disable=SC2086
    k -n astro-router delete service $stale
  fi
  k apply --dry-run=server -f "$WORK/apply.yaml" >/dev/null
  # A game started during these checks would go back to 0 replicas.
  before=$RUNNING
  check_deployed
  [ "$RUNNING" = "$before" ] || die games_changed
  k apply -f "$WORK/apply.yaml" > "$WORK/apply.log"
  grep -v unchanged "$WORK/apply.log" || true
  for ip in astro-api astro-router-control astro-router-relay playit-agent ${NODE2_NAME:+playit-agent-2}; do
    k -n astro-router rollout status "deploy/$ip" --timeout=300s
  done
}

login() {
  say login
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
    note settings_kept "$1"
    return
  fi
  [[ " $RUNNING " != *" $1 "* ]] || die settings_unfinished "$1"
  say settings "$1"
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
  say start
  for s in "$@"; do
    if astroctl status "$s" 2>/dev/null | grep -q '"state": "ready"'; then note started "$s"; continue; fi
    astroctl start "$s" --wait --timeout 1500 >/dev/null || die start_failed "$s"
    show "$s: ready"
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

summary() {
  local s ip port n
  say finished
  for s in "$@"; do
    ip=$(prefix_of "$s")_IP; port=$(prefix_of "$s")_PORT
    printf '    %-15s %s:%s' "$s" "${!ip}" "${!port}"
    if [ "$START" = yes ]; then
      n=$(probe_public "${!ip}" "${!port}")
      if [ "$n" -gt 0 ]; then printf '  %s\n' "$(msg reply "$n")"
      else printf '  %s\n' "$(msg no_reply)"; fi
    else printf '  %s\n' "$(msg not_started)"; fi
  done
  note manage "$FACTORY_ID"
  note pki_note "$PKI"
  if [ "$WSL" = yes ] && [ "$AUTOSTART" != yes ]; then note wsl_closes; fi
}

collect() {
  if [ -n "$CONFIG" ]; then load_config "$CONFIG"; fi
  if [ "$ASSUME_YES" = no ] && ! { : </dev/tty; } 2>/dev/null; then die no_terminal; fi
  ask PLAYIT_KEY_1 "$(msg ask_key_1)" '' secret
  if [ "$WSL" = yes ]; then ask NODE2_DISTRO "$(msg ask_node2)" ''; fi
  if [ -n "${NODE2_DISTRO:-}" ]; then ask PLAYIT_KEY_2 "$(msg ask_key_2)" '' secret
  else PLAYIT_KEY_2=; fi
  ask API_HOST "$(msg ask_host)" astro.example.test
  valid_key "$PLAYIT_KEY_1" || die key_1_format
  ask_servers
  check_node2
}

main() {
  while [ $# -gt 0 ]; do
    case $1 in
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
  (umask 077; mkdir -p "$WORK")
  preflight
  collect
  install_node
  find_tunnels
  ask_game FACTORY "$FACTORY_ID"
  if [ "$SERVER_COUNT" = 2 ]; then ask_game SECOND "$SECOND_ID"; fi
  if [ "$WSL" = no ]; then AUTOSTART=no; fi
  ask AUTOSTART "$(msg ask_autostart)" no
  check_values

  say plan
  if [ -n "$NODE2_NAME" ]; then note plan_nodes "$NODE1_NAME" "$NODE2_NAME"; else note plan_node "$NODE1_NAME"; fi
  show "$FACTORY_ID: $FACTORY_IP:$FACTORY_PORT → $FACTORY_ORIGIN"
  if [ "$SERVER_COUNT" = 2 ]; then show "$SECOND_ID: $SECOND_IP:$SECOND_PORT → $SECOND_ORIGIN"; fi
  confirm ask_continue || die cancelled

  install_k3s
  check_deployed
  save_servers
  install_astroctl
  persist_host
  stage_site
  make_pki "$PKI" "$API_HOST"
  server_certificates "$PKI" "${SERVERS[@]}"
  create_secrets
  join_node2
  deploy
  login
  configure_game "$FACTORY_ID" FACTORY
  if [ "$SERVER_COUNT" = 2 ]; then configure_game "$SECOND_ID" SECOND; fi
  if [ "$START" = yes ]; then start_games "${SERVERS[@]}"; fi
  autostart
  summary "${SERVERS[@]}"
}

# Keep this last, so a download cut short runs nothing. Piped to bash, BASH_SOURCE is unset.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then main "$@"; fi
