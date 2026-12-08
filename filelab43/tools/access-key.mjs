// Generate a local access key outside the submission. Never prints private data.
import { mkdir, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.resolve(root, '..', '.local-access');
await mkdir(dir, { recursive: true, mode: 0o700 });
const key = path.join(dir, 'filelab43_ed25519');
let exists = false;
try { await access(key); exists = true; } catch {}
if (!exists) {
  const result = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'filelab43-local', '-f', key], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}
console.log(`Local SSH key ready: ${key} (excluded from submission)`);
