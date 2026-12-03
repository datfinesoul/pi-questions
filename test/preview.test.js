import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const script = new URL('../scripts/preview.mjs', import.meta.url);
const run = (...args) => spawnSync(process.execPath, [script.pathname, ...args], { encoding: 'utf8' });

test('development preview renders all modes at default and narrow widths', () => {
  for (const width of [88, 40, 20]) {
    const result = run('--width', String(width));
    assert.equal(result.status, 0, result.stderr);
    for (const label of ['STARTUP-OFFER', 'TEXT', 'SINGLE-SELECT', 'MULTI-SELECT']) assert.ok(result.stdout.includes(label));
    for (const marker of ['○', '●', '□', '■']) assert.ok(result.stdout.includes(marker));
    assert.ok(result.stdout.split('\n').every(line => Array.from(line).length <= width));
    assert.equal(result.stdout, run('--width', String(width)).stdout);
  }
  assert.equal(run().stdout, run('--width', '88').stdout);
});

test('every preview includes context and choice previews include option descriptions', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const text = result.stdout.split('TEXT\n')[1].split('SINGLE-SELECT\n')[0];
  const single = result.stdout.split('SINGLE-SELECT\n')[1].split('MULTI-SELECT\n')[0];
  const multi = result.stdout.split('MULTI-SELECT\n')[1];
  assert.match(text, /Name a temporary environment for reviewing a feature/);
  assert.match(single, /Choose one environment for the sample release/);
  assert.match(multi, /Choose environments independently for the sample release/);
  for (const sample of [single, multi]) {
    for (const description of [
      'A workspace for early changes and experiments.',
      'A production-like environment for checks before release.',
      'The live environment used by customers.',
    ]) assert.ok(sample.includes(description));
  }
});

test('development preview rejects invalid arguments', () => {
  for (const args of [['--width'], ['--width', '0'], ['--width', '241'], ['--width', '40.5'], ['--width', 'abc'], ['--other', '40']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.stdout, '');
  }
});
