import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const previous = JSON.parse(await readFile(path.join(root, 'reports', 'linux-services.json'), 'utf8'));
const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
const services = execFileSync('systemctl', ['is-active', 'filelab-api', 'filelab-worker', 'nginx', 'ssh'], { encoding: 'utf8' });
let health;
for (let i = 0; i < 100; i++) {
  try { const response = await fetch('http://127.0.0.1/api/health'); if (response.ok) { health = await response.json(); break; } } catch {}
  await delay(200);
}
assert.equal(health?.status, 'ok');
const job = await (await fetch(`http://127.0.0.1/api/jobs/${previous.checkpoint.id}`)).json();
assert.equal(job.state, 'succeeded');
const bytes = Buffer.from(await (await fetch('http://127.0.0.1' + previous.checkpoint.resultUrl)).arrayBuffer());
const sha256 = createHash('sha256').update(bytes).digest('hex');
assert.equal(sha256, previous.checkpoint.sha256);
const running = execFileSync('sqlite3', ['/var/lib/filelab/jobs.sqlite', "SELECT COUNT(*) FROM jobs WHERE state='running';"], { encoding: 'utf8' }).trim();
assert.equal(running, '0');
const apiPid = execFileSync('systemctl', ['show', 'filelab-api', '--value', '-p', 'MainPID'], { encoding: 'utf8' }).trim();
const workerPid = execFileSync('systemctl', ['show', 'filelab-worker', '--value', '-p', 'MainPID'], { encoding: 'utf8' }).trim();
const result = { time: new Date().toISOString(), bootIdBefore: previous.bootIdBefore, bootIdAfter: bootId,
  kernelBootIdChanged: bootId !== previous.bootIdBefore, services, health, checkpoint: previous.checkpoint,
  resultSha256: sha256, runningCount: Number(running), apiPid, workerPid,
  systemdStartup: execFileSync('journalctl', ['-u', 'filelab-api', '-u', 'filelab-worker', '-n', '30', '--no-pager', '-o', 'short-iso'], { encoding: 'utf8' }),
};
await writeFile(path.join(root, 'reports', 'linux-after-reboot.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ services, resultSha256: sha256, kernelBootIdChanged: result.kernelBootIdChanged }));
