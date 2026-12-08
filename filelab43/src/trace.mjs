import { AppError } from './config.mjs';
const fail = (code, message) => { throw new AppError(code, message); };
const safe = (value, label) => {
  if (!Number.isSafeInteger(value)) fail('numeric_overflow', `${label}: результат вне диапазона безопасных целых.`);
  return value;
};
export function decodeTrace(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('invalid_utf8', 'Файл должен содержать корректный UTF-8.'); }
  let records;
  try { records = JSON.parse(text); }
  catch { fail('invalid_json', 'Не удалось прочитать JSON. Ожидается массив интервалов.'); }
  return buildTrace(records);
}
export function unionLength(intervals) {
  const sorted = intervals.map(x => [x.start, x.end]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let length = 0, left = null, right = null;
  for (const [start, end] of sorted) {
    if (left === null) { left = start; right = end; }
    else if (start <= right) right = Math.max(right, end);
    else { length = safe(length + safe(right - left, 'Интервал'), 'Объединение'); left = start; right = end; }
  }
  return left === null ? 0 : safe(length + safe(right - left, 'Интервал'), 'Объединение');
}
export function buildTrace(records) {
  if (!Array.isArray(records) || records.length === 0 || records.length > 10000) {
    fail('invalid_trace', 'Ожидается непустой массив, не более 10 000 интервалов.');
  }
  const nodes = new Map();
  const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128;
  for (const [index, item] of records.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !validId(item.id)
        || !(item.parent === null || validId(item.parent))
        || !Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end) || item.end < item.start) {
      fail('invalid_span', `Запись ${index + 1}: нужны id, parent (строка или null), целые start и end, end >= start.`);
    }
    if (nodes.has(item.id)) fail('duplicate_id', `Повтор идентификатора: ${item.id}.`);
    nodes.set(item.id, { id: item.id, parent: item.parent, start: item.start, end: item.end,
      duration: safe(item.end - item.start, 'Длительность'), selfTime: 0, children: [] });
  }
  const roots = [];
  for (const node of nodes.values()) {
    if (node.parent === null) roots.push(node);
    else {
      const parent = nodes.get(node.parent);
      if (!parent) fail('missing_parent', `У узла ${node.id} отсутствует родитель ${node.parent}.`);
      parent.children.push(node);
    }
  }
  // Iterative parent-chain colouring also catches components disconnected from roots.
  const done = new Set();
  for (const node of nodes.values()) {
    let current = node;
    const chain = new Set();
    while (current && !done.has(current.id)) {
      if (chain.has(current.id)) fail('cycle', `Цикл родительских связей у узла ${current.id}.`);
      chain.add(current.id);
      current = current.parent === null ? null : nodes.get(current.parent);
    }
    for (const id of chain) done.add(id);
  }
  const stack = roots.map(node => ({ node, depth: 1 }));
  let maxDepth = 0;
  while (stack.length) {
    const { node, depth } = stack.pop();
    if (depth > 128) fail('depth_limit', 'Глубина трассировки не должна превышать 128 уровней.');
    maxDepth = Math.max(maxDepth, depth);
    for (const child of node.children) {
      if (child.start < node.start || child.end > node.end) {
        fail('outside_parent', `Интервал ${child.id} выходит за границы родителя ${node.id}.`);
      }
      stack.push({ node: child, depth: depth + 1 });
    }
    node.selfTime = node.duration - unionLength(node.children);
  }
  return {
    formatVersion: 1,
    intervalConvention: '[start,end)',
    roots,
    summary: { spanCount: nodes.size, rootCount: roots.length, maxDepth },
  };
}
