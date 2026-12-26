#!/bin/sh
# sudo -A gets the password of the user here, so that it appears in no command and no output.
stop() { echo "$1" >&2; exit 1; }
file=${0%/*}/../.env
case $(cat "/proc/$PPID/comm" 2>/dev/null) in
  sudo | sudo-rs) ;;
  *) stop 'Only sudo -A may run this program, because it prints the password.' ;;
esac
mode=$(stat -Lc %a "$file" 2>/dev/null) || stop 'The user has not saved SUDO_PASSWORD in the file .env of the installation directory.'
case $mode in
  400 | 600) ;;
  *) stop 'Other users can read the file .env. Run chmod 600 on it.' ;;
esac
password=$(sed -n 's/^SUDO_PASSWORD=//p' "$file" | tail -n 1 | tr -d '\r')
[ -n "$password" ] || stop 'The file .env has no line that starts with SUDO_PASSWORD= and has a value.'
printf '%s\n' "$password"
