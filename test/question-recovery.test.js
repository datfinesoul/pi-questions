import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadExtension, loadRuntime } from './helpers/extension.js';

const { announcesQuestion, extractFramedContext } = await loadRuntime('../src/question-recovery.ts');
// Synthetic fixture based on the reported sequence. No private session data.
const frame = '**╭─ ◇ Context for the next question**\n\nThe destination determines the next step.\n\n**╰─ Your choice follows below ↓**';
const text = value => ({ type: 'text', text: value });
const call = { type: 'toolCall', name: 'ask_user_question', id: 'question', arguments: {} };

async function harness(decision = 'recover', overrides = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-questions-recovery-'));
  await mkdir(join(cwd, '.pi'));
  await writeFile(join(cwd, '.pi/questions.json'), JSON.stringify({ decisionRule: decision }));
  const { handlers } = await loadExtension();
  const notes = [];
  const ctx = { cwd, mode: 'tui', hasUI: true, isProjectTrusted: () => true,
    ui: { notify: (message, level) => notes.push({ message, level }) }, ...overrides };
  const emit = async (type, event = {}) => {
    let result;
    for (const handler of handlers.get(type) ?? []) result = await handler({ type, ...event }, ctx) ?? result;
    return result;
  };
  const start = () => emit('before_agent_start', { messageType: 'user' });
  const turn = (...content) => emit('turn_end', { outcome: 'completed', message: { role: 'assistant', content } });
  const boundary = () => emit('agent_before_settle', { outcome: 'completed', entries: [] });
  await start();
  return { ctx, notes, emit, start, turn, boundary };
}

test('only trailing unquoted context frames announce a question', () => {
  assert.equal(announcesQuestion(frame), true);
  assert.equal(announcesQuestion('````markdown\n```\n' + frame + '\n````'), false);
  assert.equal(announcesQuestion('~~~markdown\n~~\n' + frame + '\n~~~'), false);
  for (const value of ['I will ask now.', `\`\`\`markdown\n${frame}\n\`\`\``, frame.split('\n').map(line => `> ${line}`).join('\n'), `"${frame}"`, `${frame}\nThis was an example.`, '**╭─ ◇ Context for the next question**']) {
    assert.equal(announcesQuestion(value), false, value);
  }
});

test('extractFramedContext returns the plain inner text of a complete frame', () => {
  assert.equal(extractFramedContext(frame), 'The destination determines the next step.');
  assert.equal(extractFramedContext(`Intro.\n\n${frame}\n\nAfter.`), 'The destination determines the next step.');
  assert.equal(extractFramedContext('**╭─ ◇ Context for the next question**\n\nNever closed.'), undefined);
  assert.equal(extractFramedContext('```markdown\n' + frame + '\n```'), undefined);
  assert.equal(extractFramedContext(frame.split('\n').map(line => `> ${line}`).join('\n')), undefined);
  assert.equal(extractFramedContext('plain text'), undefined);
});

test('unmatched announcement gets one correction; promise-only recovery cannot loop', async () => {
  const h = await harness();
  await h.turn(text(frame));
  const correction = await h.boundary();
  assert.equal(correction.continue, true);
  assert.equal(correction.entries.length, 1);
  assert.equal(correction.entries[0].type, 'custom_message');
  assert.equal(correction.entries[0].display, false);
  assert.match(correction.entries[0].content, /grants no permission/);
  await h.turn(text('I will ask it properly now.'));
  assert.equal(await h.boundary(), undefined);
  assert.equal(h.notes.at(-1).level, 'warning');
  assert.equal(await h.boundary(), undefined);
  assert.equal(h.notes.length, 2);
});

test('repeating the frame cannot buy a second recovery attempt', async () => {
  const h = await harness();
  await h.turn(text(frame));
  await h.boundary();
  await h.turn(text(frame));
  assert.equal(await h.boundary(), undefined);
});

test('a later question call satisfies the announcement', async () => {
  const h = await harness();
  await h.turn(text(frame), call);
  assert.equal(await h.boundary(), undefined);
  await h.turn(text(frame));
  await h.emit('tool_execution_end', { toolName: 'ask_user_question', result: { details: { status: 'answered' } } });
  assert.equal(await h.boundary(), undefined);
});

test('an earlier question cannot satisfy a new announcement', async () => {
  const h = await harness();
  await h.turn(call, text(frame));
  assert.equal((await h.boundary()).continue, true);
});

test('cancelled, unavailable, and failed attempts suppress recovery for the interaction', async () => {
  for (const [status, isError] of [['cancelled', false], ['unavailable', false], [undefined, true]]) {
    const h = await harness();
    await h.turn(text(frame));
    await h.emit('tool_execution_end', { toolName: 'ask_user_question', result: { details: { status } }, isError });
    await h.turn(text(frame));
    assert.equal(await h.boundary(), undefined);
    assert.equal(h.notes.length, 0);
  }
});

test('clarification prose, user reports, and thinking do not trigger recovery', async () => {
  const h = await harness();
  await h.emit('message_start', { message: { role: 'user', content: [text(frame)] } });
  await h.turn({ type: 'thinking', thinking: frame }, text('Here is the clarification.'));
  assert.equal(await h.boundary(), undefined);
});

test('on, off, missing, and invalid decisions never request a retry', async () => {
  for (const mode of ['on', 'off', undefined, 'invalid']) {
    const h = await harness(mode);
    if (mode === undefined) {
      await writeFile(join(h.ctx.cwd, '.pi/questions.json'), '{}');
      await h.start();
    }
    await h.turn(text(frame));
    assert.equal(await h.boundary(), undefined);
  }
});

test('headless, RPC, and untrusted interactions never request a retry', async () => {
  for (const overrides of [{ hasUI: false }, { mode: 'rpc' }, { isProjectTrusted: () => false }]) {
    const h = await harness('recover', overrides);
    await h.turn(text(frame));
    assert.equal(await h.boundary(), undefined);
  }
});

test('aborted and error boundaries do not continue', async () => {
  const h = await harness();
  await h.turn(text(frame));
  for (const outcome of ['aborted', 'error']) {
    assert.equal(await h.emit('agent_before_settle', { outcome, entries: [] }), undefined);
  }
  h.ctx.signal = AbortSignal.abort();
  assert.equal(await h.boundary(), undefined);
});

test('new user input resets the retry budget, including steering', async () => {
  const h = await harness();
  await h.turn(text(frame));
  await h.boundary();
  await h.emit('message_start', { message: { role: 'user' } });
  await h.turn(text(frame));
  assert.equal((await h.boundary()).continue, true);
});

test('settlement, tree changes, and shutdown clear pending announcements', async () => {
  for (const event of ['agent_settled', 'session_tree', 'session_shutdown']) {
    const h = await harness();
    await h.turn(text(frame));
    await h.emit(event);
    assert.equal(await h.boundary(), undefined);
    await h.start();
    await h.turn(text(frame));
    assert.equal((await h.boundary()).continue, true);
  }
});

test('boundary proposals preserve entries from other extensions', async () => {
  const h = await harness();
  await h.turn(text(frame));
  const entry = { type: 'custom', customType: 'other', data: {} };
  const result = await h.emit('agent_before_settle', { outcome: 'completed', entries: [entry] });
  assert.equal(result.entries[0], entry);
  assert.equal(result.entries.length, 2);
});
