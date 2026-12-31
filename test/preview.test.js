import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realPi = { skip: !process.env.PI_CODING_AGENT_ENTRY && 'Set PI_CODING_AGENT_ENTRY to preview real Pi components' };

const script = new URL('../scripts/preview.mjs', import.meta.url);
const run = (...args) => spawnSync(process.execPath, [script.pathname, ...args], { encoding: 'utf8' });

test('development preview renders all modes at default and narrow widths', realPi, () => {
  for (const width of [88, 40, 20]) {
    const result = run('--width', String(width));
    assert.equal(result.status, 0, result.stderr);
    for (const label of ['STARTUP-OFFER', 'STORE-OFFER', 'TEXT', 'SINGLE-SELECT', 'MULTI-SELECT', 'BROWSER']) assert.ok(result.stdout.includes(label));
    for (const marker of ['○', '●', '□', '■']) assert.ok(result.stdout.includes(marker));
    assert.ok(result.stdout.split('\n').every(line => Array.from(line).length <= width));
    assert.equal(result.stdout, run('--width', String(width)).stdout);
  }
  assert.equal(run().stdout, run('--width', '88').stdout);
});

test('every preview includes context and choice previews include option descriptions', realPi, () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const storeOffer = result.stdout.split('STORE-OFFER\n')[1].split('TEXT\n')[0];
  assert.match(storeOffer, /Turn on the answer store for this project\?/);
  assert.match(storeOffer, / {2}Yes\n❯ No/);
  const text = result.stdout.split('TEXT\n')[1].split('SINGLE-SELECT\n')[0];
  const single = result.stdout.split('SINGLE-SELECT\n')[1].split('MULTI-SELECT\n')[0];
  const multi = result.stdout.split('MULTI-SELECT\n')[1].split('BROWSER\n')[0];
  const browser = result.stdout.split('BROWSER\n')[1];
  assert.match(browser, /Preview — 2026-12-29 00:00/);
  assert.doesNotMatch(browser, /id: preview-q1|single-select · project/);
  assert.match(browser, /Context\n {2}Dark themes stay readable in bright rooms\. This sample changes nothing\./);
  assert.ok(browser.indexOf('Context\n') < browser.indexOf('\nQuestion\n'));
  assert.match(browser, /Which editor theme should the sample use\?/);
  assert.match(browser, /✓ 1\. Dark/);
  assert.match(browser, /= dark — High contrast in bright rooms\./);
  assert.match(browser, /✓ Feedback: High contrast at night/);
  assert.doesNotMatch(browser, /Options shown|2\. Light|Softer in dim rooms/);
  assert.match(text, /Name a temporary environment for reviewing a feature/);
  assert.match(text, /Enter submit • Esc cancel/);
  assert.match(text, /Your answer\n─{88}\nPreview environment\n─{88}\nEnter submit • Esc cancel/);
  assert.doesNotMatch(result.stdout, /[\u001b\u0007]/);
  assert.match(single, /Choose one environment for the sample release/);
  assert.match(single, /↑↓ navigate • 1-9\/SPACE/);
  assert.match(multi, /Choose environments independently for the sample release/);
  assert.match(multi, /↑↓ navigate • 1-9\/SPACE/);
  assert.doesNotMatch(result.stdout, /\[F1\]|🏠|👤/);
  for (const sample of [single, multi]) {
    for (const description of [
      'A workspace for early changes and experiments.',
      'A production-like environment for checks before release.',
      'The live environment used by customers.',
    ]) assert.ok(sample.includes(description));
  }
});

test('preview reports missing or invalid Pi setup without substitute output', () => {
  for (const entry of ['', 'relative/index.js', '/nonexistent/pi-preview-test/dist/index.js']) {
    const result = spawnSync(process.execPath, [script.pathname], {
      encoding: 'utf8', env: { ...process.env, PI_CODING_AGENT_ENTRY: entry },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot generate previews:/);
    assert.equal(result.stdout, '');
  }
});

test('preview loads edited working-tree code in a fresh process without reload', realPi, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-questions-preview-'));
  try {
    for (const name of ['package.json', 'scripts', 'extensions', 'src']) {
      await cp(new URL(`../${name}`, import.meta.url), join(root, name), { recursive: true });
    }
    const runCopy = () => spawnSync(process.execPath, [join(root, 'scripts/preview.mjs')], { encoding: 'utf8' });
    const before = runCopy();
    assert.equal(before.status, 0, before.stderr);
    assert.match(before.stdout, /Set up decision questions for this project/);
    const path = join(root, 'src/startup-offer.ts');
    const source = await readFile(path, 'utf8');
    await writeFile(path, source.replace('Set up decision questions for this project?', 'Fresh working-tree offer?'));
    const after = runCopy();
    assert.equal(after.status, 0, after.stderr);
    assert.match(after.stdout, /Fresh working-tree offer\?/);
    assert.doesNotMatch(after.stdout, /Set up decision questions for this project/);
  } finally {
    await rm(root, { recursive: true, force: true });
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
