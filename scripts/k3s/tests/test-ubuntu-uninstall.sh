#!/usr/bin/env bash
# Check the questions, refusals and order of the Ubuntu uninstaller. Stubs stand in for the system, so nothing of it changes.
set -euo pipefail
# The questions read from the terminal. CI has none, so open one.
if ! { : </dev/tty; } 2>/dev/null; then exec script -qec "bash '$0'" /dev/null; fi
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export ASTROCTL_LANG=en
unset BACKUP REMOVE_NODE NODE2_DISTRO API_HOST WSL_DISTRO_NAME XDG_CONFIG_HOME
script=scripts/k3s/ubuntu-uninstall.sh

fail() { echo "FAIL: $*" >&2; exit 1; }
for tool in node kubectl; do command -v $tool >/dev/null || fail "$tool is required"; done

[[ $(bash -s -- --help < $script 2>&1) == 'Usage:'* ]] || fail 'the script does not run from a pipe'
[ -z "$(head -n -1 $script | bash -s -- --help 2>&1)" ] || fail 'a truncated script ran'
[[ $(ASTROCTL_LANG=KR bash $script --help) == '사용법:'* && $(ASTROCTL_LANG=ja bash $script --help) == '使い方:'* ]] || fail 'the help ignores the language'
out=$(bash $script --nope 2>&1) && fail 'an unknown option was accepted'
[[ $out == *': --nope' ]] || fail 'the unknown option is not named'
node scripts/k3s/tests/script-messages.mjs $script || fail 'messages differ between languages'
# Both downloads have to work alone, so they repeat these functions.
for helper in choose_language msg say show note stop die use_password; do
  [ "$(source scripts/k3s/ubuntu-setup.sh; declare -f $helper)" = "$(source scripts/k3s/ubuntu-uninstall.sh; declare -f $helper)" ] || fail "$helper differs from the installer"
done

# A computer with a running game, a stopped one and the files of the installer.
# Every command that could change the system goes to the log instead.
new_world=$tmp/home/.astroneer/storage/pvc-1_astro-servers_saved-base-0
old_world=$tmp/k3s/pvc-2_astro-servers_saved-moon-0
new_home() {
  rm -rf "${tmp:?}/home" "${tmp:?}/k3s" "${tmp:?}/log"
  mkdir -p "$tmp/home/.astroneer"/{setup,pki,site/cluster} "$tmp/home/astro-pki" "$tmp/home/.kube/cache" \
    "$new_world/world" "$old_world/world"
  echo old > "$new_world/world/a.savegame"
  echo old > "$old_world/world/b.savegame"
  echo '{"url":"https://astro.uninstall.test","tokenFile":"x"}' > "$tmp/home/.astroneer/auth.json"
  printf 'alias a=b\nexport KUBECONFIG=~/.kube/config\n' | tee "$tmp/home/.bashrc" > "$tmp/home/.zshrc"
  mkdir -p "$tmp/home/.config/fish/conf.d"
  echo 'set -q KUBECONFIG; or set -gx KUBECONFIG ~/.kube/config' > "$tmp/home/.config/fish/conf.d/astroctl.fish"
  printf 'apiVersion: v1\ncontexts:\n- context:\n    cluster: default\n    user: default\n  name: astroneer\n' > "$tmp/home/.kube/config"
  # astroctl init writes these and lists them.
  local file agents=(AGENTS.md CLAUDE.md .agents/askpass .{agents,claude}/skills/astroneer-{monitor,manage,setup,cluster}/SKILL.md)
  (cd "$tmp/home/.astroneer"; mkdir -p .{agents,claude}/skills/astroneer-{monitor,manage,setup,cluster}
    for file in "${agents[@]}"; do echo "$file" > "$file"; done; sha256sum "${agents[@]}" > .agents/astroctl.sha256)
  : > "$tmp/log"
}
on_test_files() { [[ ${!#} == "$tmp"/* ]] && "$@"; }
uninstall() (  # stubs options...
  HOME=$tmp/home
  source scripts/k3s/ubuntu-uninstall.sh
  STORAGES=("$ROOT/storage" "$tmp/k3s") WSL=no CTX=astroneer
  foreign='' active=active
  id() { echo 1000; }
  sudo() {
    case $1 in
      -v) return 1 ;;
      true) ;;
      find | du) "$@" ;;
      tar) echo "sudo tar $2" >> "$tmp/log"; "$@" ;;
      test) on_test_files "$@" ;;
      *) echo "sudo $*" >> "$tmp/log" ;;
    esac
  }
  systemctl() { echo "$active"; [ "$active" = active ]; }
  containers_run() { return 1; }
  has_node() { return 1; }
  NPM_ROOT=$tmp/usr-local
  has_agent() { return 1; }
  other_kubernetes() { return 0; }
  clean_up() { echo "clean_up $*" >> "$tmp/log"; if [ "$1" = sudo ]; then rm -r "$tmp/home/.astroneer/storage"; fi; }
  k() {
    case $* in
      *custom-columns*) printf 'kube-system\nastro-servers\n%s\n' "$foreign" ;;
      *'get statefulsets'*) echo 'base ' ;;
      *'get deployment astro-router-control'*) echo 1 ;;
      *'get persistentvolumeclaims'*) echo 'saved-base-0 saved-moon-0 ' ;;
      *' scale '*) echo "k $*" >> "$tmp/log"
        # The game saves once more while it shuts down.
        if [[ $* == *'statefulset base --replicas=0' ]]; then echo new > "$new_world/world/a.savegame"; fi ;;
    esac
  }
  stubs=$1; shift
  eval "$stubs"
  main "$@"
)
# In a condition Bash would ignore every error that stops the real script, so keep the result instead.
run() {
  set +e
  (set -e; uninstall "$@") > "$tmp/out" 2>&1
  code=$?
  set -e
  out=$(cat "$tmp/out")
}
succeeds() { run "$@"; [[ $code = 0 && $out != *'The command on line'* ]] || fail "the removal failed ($code): $out"; }
is_refused() { run "$@"; [ "$code" != 0 ] || fail "not refused: $out"; }
untouched() {  # case
  ! grep -qE 'clean_up|sudo rm' "$tmp/log" && [ -d "$tmp/home/.astroneer/pki" ] && [ -e "$tmp/home/.kube/config" ] &&
    [ -e "$new_world/world/a.savegame" ] && [ -e "$old_world/world/b.savegame" ] &&
    [ -z "$(find "$tmp/home" -name 'worlds-*')" ] || fail "$1: something was deleted"
}
refuses() {  # expected-text stubs
  new_home
  is_refused "$2" --yes
  [[ $out == *"$1"* && $out == *'Nothing was deleted.'* ]] || fail "'$1' is not explained: $out"
  untouched "$1"
}

refuses "Other nodes still belong to this cluster: node-2 node-3." 'eval "$(declare -f k | sed "s/^k /own_k /")"; k() { case $* in *"get nodes"*) echo "node-2 node-3" ;; *) own_k "$@" ;; esac; }'

refuses_first() { refuses "$@"; ! grep -q scale "$tmp/log" || fail "$1: a game was stopped"; }

# Manual router rules remain on the router when the local files are removed.
new_home
printf 'PORT_base=8777\nPORT_moon=8778\n' > "$tmp/home/.astroneer/setup/servers.env"
printf 'FORWARD_base=manual\nLAN_base=192.168.0.7\nFORWARD_moon=upnp\nLAN_moon=192.168.0.8\n' > "$tmp/home/.astroneer/setup/network.env"
succeeds 'upnpc() { fail "unexpected gateway command"; }' --yes
[[ $out == *'base'*'UDP 8777 → 192.168.0.7:8777'* && $out != *'UDP 8778'* ]] || fail 'manual removal details'

# The file with the settings and the password for sudo belongs to the user.
new_home; echo SUDO_PASSWORD=x > "$tmp/home/.astroneer/.env"
# shellcheck disable=SC2016
succeeds 'use_password() { echo "password from $1" >> "$tmp/log"; }' --yes
[ "$(head -n 1 "$tmp/log")" = "password from $tmp/home/.astroneer/.env" ] || fail 'sudo does not get the password first'
[[ -s $tmp/home/.astroneer/.env && $out == *"stay in $tmp/home/.astroneer/.env"* ]] || fail "the settings of the user: $out"

new_home
succeeds '' --yes
[[ $out == *'World base ('*'after a backup'*'World moon ('* && $out == *'Everything was removed'* ]] || fail "the plan is incomplete: $out"
want='k -n astro-router scale deployment astro-router-control --replicas=0
k -n astro-servers scale statefulset base --replicas=0
sudo tar -cz
sudo tar --compare
clean_up sudo bash -s'
[ "$(cat "$tmp/log")" = "$want" ] || fail "wrong order: $(cat "$tmp/log")"
[ "$(cd "$tmp/home" && find . -mindepth 1 -maxdepth 2 | LC_ALL=C sort | tr '\n' ' ')" = './.astroneer ./.astroneer/backup ./.bashrc ./.config ./.config/fish ./.zshrc ' ] || fail "left in the home folder: $(ls -A "$tmp/home")"
[ "$(cat "$tmp/home/.bashrc" "$tmp/home/.zshrc")" = $'alias a=b\nalias a=b' ] || fail '.bashrc or .zshrc is wrong'
[ -z "$(find "$tmp/home/.config" -type f)" ] || fail 'the setting for fish is left'
[[ $out == *"in $tmp/home/.bashrc"*"in $tmp/home/.zshrc"*'conf.d/astroctl.fish'* ]] || fail "the settings of the shells are not in the plan: $out"
file=$(find "$tmp/home/.astroneer/backup" -name 'worlds-*.tar.gz')
[ "$(tar -xzOf "$file" pvc-1_astro-servers_saved-base-0/world/a.savegame)" = new ] || fail 'the backup is older than the last save'
[ "$(tar -xzOf "$file" pvc-2_astro-servers_saved-moon-0/world/b.savegame)" = old ] || fail 'the backup misses the world in the old folder'
[[ $out == *"stay in $tmp/home/.astroneer/backup."* && $out != *'has other files'* ]] || fail 'the place of the backup is not named'
[ "$(stat -c %a "$file")" = 600 ] || fail 'other users can read the backup'

# Whatever goes wrong before the removal, the worlds stay and the game runs again.
resumed='k -n astro-servers scale statefulset base --replicas=1
k -n astro-router scale deployment astro-router-control --replicas=1'
for broken in 'back_up() { mkdir -p "$ROOT/backup"; PART=$ROOT/backup/worlds-1.tar.gz.part; : > "$PART"; die backup_failed; }' \
  'sudo() { case $1 in find | du) "$@" ;; tar) return 2 ;; test) on_test_files "$@" ;; esac; }' \
  'pods_gone() { [ "$2" != astro-servers ]; }'; do
  refuses 'Nothing was deleted.' "$broken"
  [ "$(tail -n 2 "$tmp/log")" = "$resumed" ] || fail "the game stays stopped after: $broken"
done
refuses_first 'namespaces: default shop.' "foreign=\$'shop\ndefault'"
refuses_first 'K3s does not answer' 'answers() { return 1; }'
refuses_first 'K3s does not answer' 'active=inactive; containers_run() { return 0; }'
# K3s takes a while after the computer started, and may come up while the questions are open.
refuses_first 'namespaces: shop.' 'active=activating; foreign=shop'
refuses_first 'K3s started in the meantime' 'active=inactive; confirm() { active=activating; }'
refuses_first 'belongs to a cluster of somebody else' 'active=inactive; has_agent() { return 0; }; containers_run() { return 0; }'
new_home
is_refused 'mv "$old_world" "$tmp/elsewhere"' --yes
[[ $out == *'The files of saved-moon-0 are not in'*'Nothing was deleted.'* ]] || fail "the missing world is not named: $out"
if grep -qE 'scale|clean_up' "$tmp/log"; then fail 'a missing world changed something'; fi
rm -r "$tmp/elsewhere"

new_home
BACKUP=maybe is_refused '' --yes
[[ $out == *'BACKUP: answer yes or no.'* ]] || fail 'the wrong setting is not named'
untouched 'a wrong setting'
is_refused 'id() { echo 0; }' --yes
untouched 'a run as root'

# Without a backup the plan says so, and no game has to stop first.
BACKUP=no succeeds '' --yes
[[ $out == *'World base ('*'permanently and without a backup'* ]] || fail 'the loss of a world is not announced'
[ "$(cat "$tmp/log")" = 'clean_up sudo bash -s' ] || fail 'a removal without a backup touches the games'

# The questions come before the plan, and only the last answer starts the removal.
new_home
ask_run() {  # answers...
  succeeds 'has_node() { return 0; }; other_packages() { echo yarn; }
    read() {
      if [ "${!#}" != answer ]; then builtin read "$@"; return; fi
      echo "asked: $2"; answer=${replies[0]}; replies=("${replies[@]:1}")
    }
    replies=("$@"); set --' "$@"
}
ask_run what '' '' n
[[ $out == *'asked: Back up the worlds (base moon)'*'what: answer yes or no.'*'asked: Back up'*'use this Node.js: yarn'*'asked: Also remove Node.js'*'will be deleted'*'asked: Delete all of this?'*'Cancelled.'* ]] || fail "the questions are wrong: $out"
[[ $out == *'after a backup'* && $out != *'    Node.js in /usr/local'* ]] || fail "the defaults are wrong: $out"
untouched 'a cancelled run'
ask_run no yes y
[[ $out == *'without a backup'*'    Node.js in /usr/local'*'asked: Delete'*'Everything was removed'* ]] || fail "the answers are not used: $out"
grep -qF 'sudo rm -rf /usr/local/lib/node_modules/npm' "$tmp/log" || fail 'Node.js stays after a yes'

# Only leftovers, for example after k3s-uninstall.sh.
new_home; rm -r "$tmp/k3s" "$tmp/home/.astroneer/storage"
succeeds 'active=inactive; clean_up() { :; }' --yes
[[ $out != *World* && $out != *'K3s and everything'* && ! -e $tmp/home/.astroneer && ! -e $tmp/home/astro-pki ]] || fail "wrong removal of leftovers: $out"
succeeds 'active=inactive' --yes
[[ $out == *'Nothing of the installation was found.'* ]] || fail "a second run finds something: $out"

# K3s is gone, but the worlds are still in ~/.astroneer.
new_home; rm -r "$tmp/k3s"
succeeds 'active=inactive' --yes
[[ $out == *'World base ('*'after a backup'* && -n $(find "$tmp/home/.astroneer/backup" -name 'worlds-*.tar.gz') ]] || fail 'a world without K3s is not backed up'

# Files of somebody else stay.
new_home; echo mine > "$tmp/home/.astroneer/notes"
BACKUP=no succeeds '' --yes
[[ $out == *"$tmp/home/.astroneer has other files"* && $(ls -A "$tmp/home/.astroneer") = notes ]] || fail 'a file of the user is gone'
# The installer stages its files in site/cluster. A cluster folder next to it comes from astroctl or the user and may hold older worlds.
keeps_cluster() {  # what is in the folder
  local before
  sums() { find "$tmp/home/.astroneer/cluster/" -type f -exec sha256sum {} + 2>/dev/null || true; }
  before=$(sums)
  BACKUP=no succeeds '' --yes
  [ -n "$before" ] && [ "$(sums)" = "$before" ] || fail "$1: the cluster folder was changed"
  [[ $out == *'will be deleted'*"folder stays, because this installer did not create it: $tmp/home/.astroneer/cluster"*'==>'* && $out != *"    $tmp/home/.astroneer/cluster"$'\n'* ]] || fail "$1: the plan does not say that the cluster folder stays: $out"
  [ "$(ls -A "$tmp/home/.astroneer")" = cluster ] || fail "$1: other files are left: $(ls -A "$tmp/home/.astroneer")"
}
new_home; mkdir "$tmp/home/.astroneer/cluster"; cp -r deploy scripts "$tmp/home/.astroneer/cluster/"
keeps_cluster 'files of astroctl cluster install'
new_home; mkdir -p "$tmp/home/.astroneer/cluster/runtime/old"; echo old > "$tmp/home/.astroneer/cluster/runtime/old/a.savegame"
keeps_cluster 'an older world'
new_home; mkdir "$tmp/elsewhere"; echo old > "$tmp/elsewhere/a.savegame"; ln -s "$tmp/elsewhere" "$tmp/home/.astroneer/cluster"
keeps_cluster 'a link'
[ -L "$tmp/home/.astroneer/cluster" ] || fail 'the link is gone'
rm -r "$tmp/elsewhere" "$tmp/k3s"
succeeds 'active=inactive' --yes
[[ $out == *'Nothing of the installation was found.'* ]] && [ -L "$tmp/home/.astroneer/cluster" ] || fail "a cluster folder counts as an installation: $out"
# A world in it may also change after the plan. Earlier backups stay as well.
new_home; mkdir "$tmp/home/.astroneer"/{cluster,backup}; echo old | tee "$tmp/home/.astroneer/cluster/a.savegame" > "$tmp/home/.astroneer/backup/earlier.tar.gz"
BACKUP=no succeeds 'clean_up() { echo late > "$ROOT/cluster/a.savegame"; if [ "$1" = sudo ]; then rm -r "$ROOT/storage"; fi; }' --yes
[ "$(cat "$tmp/home/.astroneer/cluster/a.savegame" "$tmp/home/.astroneer/backup/earlier.tar.gz" | xargs)" = 'late old' ] || fail 'a world that changed after the plan or an earlier backup is gone'
[ ! -e "$tmp/home/.astroneer/site" ] || fail 'the files of the installer are left'
new_home; echo 'my rule' >> "$tmp/home/.astroneer/.claude/skills/astroneer-manage/SKILL.md"
mkdir "$tmp/home/.astroneer/.agents/skills/mine"; echo mine | tee "$tmp/home/.astroneer/.agents/skills/mine/SKILL.md" "$tmp/home/.astroneer/.env" > "$tmp/outside"
(cd "$tmp/home/.astroneer"; sha256sum .env .agents/skills/mine/SKILL.md ../../outside .agents/skills/../../../../outside >> .agents/astroctl.sha256)
BACKUP=no succeeds '' --yes
[ "$(cd "$tmp/home/.astroneer" && find . -type f | LC_ALL=C sort | xargs)" = './.agents/skills/mine/SKILL.md ./.claude/skills/astroneer-manage/SKILL.md ./.env' ] && [ -e "$tmp/outside" ] ||
  fail "wrong agent files are left: $(find "$tmp/home/.astroneer" -type f)"
# The backup takes time, and somebody may change a file meanwhile.
new_home
succeeds 'clean_up() { echo late >> "$ROOT/AGENTS.md"; if [ "$1" = sudo ]; then rm -r "$tmp/home/.astroneer/storage"; fi; }' --yes
grep -qx late "$tmp/home/.astroneer/AGENTS.md" && [ ! -e "$tmp/home/.astroneer/CLAUDE.md" ] || fail 'a file changed after the plan is gone'
new_home; echo 'set -gx EDITOR vi' >> "$tmp/home/.config/fish/conf.d/astroctl.fish"
BACKUP=no succeeds '' --yes
grep -q EDITOR "$tmp/home/.config/fish/conf.d/astroctl.fish" || fail 'a changed file for fish was removed'
new_home
export KUBECONFIG=$tmp/home/.kube/config
kubectl config set-cluster work --server=https://work.test >/dev/null
kubectl config set-cluster default --server=https://127.0.0.1:6443 >/dev/null
kubectl config set-context work --cluster=work --user=me >/dev/null
kubectl config use-context astroneer >/dev/null
unset KUBECONFIG
BACKUP=no succeeds '' --yes
[ "$(kubectl --kubeconfig "$tmp/home/.kube/config" config get-contexts -o name)" = work ] || fail 'the wrong context was removed'
! grep -qE 'default|current-context: astro' "$tmp/home/.kube/config" || fail 'settings of the cluster are left'
[[ $out != *'The line "export'* ]] && [ "$(grep -rl KUBECONFIG "$tmp/home/.bashrc" "$tmp/home/.zshrc" "$tmp/home/.config" | wc -l)" = 3 ] || fail 'the kubeconfig in use is no longer set'
# Here another context also uses the cluster, but not the user.
new_home
export KUBECONFIG=$tmp/home/.kube/config
kubectl config set-cluster default --server=https://127.0.0.1:6443 >/dev/null
kubectl config set-credentials default --token=old >/dev/null
kubectl config set-context lab --cluster=default --user=me >/dev/null
unset KUBECONFIG
BACKUP=no succeeds '' --yes
grep -q 'server: https://127.0.0.1:6443' "$tmp/home/.kube/config" || fail 'the cluster of another context was removed'
if grep -q 'token: old' "$tmp/home/.kube/config"; then fail 'the user of the cluster is left'; fi
[ "$(HOME=$tmp/home API_HOST=localhost; source scripts/k3s/ubuntu-uninstall.sh; inspect_files; echo "$API_HOST")" = '' ] || fail 'the entry of localhost would be removed'

# WSL: the second distribution goes first, and both automatic starts end.
wsl='WSL=yes CTX=astroneer WSL_DISTRO_NAME=Ubuntu
  has_node2() { return 0; }
  wsl.exe() { echo "wsl $*" >> "$tmp/log"; [ "$2" = Node2 ]; }
  powershell.exe() { echo "powershell $4" >> "$tmp/log"; if [[ $4 == *"Get-ScheduledTask |"* ]]; then echo found; fi; }'
new_home
BACKUP=no NODE2_DISTRO=Node2 succeeds "$wsl" --yes
[[ $out == *'Node 2 in the distribution Node2'*'Astroneer WSL Ubuntu'*'Astroneer WSL Node2'*'wsl.exe --shutdown'* ]] || fail "the plan on WSL is incomplete: $out"
[ "$(grep clean_up "$tmp/log")" = $'clean_up in_node2 bash -s\nclean_up sudo bash -s' ] || fail 'the nodes are removed in the wrong order'
[ "$(grep -oE "clean_up [a-z_0-9]+|'[^']+'; .t . Stop" "$tmp/log" | sed "s/; .*//" | xargs)" = 'clean_up in_node2 Astroneer WSL Node2 clean_up sudo Astroneer WSL Ubuntu' ] || fail "an automatic start is left: $(cat "$tmp/log")"
new_home
BACKUP=no succeeds "$wsl" --yes
[[ $out == *'did not remove node 2.'* ]] || fail 'the remaining node 2 is not mentioned'
new_home
NODE2_DISTRO=Other is_refused "$wsl" --yes
[[ $out == *'Other is not a distribution with node 2.'* ]] || fail 'the wrong distribution is not named'
untouched 'a wrong distribution'
# The same command again, after node 2 is gone.
new_home
BACKUP=no NODE2_DISTRO=Node2 succeeds "$wsl"'; wsl.exe() { [ "$2 $8" = "Node2 true" ]; }' --yes
[[ $out == *'Node2 is not a distribution with node 2.'* && $(grep clean_up "$tmp/log") = 'clean_up sudo bash -s' ]] || fail "a removed node 2 is wrong: $out"
# In the distribution of node 2 the containers of the agent still run.
new_home; rm -r "$tmp/k3s" "$tmp/home/.astroneer/storage"
succeeds 'active=inactive; has_agent() { return 0; }; is_node2() { return 0; }; clean_up() { echo cleaned >> "$tmp/log"; }; containers_run() { ! grep -q cleaned "$tmp/log"; }' --yes
[ "$(cat "$tmp/log")" = cleaned ] || fail 'node 2 is not removed from its own distribution'

# A copy of the installer in /usr/local, and one of another Node.js that comes first in the PATH.
new_home
for root in usr-local node; do
  module=$tmp/$root/lib/node_modules/@mirolab/astroctl
  mkdir -p "$module/dist" "$tmp/$root/bin"; printf '#!/bin/sh\n' > "$module/dist/cli.js"; chmod +x "$module/dist/cli.js"
  ln -s ../lib/node_modules/@mirolab/astroctl/dist/cli.js "$tmp/$root/bin/astroctl"
done
BACKUP=no PATH=$tmp/node/bin:$PATH succeeds 'sudo() {
  case "$1 ${!#}" in "rm $tmp/node/"* | "rm $tmp/usr-local/"* | "rmdir $tmp/node/"* | "rmdir $tmp/usr-local/"* | du* | find*) "$@" ;; test*) on_test_files "$@" ;; esac
}' --yes
for root in usr-local node; do
  [[ $out == *"    $tmp/$root/lib/node_modules/@mirolab/astroctl"* && ! -e $tmp/$root/lib/node_modules/@mirolab && ! -L $tmp/$root/bin/astroctl ]] ||
    fail "astroctl in $root is left: $out"
done
echo 'Ubuntu uninstall checks passed.'
