import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const entry = process.env.PI_CODING_AGENT_ENTRY;
test("installed Pi: question dialogs, startup choices, key protocols, and bounded recovery projection", {
  skip: !entry && "Set PI_CODING_AGENT_ENTRY to installed Pi dist/index.js",
}, async () => {
  const require = createRequire(entry);
  const { createJiti } = await import(require.resolve("jiti"));
  const tuiPath = require.resolve("@earendil-works/pi-tui");
  const jiti = createJiti(import.meta.url, { alias: {
    "@earendil-works/pi-coding-agent": entry,
    "@earendil-works/pi-tui": tuiPath,
    "typebox": require.resolve("typebox"),
  } });
  const { visibleWidth } = await import(tuiPath);
  const { default: extension } = await jiti.import("../extensions/questions/index.ts");
  let tool;
  const events = [];
  extension({
    registerTool(value) { tool = value; },
    registerCommand() {},
    getActiveTools() { return ['ask_user_question']; },
    on(event) { events.push(event); return () => {}; },
  });
  assert.equal(tool.name, "ask_user_question");
  assert.deepEqual(events, ['before_agent_start', 'before_agent_start', 'message_start', 'turn_end', 'tool_execution_end', 'agent_before_settle', 'agent_settled', 'session_tree', 'session_shutdown', 'session_start']);
  assert.equal(tool.exposure, "model-only");
  assert.ok(tool.promptGuidelines.some(line => line.includes("answer it in prose and end the turn")));
  const options = [{ label: "First", value: "first", description: "A longer description that wraps on narrow terminals." }];
  const clarification = "what did the alb guide say?";
  const cases = [
    [{ question: "Text?" }, ["answer", "\r"], "answered", "text"],
    [{ question: "Single?", options }, ["1", "\x1b[B", "\x1b[B", "\r"], "answered", "option"],
    [{ question: "Other?", options }, ["\x1b[B", "\r", "custom", "\r", "\x1b[B", "\r"], "answered", "custom", "custom"],
    [{ question: "Multi other?", options, multiSelect: true }, ["\x1b[B", "\r", "custom", "\r", "\x1b[B", "\r"], "answered", "custom", "custom"],
    [{ question: "Multi?", options, multiSelect: true }, [" ", "\x1b[B", "\x1b[B", "\r"], "answered", "option"],
    [{ question: "Cancel?", options }, ["\x1b"], "cancelled", undefined],
    [{ question: "Clarify text?" }, [clarification, "\r"], "answered", "text"],
    [{ question: "Clarify other?", options }, ["\x1b[B", "\r", clarification, "\r", "\x1b[B", "\r"], "answered", "custom", clarification],
    [{ question: "Clarify multi?", options, multiSelect: true }, ["\x1b[B", "\r", clarification, "\r", "\x1b[B", "\r"], "answered", "custom", clarification],
    [{ question: "Clarify mixed?", options, multiSelect: true }, [" ", "\x1b[B", "\r", clarification, "\r", "\x1b[B", "\r"], "answered", "option", clarification],
    [{ question: "Clarify single mixed?", options }, ["1", "\x1b[B", "\r", clarification, "\r", "\x1b[B", "\r"], "answered", "option", clarification],
    [{ question: "Ctrl enter?", options }, ["1", "\x1b[13;5u"], "answered", "option"],
    [{ question: "Ctrl enter note?", options }, ["1", "\x1b[B", "\x1b[B", "\r", "note", "\x1b[13;5u"], "answered", "option", "note"],
  ];
  for (const [params, keys, status, answerType, customText] of cases) {
    const result = await tool.execute("test", params, undefined, undefined, {
      mode: "tui", hasUI: true,
      ui: { custom(factory) {
        return new Promise(resolve => {
          let component;
          const done = value => { component?.dispose?.(); resolve(value); };
          component = factory({ requestRender() {}, terminal: { rows: 24 } }, {
            fg: (_color, text) => text, bold: text => text,
          }, {}, done);
          for (const width of [80, 20, 1, 40]) {
            assert.ok(component.render(width).every(line => visibleWidth(line) <= width));
          }
          component.invalidate();
          for (const key of keys) {
            component.handleInput(key);
            for (const width of [80, 20, 1, 40]) {
              const lines = component.render(width);
              assert.ok(lines.every(line => visibleWidth(line) <= width));
              const labelIndex = lines.indexOf("Your answer");
              if (labelIndex >= 0) {
                assert.equal(visibleWidth(lines[labelIndex + 1]), width);
                assert.doesNotMatch(lines[labelIndex + 1], /^ /);
                if (params.options) assert.ok(lines.some(line => line.includes("First")));
              }
            }
          }
        });
      } },
    });
    assert.equal(result.details.status, status);
    assert.equal(result.details.answers[0]?.type, answerType);
    const text = result.content[0].text;
    const custom = result.details.answers.find(answer => answer.type === "custom");
    if (answerType === "text" || custom) {
      assert.match(text, /If the reply asks a question or requests clarification, answer it in prose and end the turn\./);
      assert.match(text, /For clarification replies, do not repeat or rephrase the pending decision in that turn, and wait for the user's next message\./);
    }
    if (custom) {
      assert.match(text, /User supplied a custom reply:/);
      assert.equal(custom.value, customText);
      if (result.details.answers.some(answer => answer.type === "option")) {
        assert.match(text, params.multiSelect ? /User selected:\n- 1\. First/ : /User selected: 1\. First/);
        assert.doesNotMatch(text, /No listed option was selected/);
      } else {
        assert.match(text, /No listed option was selected\./);
      }
    }
    if (status === "cancelled") assert.match(text, /unless the user requests it/);
    assert.equal(result.terminate, undefined);
  }

  const { createStartupOffer } = await jiti.import('../src/startup-offer.ts');
  for (const [keys, expected] of [
    [['\r'], 'Yes'], [['\x1b[B', '\r'], 'Yes, with one retry'], [['\x1b[B', '\x1b[B', '\r'], 'No'],
    [['\x1b'], undefined], [['\x1b[13;65u'], 'Yes'], [['\x1b[13;129u'], 'Yes'], [['\x1b[13;193u'], 'Yes'],
  ]) {
    let answer = 'pending';
    const component = createStartupOffer({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text }, {}, value => { answer = value; });
    for (const width of [20, 40, 88]) assert.ok(component.render(width).every(line => visibleWidth(line) <= width));
    for (const key of keys) component.handleInput(key);
    assert.equal(answer, expected);
  }

  const releaseCheck = [];
  const releaseComponent = createStartupOffer({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text }, {}, value => releaseCheck.push(value));
  releaseComponent.handleInput('\x1b[13;1:3u');
  releaseComponent.handleInput('\x1b[13;5u');
  assert.deepEqual(releaseCheck, []);

  // Real installed-Pi boundary dispatch and session projection, without a provider request.
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ExtensionRunner, SessionManager, createExtensionRuntime } = await import(entry);
  const cwd = await mkdtemp(join(tmpdir(), 'pi-questions-installed-'));
  try {
    await mkdir(join(cwd, '.pi'));
    await writeFile(join(cwd, '.pi/questions.json'), '{"decisionRule":"recover"}');
    const handlers = new Map();
    let active = ['ask_user_question'];
    extension({ registerTool() {}, registerCommand() {}, getActiveTools: () => active, on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(handler);
    } });
    const sm = SessionManager.inMemory(cwd);
    const runner = new ExtensionRunner([{ path: 'pi-questions', handlers }], createExtensionRuntime(), cwd, sm, {});
    const notes = [], errors = [];
    runner.onError(error => errors.push(error));
    runner.bindCore({ getActiveTools: () => active }, {
      getModel: () => undefined, getScopedModels: () => [], isIdle: () => false, isProjectTrusted: () => true,
      getSignal: () => undefined, hasPendingMessages: () => false, getSystemPrompt: () => '',
    });
    runner.setUIContext({ notify: (message, level) => notes.push({ message, level }) }, 'tui');
    for (const handler of handlers.get('before_agent_start')) await handler({ messageType: 'user' }, runner.createContext());
    const content = [{ type: 'text', text: '**╭─ ◇ Context for the next question**\n\nChoose a destination.\n\n**╰─ Your choice follows below ↓**' }];
    const message = { role: 'assistant', content, stopReason: 'stop', timestamp: Date.now() };
    const messageEntryId = sm.appendMessage(message);
    const preview = () => ({ messages: sm.buildSessionContext().messages });
    await runner.emitBoundary({ type: 'turn_end', outcome: 'completed', message, messageEntryId, toolResults: [], toolResultEntryIds: [], turnIndex: 0, timestamp: Date.now() }, preview);
    const boundary = await runner.emitBoundary({ type: 'agent_before_settle', outcome: 'completed' }, preview);
    assert.equal(boundary.valid, true);
    assert.equal(boundary.continue, true);
    const correction = boundary.entries[0];
    sm.appendCustomMessageEntry(correction.customType, correction.content, correction.display);
    assert.ok(sm.buildSessionContext().messages.some(message => JSON.stringify(message.content).includes('Call ask_user_question now')));
    assert.equal(sm.getEntry(messageEntryId).message.content, content);
    assert.equal((await runner.emitBoundary({ type: 'agent_before_settle', outcome: 'completed' }, preview)).continue, false);
    assert.equal(notes.at(-1).level, 'warning');
    assert.deepEqual(errors, []);

    for (const handler of handlers.get('before_agent_start')) await handler({ messageType: 'user' }, runner.createContext());
    await runner.emitBoundary({ type: 'turn_end', outcome: 'completed', message, messageEntryId, toolResults: [], toolResultEntryIds: [], turnIndex: 0, timestamp: Date.now() }, preview);
    active = [];
    assert.equal((await runner.emitBoundary({ type: 'agent_before_settle', outcome: 'completed' }, preview)).continue, false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
