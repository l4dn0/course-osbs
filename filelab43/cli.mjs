import { readFile, writeFile } from 'node:fs/promises';
import { decodeTrace } from './src/trace.mjs';
const [input, output] = process.argv.slice(2);
if (!input || !output) { console.error('Использование: node cli.mjs spans.json trace.json'); process.exit(2); }
try {
  const trace = decodeTrace(await readFile(input));
  await writeFile(output, JSON.stringify(trace, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(trace.summary));
} catch (error) { console.error(JSON.stringify({ code: error.code || 'io_error', message: error.message })); process.exitCode = 1; }
