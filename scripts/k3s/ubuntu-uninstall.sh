#!/usr/bin/env bash
# Remove what ubuntu-setup.sh installed: the game servers, K3s, Playit, astroctl and their files.
# Runs inside Ubuntu, either installed directly or as a WSL 2 distribution.
# Usage: bash ubuntu-uninstall.sh [--yes] | --help
#    or: curl -fsSL URL | bash -s -- [options]
# Guide: https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md
set -euo pipefail

# Choose the language with the rules of astroctl.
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

if grep -qi microsoft /proc/sys/kernel/osrelease; then WSL=yes CTX=astro-wsl; else WSL=no CTX=astroneer; fi
ROOT=$HOME/.astroneer
# Where the worlds are. Earlier installers left them in the default folder of K3s.
STORAGES=("$ROOT/storage" /var/lib/rancher/k3s/storage)
ASSUME_YES=no
# What inspect_cluster and inspect_files find.
CLUSTER=none  # none, stopped or running
WORLDS=() RUNNING=() FILES=() PATHS=() CONTROL=''
# What has to be undone when a run stops before the removal.
PART='' STOPPED=no
ASKPASS=

# ---------------------------------------------------------------- messages

# One block per language with the same keys. {1}, {2}, ... are replaced with values.

usage_en() {
  cat <<'TEXT'
Usage: bash ubuntu-uninstall.sh [options]
       curl -fsSL <address>/ubuntu-uninstall.sh | bash -s -- [options]

Removes the game servers, K3s, Playit and astroctl. It asks everything first,
shows what it will delete and starts after you confirm.

  --yes          skip the questions and use the defaults below.
  --help         show this help

Language
  Set ASTROCTL_LANG to en, ko or ja. Without it, the script follows your locale.
  curl -fsSL <address>/ubuntu-uninstall.sh | ASTROCTL_LANG=ja bash

Setting keys
  BACKUP                yes first saves the worlds to a file in ~/.astroneer/backup (default yes)
  REMOVE_NODE           yes also removes Node.js from /usr/local (default no)
  NODE2_DISTRO          WSL distribution of node 2 (WSL only)
  API_HOST              host name of the management API. Looked up when empty.
  These are environment variables. From ~/.astroneer/.env the script reads only
  SUDO_PASSWORD, your password for sudo, for runs without a terminal.
TEXT
}

messages_en() {
  MESSAGES=(
    [error]='Error'
    [line_failed]='The command on line {1} failed. Fix the problem and run the same command again.'
    [unknown_option]='Unknown option: {1}'
    [no_terminal]='There is no terminal. Use --yes to accept the defaults.'
    [not_root]='Run this as a regular user, not as root.'
    [password_public]='Other users can read {1}, which has your password for sudo. Run chmod 600 on it.'
    [password_form]='Write SUDO_PASSWORD=password in {1} at the start of the line and without spaces around the equals sign.'
    [password_wrong]='sudo does not accept SUDO_PASSWORD in {1}. Quotes count as part of the password.'
    [yes_or_no]='{1}: answer yes or no.'

    [check]='Checking what is installed'
    [nothing]='Nothing of the installation was found.'
    [no_answer]='The game servers may be running, but K3s does not answer. Run sudo systemctl restart k3s and start again. If K3s cannot start any more, run sudo k3s-killall.sh first. Nothing was deleted.'
    [foreign_agent]='K3s on this computer belongs to a cluster of somebody else. Nothing was deleted.'
    [k3s_started]='K3s started in the meantime. Run the same command again. Nothing was deleted.'
    [other_programs]='K3s also has programs that this installation did not create, in these namespaces: {1}. Remove them first. Nothing was deleted.'
    [other_nodes]='Other nodes still belong to this cluster: {1}. Remove them first. Nothing was deleted.'
    [k3s_stopped]='K3s is not running, so it is unknown whether it also has other programs. They would be deleted too.'
    [start_k3s]='K3s is not running. Run sudo systemctl start k3s first, or run this without --yes. Nothing was deleted.'
    [unreadable]='Cannot read {1}. Nothing was deleted.'
    [world_elsewhere]='The files of {1} are not in {2}, so they cannot be backed up. Nothing was deleted. Save this world with astroctl backup and delete its StatefulSet and claim, or move it to local-path. Then run this again.'

    [ask_backup]='Back up the worlds ({1}) first? (yes/no)'
    [node_packages]='Other programs also use this Node.js: {1}'
    [ask_node]='Also remove Node.js from /usr/local? (yes/no)'
    [ask_node2]='Name of the WSL distribution of node 2 (Enter to leave it alone)'
    [node2_wrong]='{1} is not a distribution with node 2.'

    [plan]='This will be deleted'
    [manual_remove]='{1} · After uninstalling, check the router and remove only the manual rule UDP {2} → {3}:{2} if it still belongs to this server.'
    [plan_k3s]='K3s and everything in it'
    [plan_saved]='World {1} ({2}), after a backup'
    [plan_lost]='World {1} ({2}), permanently and without a backup'
    [plan_node2]='Node 2 in the distribution {1}'
    [plan_agent]='This is node 2. The Pod network of node 1 stops working until WSL restarts.'
    [plan_context]='The {2} settings in {1}'
    [plan_line]='The line "{2}" in {1}'
    [plan_task]='The automatic start in Windows: {1}'
    [plan_node]='Node.js in /usr/local and the npm files in /root/.npm'
    [cluster_stays]='This folder stays, because this installer did not create it: {1}'
    [ask_continue]='Delete all of this?'
    [cancelled]='Cancelled. Nothing was deleted.'

    [stop_games]='Stopping the game servers so that they save: {1}'
    [stop_failed]='The game servers did not stop. Nothing was deleted.'
    [backup]='Backing up the worlds'
    [backup_failed]='The backup failed. Nothing was deleted.'
    [resume]='Starting the game servers again'
    [resume_failed]='Could not start a game server again. Run astroctl start {1}.'

    [remove_node2]='Removing node 2: {1}'
    [remove_k3s]='Removing K3s and the game servers'
    [remove_files]='Removing files and settings'
    [cleanup_failed]='The removal stopped. Read {1}, fix the problem and run this again.'
    [task_failed]='Could not remove the automatic start in Windows. Delete {1} in Task Scheduler.'
    [context_left]='{1} also has other clusters. Remove the {2} settings from it yourself.'
    [folder_left]='{1} has other files and was kept.'

    [left]='These are still there: {1}'
    [finished]='Everything was removed'
    [backup_note]='The backups of worlds stay in {1}.'
    [settings_note]='Your settings with keys and passwords stay in {1}. Delete the file when you no longer need it.'
    [node2_left]='This run did not remove node 2. If it still exists, run this script in its distribution.'
    [wsl_note]='To clear the rest of the network settings, run wsl.exe --shutdown in PowerShell. It closes every WSL window.'
  )
}

usage_ko() {
  cat <<'TEXT'
사용법: bash ubuntu-uninstall.sh [옵션]
        curl -fsSL <주소>/ubuntu-uninstall.sh | bash -s -- [옵션]

게임 서버, K3s, Playit, astroctl을 삭제합니다. 필요한 것을 먼저 모두 묻고
삭제할 항목을 보여 준 뒤, 확인을 받으면 시작합니다.

  --yes          묻지 않고 아래 기본값을 사용합니다.
  --help         이 도움말 표시

언어
  ASTROCTL_LANG에 en, ko, ja 중 하나를 지정합니다. 없으면 시스템 언어를 따릅니다.
  curl -fsSL <주소>/ubuntu-uninstall.sh | ASTROCTL_LANG=ko bash

설정 키
  BACKUP                yes면 먼저 월드를 ~/.astroneer/backup에 파일로 백업 (기본 yes)
  REMOVE_NODE           yes면 /usr/local의 Node.js도 삭제 (기본 no)
  NODE2_DISTRO          노드 2의 WSL 배포판 (WSL 전용)
  API_HOST              관리 API 호스트 이름. 비우면 자동으로 찾습니다.
  위 키는 환경 변수로 지정합니다. ~/.astroneer/.env에서는 터미널 없이 실행할 때 쓰는
  sudo 암호인 SUDO_PASSWORD만 읽습니다.
TEXT
}

messages_ko() {
  MESSAGES=(
    [error]='오류'
    [line_failed]='{1}번째 줄의 명령이 실패했습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요.'
    [unknown_option]='알 수 없는 옵션: {1}'
    [no_terminal]='터미널이 없습니다. 기본값으로 진행하려면 --yes를 사용하세요.'
    [not_root]='root가 아닌 일반 사용자로 실행하세요.'
    [password_public]='sudo 암호가 든 {1} 을(를) 다른 사용자가 읽을 수 있습니다. chmod 600을 실행하세요.'
    [password_form]='{1} 에 SUDO_PASSWORD=암호 형식으로 적으세요. 줄 맨 앞에서 시작하고 등호 앞뒤에 공백을 넣지 않습니다.'
    [password_wrong]='sudo가 {1} 의 SUDO_PASSWORD를 받아들이지 않습니다. 따옴표도 암호의 일부로 봅니다.'
    [yes_or_no]='{1}: yes나 no로 답하세요.'

    [check]='설치된 항목 확인'
    [nothing]='설치된 항목을 찾지 못했습니다.'
    [no_answer]='게임 서버가 실행 중일 수 있는데 K3s가 응답하지 않습니다. sudo systemctl restart k3s를 실행한 뒤 다시 시작하세요. K3s가 더는 켜지지 않으면 먼저 sudo k3s-killall.sh를 실행하세요. 아무것도 삭제하지 않았습니다.'
    [foreign_agent]='이 컴퓨터의 K3s는 다른 클러스터에 속해 있습니다. 아무것도 삭제하지 않았습니다.'
    [k3s_started]='그사이 K3s가 켜졌습니다. 같은 명령을 다시 실행하세요. 아무것도 삭제하지 않았습니다.'
    [other_programs]='K3s에 이 설치에서 만들지 않은 프로그램이 있습니다. 네임스페이스: {1}. 먼저 삭제하세요. 아무것도 삭제하지 않았습니다.'
    [other_nodes]='이 클러스터에 다른 노드가 남아 있습니다: {1}. 먼저 제거하세요. 아무것도 삭제하지 않았습니다.'
    [k3s_stopped]='K3s가 꺼져 있어 다른 프로그램이 들어 있는지 확인할 수 없습니다. 있다면 함께 삭제됩니다.'
    [start_k3s]='K3s가 꺼져 있습니다. 먼저 sudo systemctl start k3s를 실행하거나 --yes 없이 실행하세요. 아무것도 삭제하지 않았습니다.'
    [unreadable]='{1} 폴더를 읽을 수 없습니다. 아무것도 삭제하지 않았습니다.'
    [world_elsewhere]='{1}의 파일이 {2}에 없어 백업할 수 없습니다. 아무것도 삭제하지 않았습니다. astroctl backup으로 월드를 백업한 뒤 StatefulSet과 PVC를 삭제하거나, 월드를 local-path로 옮기세요. 그다음 다시 실행하세요.'

    [ask_backup]='먼저 월드({1})를 백업할까요? (yes/no)'
    [node_packages]='이 Node.js를 쓰는 다른 프로그램이 있습니다: {1}'
    [ask_node]='/usr/local의 Node.js도 삭제할까요? (yes/no)'
    [ask_node2]='노드 2의 WSL 배포판 이름(그대로 두려면 Enter)'
    [node2_wrong]='노드 2가 있는 배포판이 아닙니다: {1}'

    [plan]='삭제할 항목'
    [manual_remove]='{1} · 삭제 후 공유기에서 수동 규칙 UDP {2} → {3}:{2}가 여전히 이 서버용인지 확인한 뒤 해당 규칙만 삭제하세요.'
    [plan_k3s]='K3s와 그 안의 모든 데이터'
    [plan_saved]='월드 {1} ({2}): 백업한 뒤 삭제'
    [plan_lost]='월드 {1} ({2}): 백업 없이 영구 삭제'
    [plan_node2]='배포판 {1}의 노드 2'
    [plan_agent]='여기는 노드 2입니다. WSL을 다시 시작할 때까지 노드 1의 Pod 네트워크가 동작하지 않습니다.'
    [plan_context]='{1}의 {2} 설정'
    [plan_line]='{1}의 "{2}" 줄'
    [plan_task]='Windows 자동 시작: {1}'
    [plan_node]='/usr/local의 Node.js와 /root/.npm의 npm 파일'
    [cluster_stays]='이 설치 스크립트가 만들지 않은 폴더라서 남겨 둡니다: {1}'
    [ask_continue]='모두 삭제할까요?'
    [cancelled]='취소했습니다. 아무것도 삭제하지 않았습니다.'

    [stop_games]='월드를 저장하도록 게임 서버를 종료합니다: {1}'
    [stop_failed]='게임 서버가 종료되지 않았습니다. 아무것도 삭제하지 않았습니다.'
    [backup]='월드 백업'
    [backup_failed]='백업에 실패했습니다. 아무것도 삭제하지 않았습니다.'
    [resume]='게임 서버를 다시 시작합니다'
    [resume_failed]='게임 서버를 다시 시작하지 못했습니다. astroctl start {1} 명령을 실행하세요.'

    [remove_node2]='노드 2 삭제: {1}'
    [remove_k3s]='K3s와 게임 서버 삭제'
    [remove_files]='파일과 설정 삭제'
    [cleanup_failed]='삭제가 중단됐습니다. {1} 파일에서 원인을 확인해 고친 뒤 다시 실행하세요.'
    [task_failed]='Windows 자동 시작을 삭제하지 못했습니다. 작업 스케줄러에서 {1} 작업을 삭제하세요.'
    [context_left]='{1}에 다른 클러스터 설정도 있습니다. {2} 설정은 직접 지우세요.'
    [folder_left]='{1}에 다른 파일이 있어 남겨 두었습니다.'

    [left]='아직 남아 있는 항목: {1}'
    [finished]='모두 삭제했습니다'
    [backup_note]='월드 백업은 남겨 두었습니다: {1}'
    [settings_note]='키와 암호가 든 설정 파일은 남겨 두었습니다. 필요 없으면 지우세요: {1}'
    [node2_left]='이번 실행에서는 노드 2를 삭제하지 않았습니다. 아직 남아 있다면 그 배포판에서 이 스크립트를 실행하세요.'
    [wsl_note]='남은 네트워크 설정까지 정리하려면 PowerShell에서 wsl.exe --shutdown을 실행하세요. 열려 있는 WSL 창이 모두 닫힙니다.'
  )
}

usage_ja() {
  cat <<'TEXT'
使い方: bash ubuntu-uninstall.sh [オプション]
        curl -fsSL <アドレス>/ubuntu-uninstall.sh | bash -s -- [オプション]

ゲームサーバー、K3s、Playit、astroctl を削除します。必要なことを先にすべて質問し、
削除する項目を表示して、確認後に開始します。

  --yes          質問せず、下記の既定値を使います。
  --help         このヘルプを表示

言語
  ASTROCTL_LANG に en、ko、ja のいずれかを指定します。省略するとシステムの言語に従います。
  curl -fsSL <アドレス>/ubuntu-uninstall.sh | ASTROCTL_LANG=ja bash

設定キー
  BACKUP                yes なら先にワールドを ~/.astroneer/backup のファイルへバックアップ (既定値 yes)
  REMOVE_NODE           yes なら /usr/local の Node.js も削除 (既定値 no)
  NODE2_DISTRO          ノード 2 の WSL ディストリビューション (WSL 専用)
  API_HOST              管理 API のホスト名。空の場合は自動で調べます。
  上のキーは環境変数で指定します。~/.astroneer/.env からは、端末なしで実行するときの
  sudo のパスワードである SUDO_PASSWORD だけを読み取ります。
TEXT
}

messages_ja() {
  MESSAGES=(
    [error]='エラー'
    [line_failed]='{1} 行目のコマンドが失敗しました。原因を修正してから、同じコマンドをもう一度実行してください。'
    [unknown_option]='不明なオプション: {1}'
    [no_terminal]='端末がありません。既定値で進めるには --yes を使ってください。'
    [not_root]='root ではなく一般ユーザーで実行してください。'
    [password_public]='sudo のパスワードを含む {1} をほかのユーザーが読み取れます。chmod 600 を実行してください。'
    [password_form]='{1} に SUDO_PASSWORD=パスワード の形式で書いてください。行の先頭から始め、等号の前後に空白を入れません。'
    [password_wrong]='sudo が {1} の SUDO_PASSWORD を受け付けません。引用符もパスワードの一部とみなします。'
    [yes_or_no]='{1}: yes か no で答えてください。'

    [check]='インストール済みの項目を確認'
    [nothing]='インストールされた項目は見つかりませんでした。'
    [no_answer]='ゲームサーバーが実行中の可能性がありますが、K3s が応答しません。sudo systemctl restart k3s を実行してから、もう一度開始してください。K3s が起動しなくなった場合は、先に sudo k3s-killall.sh を実行してください。何も削除していません。'
    [foreign_agent]='このコンピューターの K3s は別のクラスターに属しています。何も削除していません。'
    [k3s_started]='その間に K3s が起動しました。同じコマンドをもう一度実行してください。何も削除していません。'
    [other_programs]='このインストールで作成していないプログラムが K3s にあります。ネームスペース: {1}。先に削除してください。何も削除していません。'
    [other_nodes]='このクラスターにはほかのノードが残っています: {1}。先に削除してください。何も削除していません。'
    [k3s_stopped]='K3s が停止しているため、ほかのプログラムが入っているか確認できません。ある場合は一緒に削除されます。'
    [start_k3s]='K3s が停止しています。先に sudo systemctl start k3s を実行するか、--yes を付けずに実行してください。何も削除していません。'
    [unreadable]='{1} を読み取れません。何も削除していません。'
    [world_elsewhere]='{1} のファイルが {2} にないため、バックアップできません。何も削除していません。astroctl backup でワールドをバックアップしてから StatefulSet と PVC を削除するか、ワールドを local-path に移してください。その後、もう一度実行してください。'

    [ask_backup]='先にワールド ({1}) をバックアップしますか? (yes/no)'
    [node_packages]='この Node.js を使うほかのプログラムがあります: {1}'
    [ask_node]='/usr/local の Node.js も削除しますか? (yes/no)'
    [ask_node2]='ノード 2 の WSL ディストリビューション名 (残す場合は Enter)'
    [node2_wrong]='ノード 2 のあるディストリビューションではありません: {1}'

    [plan]='削除する項目'
    [manual_remove]='{1} · アンインストール後、ルーターの手動設定 UDP {2} → {3}:{2} がまだこのサーバー用であることを確認し、その規則だけを削除してください。'
    [plan_k3s]='K3s とその中のすべてのデータ'
    [plan_saved]='ワールド {1} ({2}): バックアップ後に削除'
    [plan_lost]='ワールド {1} ({2}): バックアップせず完全に削除'
    [plan_node2]='ディストリビューション {1} のノード 2'
    [plan_agent]='ここはノード 2 です。WSL を再起動するまで、ノード 1 の Pod ネットワークは動作しません。'
    [plan_context]='{1} の {2} の設定'
    [plan_line]='{1} の "{2}" の行'
    [plan_task]='Windows の自動起動: {1}'
    [plan_node]='/usr/local の Node.js と /root/.npm の npm ファイル'
    [cluster_stays]='このインストーラーが作成していないフォルダーなので残します: {1}'
    [ask_continue]='すべて削除しますか?'
    [cancelled]='キャンセルしました。何も削除していません。'

    [stop_games]='ワールドを保存するためゲームサーバーを停止します: {1}'
    [stop_failed]='ゲームサーバーが停止しませんでした。何も削除していません。'
    [backup]='ワールドのバックアップ'
    [backup_failed]='バックアップに失敗しました。何も削除していません。'
    [resume]='ゲームサーバーを再び起動します'
    [resume_failed]='ゲームサーバーを再び起動できませんでした。astroctl start {1} を実行してください。'

    [remove_node2]='ノード 2 を削除: {1}'
    [remove_k3s]='K3s とゲームサーバーを削除'
    [remove_files]='ファイルと設定を削除'
    [cleanup_failed]='削除が中断しました。{1} で原因を確認して修正し、もう一度実行してください。'
    [task_failed]='Windows の自動起動を削除できませんでした。タスク スケジューラで {1} を削除してください。'
    [context_left]='{1} にはほかのクラスターの設定もあります。{2} の設定は手動で削除してください。'
    [folder_left]='{1} にはほかのファイルがあるため残しました。'

    [left]='まだ残っている項目: {1}'
    [finished]='すべて削除しました'
    [backup_note]='ワールドのバックアップは残してあります: {1}'
    [settings_note]='キーとパスワードを含む設定ファイルは残してあります。不要になったら削除してください: {1}'
    [node2_left]='今回はノード 2 を削除していません。まだ残っている場合は、そのディストリビューションでこのスクリプトを実行してください。'
    [wsl_note]='残りのネットワーク設定も消すには、PowerShell で wsl.exe --shutdown を実行してください。開いている WSL のウィンドウはすべて閉じます。'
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
# The kubectl of K3s with its own settings always means the cluster of this computer.
# Uninstalling K3s deletes /run/k3s, so no cache is left in /root.
k() { sudo k3s kubectl --cache-dir=/run/k3s/kubectl --request-timeout=20s "$@"; }

# ---------------------------------------------------------------- state

# K3s is "activating" for a while after the computer starts.
k3s_on() { case $(systemctl is-active k3s 2>/dev/null || true) in active | activating | reloading) ;; *) return 1 ;; esac; }

answers() {
  local end=$((SECONDS + 90))
  while [ "$SECONDS" -lt "$end" ]; do
    if k get --raw /readyz >/dev/null 2>&1; then return; fi
    sleep 3
  done
  return 1
}

# Containers keep running when only the service of K3s is stopped.
containers_run() { pgrep -f '/k3s/data/.*containerd-shim' >/dev/null; }

world_id() { local name=${1##*_saved-}; printf '%s\n' "${name%-0}"; }
world_ids() { local dir; for dir in "${WORLDS[@]}"; do world_id "$dir"; done | sort -u | xargs; }

inspect_cluster() {
  local kinds others nodes running dir found
  if k3s_on; then
    answers || die no_answer
    CLUSTER=running
    kinds=deployments,statefulsets,daemonsets,replicasets,jobs,cronjobs,pods,persistentvolumeclaims
    others=$(k get "$kinds" -A --no-headers -o custom-columns=N:.metadata.namespace) || die no_answer
    others=$(sort -u <<< "$others" | { grep -vxE '|kube-system|kube-public|kube-node-lease|astro-router|astro-servers' || true; } | xargs)
    [ -z "$others" ] || die other_programs "$others"
    # Node 2 on WSL is removed together with this one. Other nodes would keep running without a server, some with worlds.
    if ! has_node2; then
      nodes=$(k get nodes -l '!node-role.kubernetes.io/control-plane' -o jsonpath='{range .items[*]}{.metadata.name} {end}') || die no_answer
      [ -z "$nodes" ] || die other_nodes "$(xargs <<< "$nodes")"
    fi
    running=$(k -n astro-servers get statefulsets -o jsonpath='{range .items[?(@.spec.replicas>0)]}{.metadata.name} {end}') || die no_answer
    read -ra RUNNING <<< "$running"
    CONTROL=$(k -n astro-router get deployment astro-router-control --ignore-not-found -o jsonpath='{.spec.replicas}') || die no_answer
    API_HOST=${API_HOST:-$(k -n astro-router get ingress astro-api --ignore-not-found -o jsonpath='{.spec.rules[0].host}')}
  elif has_agent && ! is_node2; then die foreign_agent
  elif containers_run && ! is_node2; then die no_answer
  elif [ -e /etc/systemd/system/k3s.service ]; then
    CLUSTER=stopped
    [ "$ASSUME_YES" = no ] || die start_k3s
  fi
  # local-path names a folder after the volume, the namespace and the claim.
  for dir in "${STORAGES[@]}"; do
    sudo test -d "$dir" || continue
    found=$(sudo find "$dir" -mindepth 1 -maxdepth 1 -type d -name '*_astro-servers_saved-*-0') || die unreadable "$dir"
    if [ -n "$found" ]; then mapfile -t -O "${#WORLDS[@]}" WORLDS <<< "$found"; fi
  done
}

other_kubernetes() {
  local file
  for file in /usr/bin/kubelet /usr/local/bin/kubelet /usr/local/bin/rke2 /usr/local/bin/k0s /snap/bin/microk8s; do
    if [ -e "$file" ]; then return 0; fi
  done
  return 1
}

# astroctl lists the instructions for coding assistants that it wrote. A changed one belongs to the user.
agent_files() {
  local sum file have list=$ROOT/.agents/astroctl.sha256
  if [ ! -f "$list" ]; then return; fi
  while read -r sum file; do
    [[ $file =~ ^(AGENTS\.md|CLAUDE\.md|\.agents/askpass|\.(agents|claude)/skills/astroneer-[a-z]+/SKILL\.md)$ ]] || continue
    have=$(sha256sum "$ROOT/$file" 2>/dev/null) || continue
    if [ "${have%% *}" = "$sum" ]; then echo "$ROOT/$file"; fi
  done < "$list"
  echo "$list"
}

inspect_files() {
  local path host
  PATHS=(/etc/rancher/k3s /var/lib/rancher/k3s /root/k3s-install.sh /mnt/wsl/astro-join-token
    /usr/local/sbin/astro-bridge /usr/local/sbin/astro-node-net /etc/systemd/system/k3s-agent.service.d)
  # K3s leaves these. Another Kubernetes would use the same folders.
  other_kubernetes || PATHS+=(/etc/rancher/node /var/lib/kubelet /var/log/pods /var/log/containers)
  # The next run recognizes the nodes by these, so they go last.
  PATHS+=(/etc/systemd/system/astro-bridge.service /etc/systemd/system/astro-node-net.service)
  FILES=()
  # Not $ROOT/cluster: the installer stages in site/cluster. The other folder is of astroctl or the user and may hold worlds.
  for path in "$ROOT"/{setup,pki,pki.tmp,site,auth.json,README.txt} "$HOME"/astro-{setup,pki,pki.tmp,site}; do
    if [ -e "$path" ] || [ -L "$path" ]; then FILES+=("$path"); fi
  done
  while read -r path; do FILES+=("$path"); done < <(agent_files)
  if [ -z "${API_HOST:-}" ] && [ -f "$ROOT/auth.json" ]; then
    API_HOST=$(sed -n 's#.*"url":"https://\([^":/]*\).*#\1#p' "$ROOT/auth.json")
  fi
  API_HOST=${API_HOST:-astro.example.test}
  # The names of the computer itself are never an entry of the installer.
  for host in localhost "$(hostname)"; do if [ "$API_HOST" = "$host" ]; then API_HOST=; fi; done
}

remaining_paths() {
  local path
  for path in "${PATHS[@]}" "$ROOT/storage"; do if sudo test -e "$path"; then echo "$path"; fi; done
}

has_host() { [ -n "$API_HOST" ] && grep -qxF "127.0.0.1 $API_HOST" /etc/hosts; }
KUBE_LINE='export KUBECONFIG=~/.kube/config'
has_context() { grep -qxE "(- |  )name: $CTX" "$HOME/.kube/config" 2>/dev/null; }
only_context() { has_context && [ "$(grep -c '^- context:' "$HOME/.kube/config")" = 1 ]; }
# The settings of the shells stay while the kubeconfig has other clusters.
kube_unused() { [ ! -e "$HOME/.kube/config" ] || only_context; }
kube_lines() {
  local file
  if ! kube_unused; then return; fi
  for file in "$HOME/.bashrc" "$HOME/.zshrc"; do if grep -qsxF "$KUBE_LINE" "$file"; then echo "$file"; fi; done
}
FISH_FILE=${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/astroctl.fish
fish_goes() { [ "$(cat "$FISH_FILE" 2>/dev/null)" = 'set -q KUBECONFIG; or set -gx KUBECONFIG ~/.kube/config' ] && kube_unused; }

# The installer puts astroctl next to the Node.js in use, which may be outside of /usr/local. There can be two copies.
NPM_ROOT=/usr/local
find_astroctl() {
  local link file
  ASTROCTL=()
  if [ -e "$NPM_ROOT/lib/node_modules/@mirolab/astroctl" ]; then ASTROCTL+=("$NPM_ROOT/lib/node_modules/@mirolab/astroctl"); fi
  if [ -L "$NPM_ROOT/bin/astroctl" ]; then ASTROCTL+=("$NPM_ROOT/bin/astroctl"); fi
  link=$(command -v astroctl) || return 0
  file=$(readlink -f -- "$link") || return 0
  if [[ $link != "$NPM_ROOT/bin/astroctl" && -L $link && $file == */node_modules/@mirolab/astroctl/* ]]; then
    ASTROCTL+=("${file%/node_modules/@mirolab/astroctl/*}/node_modules/@mirolab/astroctl" "$link")
  fi
}
# Node.js from the archive of nodejs.org, as the installer unpacks it.
has_node() { [ -f /usr/local/bin/node ] && [ -f /usr/local/include/node/node_version.h ]; }
other_packages() {
  local dir name
  for dir in /usr/local/lib/node_modules/[!@]* /usr/local/lib/node_modules/@*/*; do
    name=${dir#/usr/local/lib/node_modules/}
    if [ ! -e "$dir" ]; then continue; fi
    case $name in npm | corepack | @mirolab/astroctl) ;; *) echo "$name" ;; esac
  done | xargs
}

task_name() { echo "Astroneer WSL $1"; }
in_windows() { powershell.exe -NoProfile -NonInteractive -Command "\$ErrorActionPreference = 'Stop'; $1" </dev/null 2>/dev/null | tr -d '\r'; }
has_task() {  # distribution
  if [ "$WSL" = no ] || [[ ! $1 =~ ^[A-Za-z0-9._-]+$ ]] || ! command -v powershell.exe >/dev/null; then return 1; fi
  [ -n "$(in_windows "Get-ScheduledTask | Where-Object TaskName -eq '$(task_name "$1")' | ForEach-Object TaskName")" ]
}

in_node2() { wsl.exe -d "$NODE2_DISTRO" -u root --cd / -- "$@"; }
has_agent() { [ -e /etc/systemd/system/k3s-agent.service ]; }
is_node2() { [ -e /etc/systemd/system/astro-node-net.service ]; }
# The installer creates the bridge only for a second node.
has_node2() { [ "$WSL" = yes ] && [ -e /etc/systemd/system/astro-bridge.service ]; }

# ---------------------------------------------------------------- questions

ask_yes() {  # variable prompt default
  local answer=${!1:-} given=${!1:+yes}
  while :; do
    if [ -z "$answer" ]; then
      if [ "$ASSUME_YES" = no ]; then read -rp "$2 [$3]: " answer </dev/tty; fi
      answer=${answer:-$3}
    fi
    case ${answer,,} in
      y | yes) printf -v "$1" yes; return ;;
      n | no) printf -v "$1" no; return ;;
    esac
    [ -z "$given" ] || die yes_or_no "$1"
    note yes_or_no "$answer"; answer=
  done
}

ask_node2() {
  local given=${NODE2_DISTRO:-}
  while :; do
    if [ -z "${NODE2_DISTRO:-}" ] && [ "$ASSUME_YES" = no ]; then read -rp "$(msg ask_node2): " NODE2_DISTRO </dev/tty; fi
    if [ -z "${NODE2_DISTRO:-}" ]; then NODE2_DISTRO=; return; fi
    if in_node2 test -e /etc/systemd/system/astro-node-net.service </dev/null >/dev/null 2>&1; then return; fi
    # An earlier run may have removed it already.
    [ -z "$given" ] || in_node2 true </dev/null >/dev/null 2>&1 || die node2_wrong "$NODE2_DISTRO"
    note node2_wrong "$NODE2_DISTRO"; NODE2_DISTRO=
    [ -z "$given" ] || return 0
  done
}

confirm() {
  local answer
  [ "$ASSUME_YES" = yes ] && return
  read -rp "$(msg "$1") [y/N]: " answer </dev/tty
  [[ $answer =~ ^[Yy]([Ee][Ss])?$ ]]
}

questions() {
  local claims claim packages
  if [ ${#WORLDS[@]} -gt 0 ]; then ask_yes BACKUP "$(msg ask_backup "$(world_ids)")" yes; else BACKUP=no; fi
  # Without any world folder the question was not asked.
  if [ "$CLUSTER" = running ] && { [ "$BACKUP" = yes ] || [ ${#WORLDS[@]} = 0 ]; }; then
    claims=$(k -n astro-servers get persistentvolumeclaims -o jsonpath='{range .items[?(@.status.phase=="Bound")]}{.metadata.name} {end}') || die no_answer
    for claim in $claims; do
      [[ $claim != saved-* || " ${WORLDS[*]} " == *"_astro-servers_$claim "* ]] || die world_elsewhere "$claim" "$ROOT/storage"
    done
  fi
  if has_node2 || { [ "$WSL" = yes ] && [ -n "${NODE2_DISTRO:-}" ]; }; then ask_node2; else NODE2_DISTRO=; fi
  if has_node; then
    packages=$(other_packages)
    if [ -n "$packages" ]; then note node_packages "$packages"; fi
    ask_yes REMOVE_NODE "$(msg ask_node)" no
  else REMOVE_NODE=no; fi
}

# Every item that the removal touches.
plan() {
  local dir id path size name
  if [ "$CLUSTER" != none ]; then note plan_k3s; fi
  if is_node2; then note plan_agent; fi
  for dir in "${WORLDS[@]}"; do
    id=$(world_id "$dir") size=$(sudo du -sh "$dir" | cut -f1)
    if [ "$BACKUP" = yes ]; then note plan_saved "$id" "$size"; else note plan_lost "$id" "$size"; fi
  done
  if [ -n "$NODE2_DISTRO" ]; then note plan_node2 "$NODE2_DISTRO"; fi
  for path in $(remaining_paths) "${FILES[@]}"; do show "$path"; done
  if has_context; then note plan_context "$HOME/.kube/config" "$CTX"; fi
  while read -r path; do note plan_line "$path" "$KUBE_LINE"; done < <(kube_lines)
  if fish_goes; then show "$FISH_FILE"; fi
  if has_host; then note plan_line "/etc/hosts" "127.0.0.1 $API_HOST"; fi
  for path in "${ASTROCTL[@]}"; do show "$path"; done
  if [ "$REMOVE_NODE" = yes ]; then note plan_node; fi
  for name in "${WSL_DISTRO_NAME:-}" "$NODE2_DISTRO"; do
    if [ -n "$name" ] && has_task "$name"; then note plan_task "$(task_name "$name")"; fi
  done
}

# ---------------------------------------------------------------- backup

pods_gone() {  # seconds namespace selection...
  local end=$((SECONDS + $1)) pods; shift
  while :; do
    pods=$(k -n "$1" get pods "${@:2}" --ignore-not-found -o name 2>/dev/null) || pods=unknown
    [ -n "$pods" ] || return 0
    [ $SECONDS -lt $end ] || return 1
    sleep 2
  done
}

# Scale to zero as the controller does, which lets each game save and exit.
stop_games() {
  local ids name
  [ "$CLUSTER" = running ] || return 0
  if [ ${#RUNNING[@]} -gt 0 ]; then say stop_games "${RUNNING[*]}"; fi
  STOPPED=yes
  # The controller would start the games again.
  if [ -n "$CONTROL" ]; then
    k -n astro-router scale deployment astro-router-control --replicas=0 >/dev/null
    pods_gone 90 astro-router -l app.kubernetes.io/name=astro-router-control || die stop_failed
  fi
  for name in "${RUNNING[@]}"; do k -n astro-servers scale statefulset "$name" --replicas=0 >/dev/null; done
  read -ra ids <<< "$(world_ids)"
  pods_gone 180 astro-servers "${ids[@]/%/-0}" || die stop_failed
}

resume_games() {
  local name
  if [ ${#RUNNING[@]} -gt 0 ]; then say resume; fi
  for name in "${RUNNING[@]}"; do
    k -n astro-servers scale statefulset "$name" --replicas=1 >/dev/null || note resume_failed "$name"
  done
  if [ -n "$CONTROL" ]; then k -n astro-router scale deployment astro-router-control --replicas="$CONTROL" >/dev/null || true; fi
}

back_up() {
  local file dir worlds=()
  file=$ROOT/backup/worlds-$(date +%Y%m%d-%H%M%S).tar.gz
  for dir in "${WORLDS[@]}"; do worlds+=(-C "${dir%/*}" "${dir##*/}"); done
  say backup
  (umask 077; mkdir -p "$ROOT/backup")
  PART=$file.part
  # The archive belongs to the user, only the reading needs root.
  # shellcheck disable=SC2024
  (umask 077; sudo tar -cz "${worlds[@]}" > "$PART") || die backup_failed
  # Read the archive back and compare it with the worlds.
  sudo tar --compare -zf "$PART" "${worlds[@]}" >&2 || die backup_failed
  mv "$PART" "$file"
  PART=''
  show "$file ($(du -h "$file" | cut -f1))"
}

# Runs on every exit. Before the removal starts, put everything back.
leave() {
  local status=$?
  trap - EXIT ERR
  set +e
  if [ -n "$PART" ]; then rm -f "$PART"; fi
  if [ "$STOPPED" = yes ]; then resume_games; fi
  if [ -n "$ASKPASS" ]; then rm -f "$ASKPASS"; fi
  exit "$status"
}

# ---------------------------------------------------------------- removal

# Runs as root, also inside the second distribution.
cleanup_script() {  # folders and files...
  printf 'PATHS=('; printf '%q ' "$@"; printf ')\n'
  cat <<'EOF'
set -eu
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# The rule of the bridge. K3s may bring the only iptables of this system.
for tool in "$(command -v iptables || true)" /var/lib/rancher/k3s/data/current/bin/aux/iptables; do
  if [ ! -x "$tool" ]; then continue; fi
  while "$tool" -w -t nat -D POSTROUTING -s 10.77.0.0/24 ! -d 10.77.0.0/24 -o eth0 -j MASQUERADE 2>/dev/null; do :; done
done
for name in k3s-agent-uninstall.sh k3s-uninstall.sh; do
  if [ -x "/usr/local/bin/$name" ]; then "/usr/local/bin/$name" </dev/null; fi
done
if [ -e /usr/local/bin/k3s ]; then echo 'K3s is still installed.'; exit 1; fi
for unit in astro-bridge.service astro-node-net.service; do
  if [ -e "/etc/systemd/system/$unit" ]; then systemctl disable --now "$unit"; fi
done
below() { awk -v path="$1" '$2 == path || index($2, path "/") == 1 { print $2 }' /proc/mounts; }
for path in "${PATHS[@]}"; do
  if [ ! -e "$path" ] && [ ! -L "$path" ]; then continue; fi
  # Never delete through a mount, which may lead to files of somebody else.
  below "$path" | sort -r | while read -r mount; do umount "$mount" </dev/null; done
  if [ -n "$(below "$path")" ]; then echo "$path is still mounted."; exit 1; fi
  rm -rf --one-file-system -- "${path:?}"
done
rmdir /etc/rancher /var/lib/rancher /etc/systemd/system/k3s.service.requires 2>/dev/null || true
systemctl daemon-reload
if [ -e /run/netns/astro-node2 ]; then ip netns del astro-node2; fi
for link in astro-n2 astro-br0; do
  if [ -e "/sys/class/net/$link" ]; then ip link del "$link"; fi
done
EOF
}

clean_up() {  # command that runs a root shell...
  local log paths=("${PATHS[@]}")
  # The worlds are only on the first node.
  if [ "$1" = sudo ]; then paths+=("$ROOT/storage"); fi
  log=$(mktemp)
  if ! cleanup_script "${paths[@]}" | "$@" > "$log" 2>&1; then
    tail -n 15 "$log" >&2
    die cleanup_failed "$log"
  fi
  rm "$log"
}

remove_context() {
  local file=$HOME/.kube/config kind others
  local -A used=()
  has_context || return 0
  if only_context; then
    rm "$file"
    rm -rf "${HOME:?}/.kube/cache"
    rmdir "$HOME/.kube" 2>/dev/null || true
  elif command -v kubectl >/dev/null; then
    for kind in cluster user; do
      used[$kind]=$(kubectl --kubeconfig "$file" config view -o jsonpath="{.contexts[?(@.name==\"$CTX\")].context.$kind}")
    done
    if [ "$(kubectl --kubeconfig "$file" config current-context 2>/dev/null)" = "$CTX" ]; then
      kubectl --kubeconfig "$file" config unset current-context >/dev/null
    fi
    kubectl --kubeconfig "$file" config delete-context "$CTX" >/dev/null
    # Another context may use the same cluster or user.
    for kind in cluster user; do
      others=$(kubectl --kubeconfig "$file" config view -o jsonpath="{range .contexts[*]}{.context.$kind}{'\\n'}{end}")
      if ! grep -qxF -- "${used[$kind]}" <<< "$others" &&
        kubectl --kubeconfig "$file" config "get-${kind}s" | grep -xF -- "${used[$kind]}" >/dev/null; then
        kubectl --kubeconfig "$file" config "delete-$kind" "${used[$kind]}" >/dev/null
      fi
    done
  else note context_left "$file" "$CTX"; fi
}

remove_files() {
  local path files=("${FILES[@]}") agents
  # Somebody may have changed an agent file since the plan was shown.
  agents=$(agent_files)
  FILES=()
  for path in "${files[@]}"; do
    if [[ $path != "$ROOT"/@(.*|*.md) ]] || grep -qxF -- "$path" <<< "$agents"; then FILES+=("$path"); fi
  done
  for path in "${FILES[@]}"; do
    rm -rf -- "${path:?}"
    # Folders of the agent files go when they are empty.
    if [[ $path == "$ROOT"/.* ]]; then (cd "$ROOT" && path=${path#"$ROOT/"} && rmdir -p --ignore-fail-on-non-empty -- "${path%/*}") 2>/dev/null || true; fi
  done
  # Backups always stay.
  if [ -d "$ROOT" ] && ! rmdir "$ROOT" 2>/dev/null && [ "$(ls -A "$ROOT")" != backup ]; then note folder_left "$ROOT"; fi
  while read -r path; do sed -i --follow-symlinks "\\|^$KUBE_LINE\$|d" "$path"; done < <(kube_lines)
  if fish_goes; then rm -f -- "$FISH_FILE"; fi
  if has_host; then sudo sed -i "/^127\\.0\\.0\\.1 ${API_HOST//./\\.}\$/d" /etc/hosts; fi
}

remove_node() {
  local file path
  for path in "${ASTROCTL[@]}"; do
    sudo rm -rf "${path:?}"
    if [[ $path == */@mirolab/astroctl ]]; then sudo rmdir "${path%/*}" 2>/dev/null || true; fi
  done
  [ "$REMOVE_NODE" = yes ] || return 0
  sudo rm -f /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/share/man/man1/node.1
  sudo rm -rf /usr/local/include/node /usr/local/share/doc/node /root/.npm
  sudo rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack
  for file in /usr/local/CHANGELOG.md /usr/local/LICENSE /usr/local/README.md; do
    if grep -qs 'Node\.js' "$file"; then sudo rm "$file"; fi
  done
  sudo rmdir /usr/local/lib/node_modules 2>/dev/null || true
}

remove_task() {  # distribution
  if [ -z "$1" ] || ! has_task "$1"; then return 0; fi
  in_windows "\$t = Get-ScheduledTask -TaskName '$(task_name "$1")'; \$t | Stop-ScheduledTask; \$t | Unregister-ScheduledTask -Confirm:\$false" ||
    note task_failed "$(task_name "$1")"
}

leftovers() {
  local path link
  for path in /usr/local/bin/k3s /etc/systemd/system/k3s.service /etc/systemd/system/k3s-agent.service \
    "${ASTROCTL[@]}" "${FILES[@]}"; do
    if [ -e "$path" ]; then echo "$path"; fi
  done
  remaining_paths
  for link in cni0 flannel.1 astro-br0; do if [ -e "/sys/class/net/$link" ]; then echo "$link"; fi; done
  if containers_run; then echo containerd-shim; fi
}

manual_rules() {
  local network=$ROOT/setup/network.env servers=$ROOT/setup/servers.env line id lan port
  local byte='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  [[ ! -L $ROOT/setup && -f $network && ! -L $network && -f $servers && ! -L $servers ]] || return 0
  while IFS= read -r line; do
    [[ $line =~ ^FORWARD_([a-z][a-z0-9-]{0,14})=manual$ ]] || continue
    id=${BASH_REMATCH[1]}
    lan=$(sed -n "s/^LAN_$id=//p" "$network")
    port=$(sed -nE "s/^(PORT|RETIRED)_$id=//p" "$servers")
    [[ $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 && $lan =~ ^($byte\.){3}$byte$ ]] || continue
    note manual_remove "$id" "$port" "$lan"
  done < "$network"
}

main() {
  local items left has_second=no
  while [ $# -gt 0 ]; do
    case $1 in
      --yes) ASSUME_YES=yes ;;
      --help) "usage_$ASTROCTL_LANG"; return ;;
      *) "usage_$ASTROCTL_LANG" >&2; die unknown_option "$1" ;;
    esac
    shift
  done
  # Never stop without a message, and never leave the games stopped.
  set -E
  trap 'printf "\n%s: %s\n" "${MESSAGES[error]}" "$(msg line_failed "$LINENO")" >&2' ERR
  trap leave EXIT
  [ "$(id -u)" -ne 0 ] || die not_root
  if [ "$ASSUME_YES" = no ] && ! { : </dev/tty; } 2>/dev/null; then die no_terminal; fi

  say check
  ASKPASS=$(mktemp)
  use_password "$ROOT/.env" "$ASKPASS"
  # A host can allow commands without a password but require one for sudo -v.
  sudo true || return 1
  inspect_cluster
  inspect_files
  find_astroctl
  if has_node2; then has_second=yes; fi
  questions
  items=$(plan)
  if [ -z "$items" ]; then note nothing; return; fi
  say plan
  printf '%s\n' "$items"
  manual_rules
  if [ -e "$ROOT/cluster" ] || [ -L "$ROOT/cluster" ]; then note cluster_stays "$ROOT/cluster"; fi
  if [ "$CLUSTER" = stopped ]; then note k3s_stopped; fi
  confirm ask_continue || { note cancelled; return; }

  # K3s may have started while the questions were open.
  if [ "$CLUSTER" != running ] && { k3s_on || { containers_run && ! is_node2; }; }; then die k3s_started; fi
  if [ "$BACKUP" = yes ]; then stop_games; back_up; fi
  # From here on, a stopped run is continued by running the script again.
  STOPPED=no
  if [ -n "$NODE2_DISTRO" ]; then say remove_node2 "$NODE2_DISTRO"; clean_up in_node2 bash -s; remove_task "$NODE2_DISTRO"; fi
  remove_context  # may need the kubectl of K3s
  say remove_k3s
  clean_up sudo bash -s
  say remove_files
  remove_files
  remove_node
  remove_task "${WSL_DISTRO_NAME:-}"

  if [ -d "$ROOT/backup" ]; then note backup_note "$ROOT/backup"; fi
  if [ -e "$ROOT/.env" ]; then note settings_note "$ROOT/.env"; fi
  left=$(leftovers | xargs)
  [ -z "$left" ] || die left "$left"
  say finished
  if [ "$has_second" = yes ] && [ -z "$NODE2_DISTRO" ]; then note node2_left; fi
  if [ "$WSL" = yes ]; then note wsl_note; fi
}

# Keep this last, so a download cut short runs nothing. Piped to bash, BASH_SOURCE is unset.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then main "$@"; fi
