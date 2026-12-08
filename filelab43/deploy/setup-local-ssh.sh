#!/usr/bin/env bash
# Only an explicitly supplied PUBLIC key is installed. No password is generated.
set -euo pipefail
[[ $(id -u) == 0 && $# == 1 ]] || { echo 'Usage (root): bash setup-local-ssh.sh PUBLIC_KEY_FILE' >&2; exit 1; }
pub=$(cat -- "$1")
[[ $pub == ssh-ed25519\ * && $pub != *$'\n'* ]] || { echo 'Expected one ed25519 public key' >&2; exit 1; }
install -d -o root -g root -m 0700 /root/.ssh
touch /root/.ssh/authorized_keys
chown root:root /root/.ssh/authorized_keys
chmod 0600 /root/.ssh/authorized_keys
if ! grep -Fxq -- "$pub" /root/.ssh/authorized_keys; then printf '\n%s\n' "$pub" >> /root/.ssh/authorized_keys; fi
printf '%s\n' 'PermitRootLogin prohibit-password' > /etc/ssh/sshd_config.d/30-filelab-local.conf
sshd -t
sshd -T | grep '^permitrootlogin '
systemctl restart ssh.service
