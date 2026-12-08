import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { config, root, log, now, AppError, validateParams } from './src/config.mjs';
import { openStore, describe, jobDir } from './src/store.mjs';

const db = openStore();
const version = (await readFile(path.join(root, 'VERSION'), 'utf8')).trim();
const incoming = path.join(config.dataDir, 'incoming');
await mkdir(incoming, { recursive: true, mode: 0o750 });
const upload = multer({ dest: incoming, limits: {
  fileSize: 10 * 1024 * 1024, files: 1, fields: 1, fieldSize: 4096, parts: 2,
}}).array('files', 1);
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/health', (req, res) => {
  db.prepare('SELECT 1').get();
  res.json({ status: 'ok', version, topic: '43' });
});
app.post('/api/jobs', (req, res, next) => {
  if (!req.is('multipart/form-data')) return next(new AppError('invalid_form', 'Нужна multipart-форма с files и params.'));
  upload(req, res, async uploadError => {
    let dir, accepted = false;
    try {
      if (uploadError) throw uploadError;
      if (req.files?.length !== 1) throw new AppError('invalid_files', 'Для темы 43 нужен ровно один файл spans.json.');
      if (Object.keys(req.body).some(key => key !== 'params') || typeof req.body.params !== 'string') {
        throw new AppError('invalid_params', 'Нужно одно поле params со строкой JSON {}.');
      }
      let params;
      try { params = JSON.parse(req.body.params); }
      catch { throw new AppError('invalid_params', 'Поле params должно содержать корректный JSON {}.'); }
      validateParams(params);
      const file = req.files[0];
      const id = randomUUID();
      dir = jobDir(id);
      await mkdir(dir, { recursive: true, mode: 0o750 });
      await rename(file.path, path.join(dir, 'input.json'));
      db.prepare(`INSERT INTO jobs(id,state,created_at,params,original_name,input_size)
        VALUES(?,'queued',?,?,?,?)`).run(id, now(), JSON.stringify(params), file.originalname.slice(0, 255), file.size);
      accepted = true;
      log('accepted', { id, inputBytes: file.size });
      res.status(202).json({ id, state: 'queued' });
    } catch (error) {
      if (!accepted && dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      next(error);
    } finally {
      await Promise.all((req.files || []).map(file => rm(file.path, { force: true }).catch(() => {})));
    }
  });
});
app.get('/api/jobs', (req, res) => {
  res.json({ jobs: db.prepare('SELECT * FROM jobs ORDER BY seq DESC LIMIT 100').all().map(describe) });
});
app.param('id', (req, res, next, id) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return next(new AppError('not_found', 'Задание не найдено.', 404));
  req.job = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  if (!req.job) return next(new AppError('not_found', 'Задание не найдено.', 404));
  next();
});
app.get('/api/jobs/:id', (req, res) => res.json(describe(req.job)));
app.get('/api/jobs/:id/results/:name', (req, res, next) => {
  if (req.job.state !== 'succeeded') return next(new AppError('not_ready', 'Готовых результатов пока нет.', 409));
  const item = JSON.parse(req.job.results).find(item => item.name === req.params.name);
  if (!item || !['trace.json', 'report.json'].includes(item.name)) return next(new AppError('not_found', 'Файл результата не найден.', 404));
  res.download(path.join(jobDir(req.job.id), 'results', item.name), item.name, error => { if (error) next(error); });
});
app.use(express.static(path.join(root, 'public')));
app.use((req, res, next) => next(new AppError('not_found', 'Адрес не найден.', 404)));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error.status || 500, code = error.code || 'internal_error', message = error.message;
  if (error instanceof multer.MulterError) {
    status = error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FIELD_VALUE' ? 413 : 400;
    message = error.code === 'LIMIT_FILE_SIZE' ? 'Файл превышает лимит 10 MiB.' : 'Допускается один файл files и одно поле params (до 4096 байт).';
  } else if (!(error instanceof AppError) && status >= 500) {
    log('api_error', { code, message: error.message });
    message = 'Внутренняя ошибка сервера. Подробности в журнале API.';
  }
  res.status(status).json({ error: { code, message } });
});
const server = app.listen(config.port, config.host, () => log('api_ready', { port: server.address().port, version, topic: '43' }));
server.requestTimeout = 30000;
server.headersTimeout = 15000;
function stop() { server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(1), 10000).unref(); }
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
