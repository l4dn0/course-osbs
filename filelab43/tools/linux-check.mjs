// Run as root on the dedicated installed teaching host, not on a shared server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
if (process.getuid?.() !== 0) throw new Error('Run as root on the dedicated teaching host.');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output = path.join(root, 'reports', 'linux-services.json');
const original = await readFile('/etc/filelab.env', 'utf8');
const report = { startedAt: new Date().toISOString(), platform: process.platform, node: process.version,
  os: await readFile('/etc/os-release', 'utf8'), scenarios: [], outcome: 'incomplete' };
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', timeout: 20000 }).trim();
const systemctl = (...args) => run('systemctl', args);
const add = (name, facts) => report.scenarios.push({ name, time: new Date().toISOString(), ...facts });
const base = 'http://127.0.0.1';
async function request(url, options, status = 200) {
  const response = await fetch(base + url, { ...options, signal: AbortSignal.timeout(10000) });
  const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data;
}
async function until(fn, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { const result = await fn(); if (result) return result; } catch {} await delay(50); }
  throw new Error('Condition timeout');
}
const get = id => request(`/api/jobs/${id}`);
const final = id => until(async () => { const job = await get(id); return ['succeeded','failed'].includes(job.state) && job; });
async function submit(bytes) {
  const data = new FormData();
  data.append('files', new Blob([bytes]), 'spans.json'); data.append('params', '{}');
  return request('/api/jobs', { method: 'POST', body: data }, 202);
}
async function configure(limit, testDelay = 2000) {
  const stripped = original.split('\n').filter(line => !/^(CONCURRENCY|TEST_DELAY_MS)=/.test(line)).join('\n');
  await writeFile('/etc/filelab.env', `${stripped}\nCONCURRENCY=${limit}\nTEST_DELAY_MS=${testDelay}\n`, { mode: 0o600 });
  systemctl('restart', 'filelab-worker');
  await delay(250);
}
try {
  report.health = await until(() => request('/api/health')); assert.equal(report.health.topic, '43');
  report.services = systemctl('show', 'filelab-api', 'filelab-worker', '-p', 'User', '-p', 'MainPID', '-p', 'KillMode', '-p', 'ActiveState', '-p', 'UnitFileState');
  report.enabled = systemctl('is-enabled', 'filelab-api', 'filelab-worker', 'nginx', 'ssh');
  report.permissions = run('stat', ['-c', '%U:%G %a %n', '/opt/filelab/', '/var/www/filelab/', '/var/lib/filelab', '/etc/filelab.env']);
  assert.equal(run('runuser', ['-u', 'filelab', '--', 'sh', '-c', 'test ! -w /opt/filelab/server.mjs && test ! -w /etc/filelab.env && test -w /var/lib/filelab && echo rights_ok']), 'rights_ok');
  report.hashes = execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: '/opt/filelab', encoding: 'utf8', timeout: 20000 }).trim();
  add('Nginx, непривилегированные службы, права и версия файлов', { passed: true });

  const fixture = await readFile(path.join(root, 'public', 'example.json'));
  const first = await final((await submit(fixture)).id); assert.equal(first.state, 'succeeded');
  const downloaded = await fetch(base + first.results[0].url); const bytes = Buffer.from(await downloaded.arrayBuffer());
  assert.equal(bytes.length, first.results[0].size); assert.equal(JSON.parse(bytes).roots[0].selfTime, 4);
  report.checkpoint = { id: first.id, sha256: createHash('sha256').update(bytes).digest('hex'), resultUrl: first.results[0].url };
  add('Контрольный случай через Nginx и полное скачивание', { job: first, sha256: report.checkpoint.sha256 });

  for (const limit of [1, 2]) {
    await configure(limit);
    const ids = []; for (let i = 0; i < 4; i++) ids.push((await submit(fixture)).id);
    let peak = 0;
    await until(async () => {
      const all = await Promise.all(ids.map(get));
      peak = Math.max(peak, all.filter(x => x.state === 'running').length);
      assert.ok(peak <= limit);
      assert.equal((await request('/api/health')).status, 'ok');
      return all.every(x => x.state === 'succeeded');
    }, 25000);
    assert.equal(peak, limit);
    const jobs = await Promise.all(ids.map(get));
    for (const point of jobs.map(x => Date.parse(x.startedAt))) {
      assert.ok(jobs.filter(x => Date.parse(x.startedAt) <= point && Date.parse(x.finishedAt) > point).length <= limit);
    }
    add(`Лимит ${limit}, четыре задания, API доступен во время обработки`, { peak, jobs: jobs.map(x => ({ id: x.id,
      createdAt: x.createdAt, startedAt: x.startedAt, finishedAt: x.finishedAt,
      waitMs: Date.parse(x.startedAt) - Date.parse(x.createdAt), workMs: Date.parse(x.finishedAt) - Date.parse(x.startedAt) })) });
  }
  await configure(1);
  const independent = await submit(fixture);
  await until(async () => (await get(independent.id)).state === 'running');
  const workerPid = systemctl('show', 'filelab-worker', '--value', '-p', 'MainPID');
  systemctl('restart', 'filelab-api'); await until(() => request('/api/health'));
  assert.equal(systemctl('show', 'filelab-worker', '--value', '-p', 'MainPID'), workerPid);
  assert.equal((await final(independent.id)).state, 'succeeded');
  assert.equal((await get(first.id)).state, 'succeeded');
  add('Restart API не меняет PID worker и сохраняет обработку/историю', { id: independent.id, workerPid });
  systemctl('stop', 'filelab-worker');
  const waiting = await submit(fixture); assert.equal((await get(waiting.id)).state, 'queued');
  systemctl('start', 'filelab-worker'); assert.equal((await final(waiting.id)).state, 'succeeded');
  add('Остановка worker: API принимает queued, после запуска очередь продолжается', { id: waiting.id });

  await configure(1, 3000);
  const interrupted = await submit(fixture);
  await until(async () => {
    const row = run('sqlite3', ['/var/lib/filelab/jobs.sqlite', `SELECT child_pid FROM jobs WHERE id='${interrupted.id}' AND state='running';`]);
    return /^\d+$/.test(row) && row;
  });
  const next = await submit(fixture);
  systemctl('kill', '--kill-whom=main', '--signal=SIGKILL', 'filelab-worker');
  const recovered = await final(interrupted.id); assert.equal(recovered.error?.code, 'interrupted');
  assert.deepEqual(recovered.results, []);
  assert.equal((await final(next.id)).state, 'succeeded');
  add('SIGKILL главного worker: systemd перезапустил службу, running → interrupted, queued завершён', { job: recovered, next: next.id });

  const bad = await final((await submit(Buffer.from('[{"id":"orphan","parent":"lost","start":0,"end":1}]'))).id);
  assert.equal(bad.error.code, 'missing_parent');
  add('Ошибочный вход даёт failed/missing_parent', { job: bad });
  report.bootIdBefore = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  report.outcome = 'passed';
} catch (error) { report.outcome = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally {
  await writeFile('/etc/filelab.env', original, { mode: 0o600 });
  systemctl('restart', 'filelab-worker');
  report.journal = run('journalctl', ['-u', 'filelab-api', '-u', 'filelab-worker', '-n', '250', '--no-pager', '-o', 'short-iso']);
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.outcome}: ${output}`);
}
