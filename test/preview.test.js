import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const script = new URL('../scripts/preview.mjs', import.meta.url);
const run = (...args) => spawnSync(process.execPath, [script.pathname, ...args], { encoding: 'utf8' });

test('development preview renders all modes at default and narrow widths', () => {
  for (const width of [88, 40, 20]) {
    const result = run('--width', String(width));
    assert.equal(result.status, 0, result.stderr);
    for (const label of ['TEXT', 'SINGLE-SELECT', 'MULTI-SELECT']) assert.ok(result.stdout.includes(label));
    for (const marker of ['○', '●', '□', '■']) assert.ok(result.stdout.includes(marker));
    assert.ok(result.stdout.split('\n').every(line => Array.from(line).length <= width));
    assert.equal(result.stdout, run('--width', String(width)).stdout);
  }
  assert.equal(run().stdout, run('--width', '88').stdout);
});

test('development preview rejects invalid arguments', () => {
  for (const args of [['--width'], ['--width', '0'], ['--width', '241'], ['--width', '40.5'], ['--width', 'abc'], ['--other', '40']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.stdout, '');
  }
});
