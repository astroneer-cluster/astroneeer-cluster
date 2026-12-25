#!/usr/bin/env bash
# shellcheck source=/dev/null
# Run the sudo command of the agent instructions with a real password. It creates a user, so it runs only in a container.
set -euo pipefail
[ -e /.dockerenv ] || { echo 'Run this only in a disposable container. It creates a user.' >&2; exit 1; }
fail() { echo "FAIL: $*" >&2; exit 1; }
cd "$(dirname "$0")/../../.."
. /etc/os-release
# Since 25.10 the sudo of Ubuntu is sudo-rs. The package sudo alone brings the classic one.
packages=(sudo) want=/usr/bin/sudo
if dpkg --compare-versions "$VERSION_ID" ge 25.10; then packages+=(sudo-rs) want=sudo-rs; fi
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${packages[@]}" >/dev/null 2>&1
program=$(readlink -f "$(command -v sudo)")
[[ $program == *"$want"* ]] || fail "$PRETTY_NAME uses another sudo here: $program"
useradd -m -G sudo owner
password="it's \$a \"test\" \\1"
printf 'owner:%s\n' "$password" | chpasswd
home=/home/owner/.astroneer
install -d -o owner -m 700 "$home" "$home/.agents"
install -o owner -m 700 cli/agent/askpass.sh "$home/.agents/askpass"
line=$(grep '^SUDO_ASKPASS=' cli/agent/instructions.md)
[ "$(wc -l <<< "$line")" = 1 ] || fail 'the instructions have no command with sudo'
# The programs start one shell for each command, without a terminal.
as_owner() { setsid su owner -c "cd && bash -c '${line/journalctl -u k3s -n 50 --no-pager/$1}'" < /dev/null 2>&1; }

out=$(as_owner 'id -u') && fail "sudo works without a password: $out"
[[ $out == *'has not saved SUDO_PASSWORD'* ]] || fail "a missing password is not explained: $out"
printf 'SUDO_PASSWORD=%s\n' "$password" > "$home/.env"; chown owner "$home/.env"
chmod 644 "$home/.env"
out=$(as_owner 'id -u') && fail 'a password that others can read was used'
[[ $out == *'chmod 600'* ]] || fail "the wrong mode is not explained: $out"
chmod 600 "$home/.env"
[ "$(as_owner 'id -u')" = 0 ] || fail "sudo does not get the password: $(as_owner 'id -u')"
out=$(su owner -c "$home/.agents/askpass" 2>&1) && fail 'the password is printed without sudo'
[[ $out == 'Only sudo -A may run this program'* ]] || fail "wrong refusal without sudo: $out"
# A command that reads its input must not receive the password.
[ -z "$(as_owner cat)" ] || fail 'the command receives something'
echo "$program of $PRETTY_NAME gets the password of the user."
