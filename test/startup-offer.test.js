import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadRuntime } from './helpers/extension.js';
const { createStartupOffer, createAnswerStoreOffer, OFFER_TITLE, OFFER_PARAGRAPHS, OFFER_CHOICES, OFFER_HINT, STORE_OFFER_TITLE, STORE_OFFER_PARAGRAPHS, STORE_OFFER_CHOICES, STORE_OFFER_HINT } = await loadRuntime('../src/startup-offer.ts');

test('startup offer keeps the approved wording and three simple choices', () => {
  assert.equal(OFFER_TITLE, 'Set up decision questions for this project?');
  assert.deepEqual(OFFER_PARAGRAPHS, [
    'Adds decision-question guidance to `AGENTS.md`.',
    'Models that follow guidance reliably may not need a retry. For models that miss questions, one retry offers another chance but uses an extra model response when triggered.',
  ]);
  assert.deepEqual(OFFER_CHOICES, ['Yes', 'Yes, with one retry', 'No']);
  assert.equal(OFFER_HINT, 'Enter selects an option. Escape leaves the decision open and offers again next session.');
});

test('startup offer respects injected selection keybindings and bounds navigation', () => {
  let answer;
  const component = createStartupOffer({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text },
    { matches: (data, action) => data === action }, value => { answer = value; });
  component.handleInput('tui.select.up');
  component.handleInput('tui.select.confirm');
  assert.equal(answer, 'Yes');
  for (let i = 0; i < 5; i++) component.handleInput('tui.select.down');
  component.handleInput('tui.select.confirm');
  assert.equal(answer, 'No');
  component.handleInput('tui.select.cancel');
  assert.equal(answer, undefined);
});

test('answer-store offer keeps its wording and two simple choices', () => {
  assert.equal(STORE_OFFER_TITLE, 'Turn on the answer store for this project?');
  assert.deepEqual(STORE_OFFER_CHOICES, ['Yes', 'No']);
  assert.equal(STORE_OFFER_HINT, OFFER_HINT);
  assert.ok(STORE_OFFER_PARAGRAPHS.join(' ').includes('question_history'));
  let answer;
  const component = createAnswerStoreOffer({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text },
    { matches: (data, action) => data === action }, value => { answer = value; });
  assert.match(component.render(80).join('\n'), /Turn on the answer store/);
  // No starts selected, so Enter alone declines. Down stays on No.
  assert.match(component.render(80).join('\n'), / {2}Yes\n❯ No/);
  component.handleInput('tui.select.confirm');
  assert.equal(answer, 'No');
  component.handleInput('tui.select.down');
  component.handleInput('tui.select.confirm');
  assert.equal(answer, 'No');
  component.handleInput('tui.select.up');
  component.handleInput('tui.select.confirm');
  assert.equal(answer, 'Yes');
  component.handleInput('tui.select.cancel');
  assert.equal(answer, undefined);
});

test('PR template requires fresh startup and all three question previews', async () => {
  const template = await readFile(new URL('../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8');
  assert.match(template, /Keep all six samples/);
  for (const label of ['STARTUP-OFFER', 'STORE-OFFER', 'TEXT', 'SINGLE-SELECT', 'MULTI-SELECT', 'BROWSER']) {
    assert.ok(template.includes(`latest ${label} sample`));
  }
});
