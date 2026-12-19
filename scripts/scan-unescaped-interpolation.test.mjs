import test from 'node:test';
import assert from 'node:assert/strict';
import { isSingleSafeCall, scanSource } from './scan-unescaped-interpolation.mjs';

test('isSingleSafeCall rejects trailing unescaped expressions, leading unescaped expressions, and ternaries', () => {
  assert.equal(isSingleSafeCall('esc(a)'), true);
  assert.equal(isSingleSafeCall("esc(a.b || '')"), true);
  assert.equal(isSingleSafeCall("esc(a + ')')"), true);
  assert.equal(isSingleSafeCall('money(total, currency)'), true);
  assert.equal(isSingleSafeCall('esc(`<b>${x}</b>`)'), true);

  assert.equal(isSingleSafeCall('esc(a) + userInput'), false);
  assert.equal(isSingleSafeCall('userInput + esc(a)'), false);
  assert.equal(isSingleSafeCall('cond ? esc(a) : userInput'), false);
  assert.equal(isSingleSafeCall('esc({ a: 1 }) + userInput'), false);
  assert.equal(isSingleSafeCall('escapeHtml(a)\n  + raw'), false);
});

test('scanSource does not skip code after single-line block comment or multi-line block comment close', () => {
  const src = [
    '/* ok */ const a = `<div>${userInputA}</div>`;',
    'const b = 1; /* block start',
    'const ignored = `<div>${shouldIgnore}</div>`;',
    '*/ const c = `<div>${userInputC}</div>`;',
    '// const ignoredLine = `<div>${ignoredLineVar}</div>`;',
    "const literal = '<div>${notATemplate}</div>';",
  ].join('\n');

  const hits = scanSource(src);
  assert.deepEqual(hits, [
    { line: 1, expr: '${userInputA}' },
    { line: 4, expr: '${userInputC}' },
  ]);
});

test('scanSource catches multi-line interpolations, trailing unescaped code, and nested braces', () => {
  const src = [
    'const tpl = `',
    '  <p>${',
    '    rawValue',
    '  }</p>',
    '  <p>${esc(a) + tail}</p>',
    '  <p>${esc({ k: 1 }) + extra}</p>',
    '  <p>${esc(safeVal)}</p>',
    '  <p>${`<b>${nestedRaw}</b>`}</p>',
    '`;',
  ].join('\n');

  const hits = scanSource(src);
  assert.deepEqual(hits, [
    { line: 2, expr: '${rawValue}' },
    { line: 5, expr: '${esc(a) + tail}' },
    { line: 6, expr: '${esc({ k: 1 }) + extra}' },
    { line: 8, expr: '${nestedRaw}' },
    { line: 8, expr: '${`<b>${nestedRaw}</b>`}' },
  ]);
});
