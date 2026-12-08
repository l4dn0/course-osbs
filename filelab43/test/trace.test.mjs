import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildTrace, decodeTrace } from '../src/trace.mjs';
const span = (id, parent, start, end) => ({ id, parent, start, end });
test('Контрольный файл варианта 43: duration=10, selfTime=4', async () => {
  const result = decodeTrace(await readFile(new URL('../../fixtures/43/spans.json', import.meta.url)));
  assert.equal(result.roots[0].duration, 10); assert.equal(result.roots[0].selfTime, 4);
  assert.deepEqual(result.roots[0].children.map(x => [x.id, x.duration, x.selfTime]), [['a', 3, 3], ['b', 4, 4]]);
});
test('Перестановка, отрицательное время, вложенные и смежные дети, нулевая длительность', () => {
  const result = buildTrace([span('x', 'root', -9, -4), span('z', 'root', -2, -2),
    span('leaf', 'x', -8, -7), span('root', null, -10, 0), span('y', 'root', -4, -1), span('inside', 'root', -8, -6)]);
  assert.equal(result.roots[0].selfTime, 2);
  assert.equal(result.roots[0].children.find(x => x.id === 'x').selfTime, 4);
});
test('Несколько независимых корней сохраняются', () => assert.equal(buildTrace([span('a', null, 0, 0), span('b', null, 2, 3)]).roots.length, 2));
for (const [label, input, code] of [
  ['пустой массив', [], 'invalid_trace'],
  ['дубликат', [span('a', null, 0, 2), span('a', null, 0, 2)], 'duplicate_id'],
  ['сирота', [span('a', 'unknown', 0, 2)], 'missing_parent'],
  ['цикл', [span('a', 'b', 0, 2), span('b', 'a', 0, 2)], 'cycle'],
  ['петля', [span('a', 'a', 0, 2)], 'cycle'],
  ['выход за родителя', [span('a', null, 0, 2), span('b', 'a', 1, 3)], 'outside_parent'],
  ['нецелая граница', [span('a', null, 0.1, 2)], 'invalid_span'],
  ['обратный интервал', [span('a', null, 3, 2)], 'invalid_span'],
  ['нет parent', [{ id: 'a', start: 0, end: 1 }], 'invalid_span'],
  ['переполнение разности', [span('a', null, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)], 'numeric_overflow'],
]) test(label, () => assert.throws(() => buildTrace(input), error => error.code === code));
test('Строгий UTF-8 и JSON', () => {
  assert.throws(() => decodeTrace(Buffer.from([0xc3, 0x28])), error => error.code === 'invalid_utf8');
  assert.throws(() => decodeTrace(Buffer.from('')), error => error.code === 'invalid_json');
});
test('Предел глубины диагностируется без переполнения стека', () => {
  const data = Array.from({ length: 129 }, (_, i) => span(String(i), i ? String(i - 1) : null, 0, 1));
  assert.throws(() => buildTrace(data), error => error.code === 'depth_limit');
});
test('Случайные перекрытия: сверка с независимым дискретным эталоном', () => {
  let seed = 43;
  const random = n => { seed = (1664525 * seed + 1013904223) >>> 0; return seed % n; };
  for (let iteration = 0; iteration < 200; iteration++) {
    const data = [span('root', null, 0, 100)];
    const covered = new Set();
    for (let i = 0; i < 30; i++) {
      const start = random(101), end = start + random(101 - start);
      data.push(span(String(i), 'root', start, end));
      for (let t = start; t < end; t++) covered.add(t);
    }
    assert.equal(buildTrace(data).roots[0].selfTime, 100 - covered.size);
  }
});
