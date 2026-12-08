// This process never opens SQLite; only the queue manager owns state transitions.
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeTrace } from './src/trace.mjs';
import { config, now } from './src/config.mjs';
const dir = process.argv[2];
if (!dir || !process.send) process.exit(2);
process.on('disconnect', () => process.exit(1));
process.send({ type: 'ready' });
process.once('message', async message => {
  if (message?.type !== 'start') process.exit(2);
  try {
    if (config.testDelayMs) await delay(config.testDelayMs);
    const trace = decodeTrace(await readFile(path.join(dir, 'input.json')));
    const temp = path.join(dir, 'result-tmp');
    await mkdir(temp, { recursive: false, mode: 0o750 });
    const report = { topic: '43', completedAt: now(), ...trace.summary,
      ownTimeRule: 'duration - unionLength(intervals of immediate children)',
      unit: 'Единица времени входного файла', testDelayMs: config.testDelayMs };
    const results = [];
    for (const [name, value] of [['trace.json', trace], ['report.json', report]]) {
      const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
      await writeFile(path.join(temp, name), bytes, { flag: 'wx', mode: 0o640 });
      results.push({ name, size: bytes.length });
    }
    await rename(temp, path.join(dir, 'results'));
    process.send({ type: 'result', results }, () => process.exit(0));
  } catch (error) {
    process.send({ type: 'error', error: { code: error.code || 'processing_error', message: error.message } }, () => process.exit(0));
  }
});
