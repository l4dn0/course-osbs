import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function integer(name, fallback, min, max) {
  const raw = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min || Number(raw) > max) {
    throw new Error(`${name}: ожидается целое ${min}–${max}`);
  }
  return Number(raw);
}
export const config = {
  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'var')),
  host: process.env.HOST || '127.0.0.1',
  port: integer('PORT', 3000, 0, 65535),
  concurrency: integer('CONCURRENCY', 1, 1, 2),
  timeoutMs: integer('JOB_TIMEOUT_MS', 120000, 100, 120000),
  testDelayMs: integer('TEST_DELAY_MS', 0, 0, 3000),
  pollMs: integer('POLL_MS', 150, 25, 5000),
};
export const now = () => new Date().toISOString();
export function log(event, details = {}) {
  console.log(JSON.stringify({ time: now(), event, servicePid: process.pid, ...details }));
}
export class AppError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
export function validateParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) {
    throw new AppError('invalid_params', 'Вариант 43 не принимает параметры: передайте объект {}.');
  }
  return {};
}
