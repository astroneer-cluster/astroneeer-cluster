#!/usr/bin/env bash
# Invoked via stdin only in the dedicated host test machine.
set -euo pipefail
name=$1
architecture=$2
action=$3
marker=/etc/astroneer-k3s-test
source_dir=/tmp/astro-source
fail() { echo "FAIL: $*" >&2; exit 1; }

if [ "$action" = bootstrap ]; then
  # The new WSL distribution starts as root. Set up an unprivileged installer user.
  [ "$(id -u)" = 0 ] && [ "$WSL_DISTRO_NAME" = "$name" ] || fail 'unexpected WSL distribution'
  [ ! -e "$marker" ] || fail 'machine already initialized'
  useradd -m -s /bin/bash astrotest
  printf 'astrotest ALL=(ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/astrotest
  chmod 440 /etc/sudoers.d/astrotest
  printf '[boot]\nsystemd=true\n[user]\ndefault=astrotest\n' > /etc/wsl.conf
  exit
fi

[ "$(id -u)" != 0 ] || fail 'the installer needs a regular user'
if [ "$action" = create ]; then
  [ ! -e "$marker" ] && [ ! -e "$HOME/.astroneer" ] && [ ! -e /etc/rancher/k3s ] || fail 'machine is not fresh'
  printf '%s\n' "$name" | sudo -n tee "$marker" >/dev/null
fi
[ "$(cat "$marker")" = "$name" ] || fail 'machine ownership check failed'
if [ "$action" = uninstall ]; then
  if [ -e /etc/systemd/system/k3s.service ]; then
    sudo systemctl start k3s
    ASTROCTL_LANG=en bash "$source_dir/scripts/k3s/ubuntu-uninstall.sh" --yes
    [ ! -e /etc/systemd/system/k3s.service ] || fail 'K3s is still installed'
  else
    # Preflight creates setup before installing K3s. Keep partial installations for inspection.
    for path in /usr/local/bin/k3s /usr/local/bin/k3s-uninstall.sh /etc/rancher/k3s /var/lib/rancher/k3s; do
      [ ! -e "$path" ] || fail 'K3s files remain without a service'
    done
    if [ -d "$HOME/.astroneer" ]; then
      remaining=$(find "$HOME/.astroneer" -mindepth 1 ! -path "$HOME/.astroneer/setup" -print -quit)
      [ -z "$remaining" ] || fail 'site files remain without a K3s service'
    fi
  fi
  exit
fi

case "$architecture:$(uname -m)" in
  x64:x86_64|arm64:aarch64) ;;
  *) fail "unexpected guest architecture: $(uname -m)" ;;
esac
grep -qx ID=ubuntu /etc/os-release && grep -qx 'VERSION_ID="24.04"' /etc/os-release || fail 'Ubuntu 24.04 required'
[ "$(ps -p 1 -o comm=)" = systemd ] || fail 'systemd is not running'
if [ "$action" = status ]; then
  uname -m
  if [ -e /etc/systemd/system/k3s.service ]; then
    systemctl is-active k3s
    sudo k3s kubectl get nodes
  else
    echo 'K3s not installed'
  fi
  exit
fi
if [ "$action" = prepare ]; then
  [ ! -e "$source_dir" ] || fail 'test already started. Inspect the machine or delete it before repeating.'
  # WSL distributions share ports. Never stop a service in another distribution.
  listeners=$(ss -lntH)
  if awk '$4 ~ /:(80|443|6443|10250)$/ {busy=1} END {exit !busy}' <<< "$listeners"; then
    fail 'another service is using a required port (80, 443, 6443 or 10250)'
  fi
  mkdir -m 700 "$source_dir"
elif [ "$action" = test ]; then
  cd "$source_dir"
  bash scripts/k3s/tests/test-host-site.sh "$architecture"
fi
