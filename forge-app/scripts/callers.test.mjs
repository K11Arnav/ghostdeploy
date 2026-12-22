import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { callers } from './callers.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('compiler resolves cross-service callers, nested callbacks and indirect paths', () => {
  const result = callers(root, ['services/pricing/calculatePrice.ts']);
  const names = result.paths.map(path => path.map(fn => fn.name).join(' ← '));
  assert.ok(names.includes('calculatePrice ← quoteOrder'));
  assert.ok(names.includes('calculatePrice ← runMonthlyRenewals'));
  assert.ok(names.includes('resolveCoupon ← calculatePrice ← quoteOrder'));
  assert.ok(result.paths.flat().every(fn => fn.line > 0 && !fn.file.includes('.test.')));
  assert.equal(result.truncated, false);
});

test('unrelated changes do not generate caller evidence', () => {
  assert.deepEqual(callers(root, ['README.md']), { paths: [], truncated: false });
});

test('aliases resolve to their declarations, cycles terminate and depth stays bounded', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const fixture = mkdtempSync(join(tmpdir(), 'ghostdeploy-callers-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  mkdirSync(join(fixture, 'services'));
  writeFileSync(join(fixture, 'services/core.ts'), `
    import { first } from './consumer.ts';
    export function target() { first(); }
  `);
  writeFileSync(join(fixture, 'services/consumer.ts'), `
    import { target as alias } from './core.ts';
    export function first() { alias(); }
    const second = () => first();
    function third() { second(); }
    function fourth() { third(); }
    function unrelated() { const alias = () => 1; alias(); }
  `);
  const result = callers(fixture, ['services/core.ts']);
  assert.deepEqual(result.paths.map(path => path.map(f => f.name)), [
    ['target', 'first'],
    ['target', 'first', 'second'],
    ['target', 'first', 'second', 'third'],
  ]);
});
