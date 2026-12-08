const $ = id => document.getElementById(id);
const states = { queued: 'В очереди', running: 'Обрабатывается', succeeded: 'Готово', failed: 'Ошибка' };
let selected = new URL(location.href).searchParams.get('job');
let showingResult = null, refreshing = false;
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const time = value => value ? new Date(value).toLocaleString('ru-RU', { timeZoneName: 'short' }) : '—';
function node(tag, value, className) { const el = document.createElement(tag); if (value !== undefined) el.textContent = value; if (className) el.className = className; return el; }
function message(text, error = false) { $('message').textContent = text; $('message').className = error ? 'error' : ''; }
async function request(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(35000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `HTTP ${response.status}`);
  return data;
}
function choose(id) {
  selected = id; showingResult = null;
  const url = new URL(location.href); url.searchParams.set('job', id); history.replaceState(null, '', url);
  refresh();
}
function badge(job) { return node('span', states[job.state], `badge ${job.state}`); }
async function showDetail(job) {
  $('detail').hidden = false;
  $('selected-id').textContent = job.id;
  $('selected-state').textContent = states[job.state]; $('selected-state').className = `badge ${job.state}`;
  $('job-info').replaceChildren(node('p', `Создано: ${time(job.createdAt)} · Начало: ${time(job.startedAt)} · Завершение: ${time(job.finishedAt)} (${timezone})`, 'muted'));
  if (job.error) $('job-info').append(node('p', `${job.error.code}: ${job.error.message}`, 'error'));
  if (job.startedAt) {
    const wait = Date.parse(job.startedAt) - Date.parse(job.createdAt);
    const work = job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : null;
    $('job-info').append(node('p', `Ожидание: ${wait} мс${work === null ? '' : ` · Обработка: ${work} мс`}`, 'muted'));
  }
  $('downloads').replaceChildren();
  for (const result of job.results) {
    const link = node('a', `${result.name} · ${result.size} байт`);
    link.href = result.url; link.download = result.name; $('downloads').append(link);
  }
  if (job.state !== 'succeeded') { $('trace-table').hidden = true; $('trace-body').replaceChildren(); return; }
  if (showingResult === job.id) return;
  const trace = await request(job.results.find(x => x.name === 'trace.json').url);
  if (selected !== job.id) return;
  const stack = trace.roots.toReversed().map(item => ({ item, depth: 0 }));
  const rows = document.createDocumentFragment();
  while (stack.length) {
    const { item, depth } = stack.pop();
    const row = node('tr'); const name = node('td');
    name.append(node('span', `${'· '.repeat(Math.min(depth, 12))}${item.id}`), node('small', item.parent === null ? 'Корень' : `Родитель: ${item.parent}`));
    row.append(name, node('td', `[${item.start}, ${item.end})`), node('td', item.duration), node('td', item.selfTime)); rows.append(row);
    for (const child of item.children.toReversed()) stack.push({ item: child, depth: depth + 1 });
  }
  $('trace-body').replaceChildren(rows); $('trace-table').hidden = false; showingResult = job.id;
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const [health, list] = await Promise.all([request('/api/health'), request('/api/jobs')]);
    $('health').textContent = `● Сервис доступен · v${health.version}`;
    $('jobs').replaceChildren();
    if (!list.jobs.length) $('jobs').append(node('p', 'Пока нет заданий. Загрузите первую трассировку.', 'muted'));
    for (const job of list.jobs) {
      const el = node('article', undefined, 'job'); const top = node('div', undefined, 'job-top');
      const button = node('button', job.id, 'job-button'); button.onclick = () => choose(job.id);
      top.append(button, badge(job)); el.append(top, node('p', `${job.inputs[0].name} · ${time(job.createdAt)}`, 'job-meta')); $('jobs').append(el);
    }
    if (selected) await showDetail(await request(`/api/jobs/${encodeURIComponent(selected)}`));
  } catch (error) { message(error.message, true); }
  finally { refreshing = false; }
}
$('upload').onsubmit = async event => {
  event.preventDefault(); const file = $('file').files[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) return message('Файл превышает лимит 10 MiB.', true);
  $('submit').disabled = true; message('Файл загружается…');
  try {
    const data = new FormData(); data.append('files', file); data.append('params', '{}');
    const job = await request('/api/jobs', { method: 'POST', body: data });
    message(`Задание принято: ${job.id}`); choose(job.id);
  } catch (error) { message(error.message, true); }
  finally { $('submit').disabled = false; }
};
$('refresh').onclick = refresh;
$('find').onsubmit = event => { event.preventDefault(); choose($('job-id').value.trim()); };
await refresh(); setInterval(refresh, 2000);
