import { fork } from 'node:child_process';
import { open, readFile, unlink, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { config, root, log, now } from './src/config.mjs';
import { openStore, claim, jobDir, failJob } from './src/store.mjs';

const db = openStore();
const lockPath = path.join(config.dataDir, 'worker.lock');
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
async function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = await open(lockPath, 'wx', 0o640);
      await fd.writeFile(String(process.pid)); await fd.close(); return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await readFile(lockPath, 'utf8'));
      if (!pid || alive(pid)) throw new Error('Другой worker уже запущен или lock не завершён; проверьте журнал и процессы.');
      await unlink(lockPath);
    }
  }
  throw new Error('Не удалось получить блокировку worker.');
}
await acquireLock();
const active = new Map();
let stopping = false;
async function recover() {
  const interrupted = db.prepare("SELECT id,child_pid FROM jobs WHERE state='running'").all();
  // Never recover while a previous child can still publish files. systemd kills
  // the old control group; IPC disconnect is an extra safeguard for manual runs.
  for (const row of interrupted) {
    for (let tries = 0; alive(row.child_pid) && tries < 100; tries++) await delay(50);
    if (alive(row.child_pid)) throw new Error(`Прежний PID ${row.child_pid} ещё существует; восстановление отложено.`);
    await rm(path.join(jobDir(row.id), 'result-tmp'), { recursive: true, force: true });
    await rm(path.join(jobDir(row.id), 'results'), { recursive: true, force: true });
    failJob(db, row.id, 'interrupted', 'Обработка прервана остановкой или сбоем обработчика. Отправьте новое задание.');
    log('interrupted', { id: row.id });
  }
}
function launch(row) {
  const child = fork(path.join(root, 'process-job.mjs'), [jobDir(row.id)], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    execArgv: ['--max-old-space-size=128'],
  });
  let outcome = null, timedOut = false;
  active.set(row.id, child);
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, config.timeoutMs);
  child.on('message', message => {
    if (message?.type === 'ready') {
      try {
        db.prepare('UPDATE jobs SET child_pid=? WHERE id=?').run(child.pid, row.id);
        log('started', { id: row.id, pid: child.pid, testDelayMs: config.testDelayMs });
        child.send({ type: 'start' });
      } catch (error) { outcome = { type: 'error', error: { code: 'storage_error', message: error.message } }; child.kill('SIGKILL'); }
    } else if (['result', 'error'].includes(message?.type)) outcome = message;
  });
  child.on('error', error => { outcome = { type: 'error', error: { code: 'spawn_error', message: error.message } }; });
  child.on('close', async code => {
    clearTimeout(timer);
    try {
      if (!stopping && !timedOut && code === 0 && outcome?.type === 'result') {
        db.prepare("UPDATE jobs SET state='succeeded', finished_at=?, results=?, child_pid=NULL WHERE id=? AND state='running'")
          .run(now(), JSON.stringify(outcome.results), row.id);
        log('succeeded', { id: row.id, pid: child.pid });
      } else {
        const error = stopping ? { code: 'interrupted', message: 'Обработчик остановлен. Отправьте задание заново.' }
          : timedOut ? { code: 'timeout', message: `Превышено время обработки ${config.timeoutMs} мс.` }
          : outcome?.error || { code: 'child_exit', message: `Процесс обработки завершился с кодом ${code}.` };
        await rm(path.join(jobDir(row.id), 'result-tmp'), { recursive: true, force: true });
        await rm(path.join(jobDir(row.id), 'results'), { recursive: true, force: true });
        failJob(db, row.id, error.code, error.message);
        log('failed', { id: row.id, pid: child.pid, ...error });
      }
    } catch (error) {
      log('worker_storage_error', { id: row.id, message: error.message });
      process.exitCode = 1; stopping = true;
    } finally { active.delete(row.id); }
  });
}
function stop() { stopping = true; for (const child of active.values()) child.kill('SIGKILL'); }
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
try {
  await recover();
  log('worker_ready', { concurrency: config.concurrency, timeoutMs: config.timeoutMs, testDelayMs: config.testDelayMs });
  while (!stopping) {
    try {
      while (!stopping && active.size < config.concurrency) {
        const row = claim(db);
        if (!row) break;
        launch(row);
      }
    } catch (error) { log('queue_error', { message: error.message }); }
    await delay(config.pollMs);
  }
  stop();
  while (active.size) await delay(25);
} catch (error) { log('worker_fatal', { message: error.message }); process.exitCode = 1; }
finally { db.close(); await unlink(lockPath).catch(() => {}); }
