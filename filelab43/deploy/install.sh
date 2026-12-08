#!/usr/bin/env bash
# Dedicated teaching host. Run as root from this release directory.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'Run as root' >&2; exit 1; }
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
[[ $src != /opt/filelab && $src != /opt/filelab-* ]] || { echo 'Run from an unpacked source directory, outside /opt/filelab releases' >&2; exit 1; }
[[ -x /usr/local/bin/node ]] || { echo 'Install Node >=24 as /usr/local/bin/node first' >&2; exit 1; }
/usr/local/bin/node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; const d=new DatabaseSync(':memory:'); d.close()"
for tool in nginx npm curl sha256sum systemctl; do command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }; done
[[ -f $src/SHA256SUMS ]] || { echo 'Generate SHA256SUMS first: node tools/manifest.mjs' >&2; exit 1; }
(cd "$src" && sha256sum -c SHA256SUMS)
id filelab >/dev/null 2>&1 || useradd --system --home-dir /var/lib/filelab --shell /usr/sbin/nologin filelab
install -d -o filelab -g filelab -m 0750 /var/lib/filelab
release=$(mktemp -d /opt/filelab-release-XXXXXXXX)
for name in server.mjs worker.mjs process-job.mjs cli.mjs VERSION package.json package-lock.json SHA256SUMS README.md; do
    install -m 0644 "$src/$name" "$release/$name"
done
cp -r "$src/src" "$src/public" "$src/deploy" "$src/docs" "$release/"
(cd "$release" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
chown -R root:root "$release"
chmod -R u+rwX,go+rX,go-w "$release"
if [[ -e /opt/filelab && ! -L /opt/filelab ]]; then
    echo '/opt/filelab already exists as a real directory; migrate it explicitly first.' >&2; exit 1
fi
systemctl stop filelab-api.service filelab-worker.service 2>/dev/null || true
ln -sfn "$release" /opt/filelab
# Both code and static assets point at complete release directories.
install -d -o root -g root -m 0755 /var/www
if [[ -e /var/www/filelab && ! -L /var/www/filelab ]]; then
    echo '/var/www/filelab exists as a real directory; migrate it explicitly first.' >&2; exit 1
fi
ln -sfn "$release/public" /var/www/filelab
if [[ ! -e /etc/filelab.env ]]; then install -o root -g root -m 0600 "$src/deploy/filelab.env.example" /etc/filelab.env; fi
install -o root -g root -m 0644 "$src/deploy/filelab-api.service" "$src/deploy/filelab-worker.service" /etc/systemd/system/
install -o root -g root -m 0644 "$src/deploy/filelab.nginx" /etc/nginx/sites-available/filelab
ln -sfn /etc/nginx/sites-available/filelab /etc/nginx/sites-enabled/filelab
if [[ -L /etc/nginx/sites-enabled/default ]]; then unlink /etc/nginx/sites-enabled/default; fi
nginx -t
systemctl daemon-reload
systemctl enable --now filelab-api.service filelab-worker.service nginx.service
systemctl restart filelab-api.service filelab-worker.service
systemctl reload nginx
for i in {1..50}; do
    if curl -fsS http://127.0.0.1/api/health; then echo; echo "Installed $release"; exit 0; fi
    sleep 0.2
done
journalctl -u filelab-api -u filelab-worker -n 40 --no-pager
exit 1
