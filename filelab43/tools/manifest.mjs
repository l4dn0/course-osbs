import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = ['server.mjs', 'worker.mjs', 'process-job.mjs', 'cli.mjs', 'VERSION', 'package.json', 'package-lock.json', 'README.md'];
async function walk(dir) {
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const name = `${dir}/${entry.name}`;
    if (entry.isDirectory()) await walk(name); else files.push(name);
  }
}
for (const dir of ['src', 'public', 'deploy', 'docs']) await walk(dir);
files.sort();
await writeFile(path.join(root, 'SHA256SUMS'), (await Promise.all(files.map(async file =>
  `${createHash('sha256').update(await readFile(path.join(root, file))).digest('hex')}  ${file}`))).join('\n') + '\n');
console.log(`SHA256SUMS: ${files.length} files`);
