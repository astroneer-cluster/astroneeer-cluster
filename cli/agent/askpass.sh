#!/bin/sh
# sudo -A gets the password of the user here, so that it appears in no command and no output.
file=${0%/*}/../.env
if ! mode=$(stat -c %a "$file" 2>/dev/null); then
  echo 'The user has not saved SUDO_PASSWORD in the file .env of the installation directory.' >&2; exit 1
fi
case $mode in
  400 | 600) sed -n 's/^SUDO_PASSWORD=//p' "$file" | head -n 1 | tr -d '\r' ;;
  *) echo "Other users can read the file .env. Run chmod 600 on it." >&2; exit 1 ;;
esac
