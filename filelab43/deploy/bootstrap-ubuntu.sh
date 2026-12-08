#!/usr/bin/env bash
# Installs prerequisites only; it does not change SSH authentication settings.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'Run as root' >&2; exit 1; }
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y nginx openssh-server curl ca-certificates xz-utils sqlite3
case $(uname -m) in x86_64) arch=linux-x64 ;; aarch64) arch=linux-arm64 ;; *) echo 'Unsupported architecture'; exit 1 ;; esac
if [[ ! -x /usr/local/bin/node ]]; then
    temp=$(mktemp -d)
    cd "$temp"
    base=https://nodejs.org/download/release/latest-v24.x
    curl -fsSLO "$base/SHASUMS256.txt"
    archive=$(awk -v arch="$arch" '$2 ~ ("-" arch "\\.tar\\.xz$") {print $2}' SHASUMS256.txt)
    [[ $archive =~ ^node-v24\.[0-9]+\.[0-9]+-linux-(x64|arm64)\.tar\.xz$ ]]
    curl -fsSLO "$base/$archive"
    grep "  $archive$" SHASUMS256.txt > selected.sha256
    sha256sum -c selected.sha256
    install -d -m 0755 /opt/node24
    tar -xJf "$archive" -C /opt/node24 --strip-components=1
    ln -sfn /opt/node24/bin/node /usr/local/bin/node
    ln -sfn /opt/node24/bin/npm /usr/local/bin/npm
    ln -sfn /opt/node24/bin/npx /usr/local/bin/npx
fi
/usr/local/bin/node --version
/usr/local/bin/npm --version
systemctl enable --now ssh.service
