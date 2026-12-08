import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = await readFile(new URL('../../fixtures/43/spans.json', import.meta.url));
const reports = path.join(root, 'reports');
await mkdir(reports, { recursive: true });
const dataRoot = path.join(root, 'var', 'tests');
await mkdir(dataRoot, { recursive: true });
const evidence = { startedAt: new Date().toISOString(), node: process.version, platform: process.platform, scenarios: [] };
const scenario = (name, facts) => evidence.scenarios.push({ name, time: new Date().toISOString(), ...facts });
let api, worker, env, base;
const children = new Set();
function launch(file, overrides = {}) {
  let text = '';
  const child = spawn(process.execPath, [file], { cwd: root, env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child); child.once('close', () => children.delete(child));
  child.stdout.on('data', data => { text += data; }); child.stderr.on('data', data => { text += data; });
  child.output = () => text;
  return child;
}
async function until(fn, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = await fn(); if (result) return result; await delay(35); }
  throw new Error(`Тайм-аут ожидания. API: ${api?.output()} Worker: ${worker?.output()}`);
}
async function startAPI() {
  api = launch('server.mjs');
  const port = await until(() => {
    const line = api.output().split('\n').find(line => line.includes('"api_ready"'));
    return line ? JSON.parse(line).port : null;
  });
  base = `http://127.0.0.1:${port}`;
}
async function startWorker(overrides = {}) {
  worker = launch('worker.mjs', overrides);
  await until(() => worker.output().includes('"worker_ready"'));
}
async function stop(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolve => child.once('close', resolve));
  child.kill(signal); await closed;
}
async function request(url, options, status = 200) {
  const response = await fetch(base + url, { ...options, signal: AbortSignal.timeout(10000) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data)); return data;
}
async function submit(bytes = fixture, params = '{}', status = 202, count = 1) {
  const form = new FormData();
  for (let i = 0; i < count; i++) form.append('files', new Blob([bytes]), '../../spans.json');
  form.append('params', params);
  return request('/api/jobs', { method: 'POST', body: form }, status);
}
const get = id => request(`/api/jobs/${id}`);
const final = id => until(async () => { const job = await get(id); return ['succeeded', 'failed'].includes(job.state) && job; });
const running = id => until(async () => (await get(id)).state === 'running');

test('API, очередь, независимость и восстановление', { timeout: 120000 }, async () => {
  env = { ...process.env, DATA_DIR: await mkdtemp(path.join(dataRoot, 'run-')), PORT: '0', HOST: '127.0.0.1',
    TEST_DELAY_MS: '400', JOB_TIMEOUT_MS: '10000', CONCURRENCY: '1', POLL_MS: '25' };
  try {
    await startAPI();
    assert.equal((await request('/api/health')).topic, '43');
    const queued = await submit(); assert.equal((await get(queued.id)).state, 'queued');
    await request(`/api/jobs/${queued.id}/results/trace.json`, {}, 409);
    scenario('API принимает задание без worker; результат закрыт', { id: queued.id });
    await startWorker(); const success = await final(queued.id);
    assert.equal(success.state, 'succeeded');
    const result = await request(success.results.find(x => x.name === 'trace.json').url);
    assert.equal(result.roots[0].selfTime, 4);
    for (const artifact of success.results) {
      const response = await fetch(base + artifact.url); const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.length, artifact.size); assert.match(response.headers.get('content-disposition'), /attachment/);
    }
    await request(`/api/jobs/${queued.id}/results/input.json`, {}, 404);
    await request('/api/jobs/unknown', {}, 404);
    await request(`/api/jobs/${queued.id}/results/%2e%2e%2finput.json`, {}, 404);
    scenario('Контрольный результат и скачивание целиком', { job: success, root: result.roots[0] });
    await submit(fixture, '{', 400); await submit(fixture, '{"unknown":1}', 400);
    await submit(fixture, '[]', 400); await submit(fixture, '{}', 400, 2);
    await submit(Buffer.alloc(10 * 1024 * 1024 + 1), '{}', 413);
    scenario('Ошибки параметров, числа файлов, размера, доступа к результатам', { passed: true });
    for (const [content, code] of [[Buffer.alloc(0), 'invalid_json'], [Buffer.from([0xff]), 'invalid_utf8'],
      [Buffer.from('[{"id":"a","parent":"lost","start":0,"end":1}]'), 'missing_parent']]) {
      const job = await final((await submit(content)).id);
      assert.equal(job.state, 'failed'); assert.equal(job.error.code, code); assert.deepEqual(job.results, []);
      scenario('Некорректный вход', { job });
    }
    const changed = Buffer.from('[{"id":"child","parent":"r","start":1,"end":5},{"id":"r","parent":null,"start":0,"end":8}]');
    const changedJob = await final((await submit(changed)).id);
    assert.equal((await request(changedJob.results[0].url)).roots[0].selfTime, 4);
    scenario('Изменённый допустимый вход после ошибок', { job: changedJob });

    for (const limit of [1, 2]) {
      await stop(worker); await startWorker({ CONCURRENCY: String(limit), TEST_DELAY_MS: '700' });
      const jobs = [];
      for (let i = 0; i < 4; i++) jobs.push((await submit()).id);
      let peak = 0;
      await until(async () => {
        const all = await Promise.all(jobs.map(get));
        peak = Math.max(peak, all.filter(x => x.state === 'running').length);
        assert.ok(peak <= limit); assert.equal((await request('/api/health')).status, 'ok');
        return all.every(x => x.state === 'succeeded');
      });
      assert.equal(peak, limit);
      const completed = await Promise.all(jobs.map(get));
      // Check intervals, independently of polling, so short overlaps cannot escape detection.
      for (const point of completed.map(x => Date.parse(x.startedAt))) {
        assert.ok(completed.filter(x => Date.parse(x.startedAt) <= point && Date.parse(x.finishedAt) > point).length <= limit);
      }
      const started = worker.output().split('\n').filter(line => line.includes('"started"')).map(line => JSON.parse(line));
      assert.deepEqual(started.map(x => x.id), jobs);
      scenario(`Параллельность ${limit}, FIFO, нет двойного запуска, API доступен`, { peak, jobs: completed.map(x => ({ id: x.id,
        createdAt: x.createdAt, startedAt: x.startedAt, finishedAt: x.finishedAt,
        waitMs: Date.parse(x.startedAt) - Date.parse(x.createdAt), workMs: Date.parse(x.finishedAt) - Date.parse(x.startedAt) })) });
    }
    await stop(worker); await startWorker({ TEST_DELAY_MS: '1500' });
    const independent = await submit(); await running(independent.id);
    await stop(api); await startAPI();
    assert.equal((await get(queued.id)).state, 'succeeded');
    assert.equal((await final(independent.id)).state, 'succeeded');
    scenario('Перезапуск только API сохраняет историю и не прерывает worker', { id: independent.id });
    await stop(worker);
    const resumed = await submit(); assert.equal((await get(resumed.id)).state, 'queued');
    await startWorker(); assert.equal((await final(resumed.id)).state, 'succeeded');
    scenario('Остановка и запуск worker продолжают очередь', { id: resumed.id });

    await stop(worker); await startWorker({ TEST_DELAY_MS: '3000' });
    const interrupted = await submit(); await running(interrupted.id);
    await until(() => worker.output().includes(`"id":"${interrupted.id}","pid"`));
    const queuedAfter = await submit();
    const crashLog = worker.output(); await stop(worker, 'SIGKILL');
    await startWorker();
    const recovered = await final(interrupted.id);
    assert.equal(recovered.error.code, 'interrupted'); assert.deepEqual(recovered.results, []);
    assert.equal((await final(queuedAfter.id)).state, 'succeeded');
    scenario('Авария worker при running: interrupted, без зависания, очередь продолжается', { job: recovered, next: queuedAfter.id, crashLog });
    const second = launch('worker.mjs'); await until(() => second.exitCode !== null);
    assert.notEqual(second.exitCode, 0); scenario('Второй worker отклонён', { output: second.output() });

    await stop(worker); await startWorker({ JOB_TIMEOUT_MS: '150', TEST_DELAY_MS: '1000' });
    const timeout = await final((await submit()).id); assert.equal(timeout.error.code, 'timeout');
    scenario('Тайм-аут завершает дочерний процесс и закрывает результат', { job: timeout });
    await stop(worker); await startWorker({ TEST_DELAY_MS: '0' });
    assert.equal((await final((await submit()).id)).state, 'succeeded');
    scenario('После тайм-аута обработчик остаётся работоспособен', { passed: true });
  } finally {
    await Promise.all([...children].map(child => stop(child)));
    evidence.finishedAt = new Date().toISOString();
    evidence.logs = { api: api?.output(), worker: worker?.output() };
    await writeFile(path.join(reports, `integration-${process.platform}.json`), JSON.stringify(evidence, null, 2) + '\n');
  }
});
