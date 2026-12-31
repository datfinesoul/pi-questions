import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CONTEXT_FRAME_GUIDELINE, RULE_END, RULE_START, buildRuleBlock, parseConfig, upsertRuleBlock, writeConfig } from "../src/decision-rule.ts";
import { loadExtension, loadRuntime } from "./helpers/extension.js";
const { OFFER_TITLE, OFFER_PARAGRAPHS, OFFER_CHOICES, OFFER_HINT, STORE_OFFER_TITLE, STORE_OFFER_PARAGRAPHS, STORE_OFFER_CHOICES } = await loadRuntime('../src/startup-offer.ts');

async function project(seed = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-questions-"));
  for (const [name, content] of Object.entries(seed)) {
    await mkdir(join(cwd, name, ".."), { recursive: true });
    await writeFile(join(cwd, name), content, "utf8");
  }
  return cwd;
}

function host(cwd, overrides = {}) {
  const notes = [];
  const prompts = [];
  const statuses = [];
  const ctx = {
    hasUI: true,
    mode: "tui",
    cwd,
    isProjectTrusted: () => true,
    ui: {
      notify: (message, level) => notes.push({ message, level }),
      setStatus: (key, text) => statuses.push({ key, text }),
      select: async (title, options) => {
        const [question, ...rest] = title.split("\n");
        prompts.push({ title: question, details: rest.join("\n"), options });
        return "Yes";
      },
    },
    notes,
    prompts,
    statuses,
    ...overrides,
  };
  ctx.ui.custom = async (factory) => {
    let answer;
    const component = factory({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text }, {}, value => { answer = value; });
    const title = component.render(80)[0].trim();
    const store = title.includes('answer store');
    const [offerTitle, paragraphs, choices] = store
      ? [STORE_OFFER_TITLE, STORE_OFFER_PARAGRAPHS, STORE_OFFER_CHOICES]
      : [OFFER_TITLE, OFFER_PARAGRAPHS, OFFER_CHOICES];
    const choice = await ctx.ui.select([offerTitle, ...paragraphs, OFFER_HINT].join('\n'), choices);
    const index = choices.indexOf(choice);
    if (index < 0) component.handleInput('escape');
    else {
      // Start from the row the dialog marks. The answer-store offer starts on No.
      const marked = component.render(80).find(line => line.includes('❯'))?.trim().replace(/^❯\s*/, '');
      const startIndex = Math.max(0, choices.indexOf(marked));
      for (let i = startIndex; i < index; i++) component.handleInput('down');
      for (let i = startIndex; i > index; i--) component.handleInput('up');
      component.handleInput('enter');
    }
    return answer;
  };
  return ctx;
}

const { handlers } = await loadExtension();
const sessionStart = handlers.get("session_start")[0];
const start = (ctx) => sessionStart({ type: "session_start", reason: "startup" }, ctx);
const readConfigFile = async (cwd) => JSON.parse(await readFile(join(cwd, ".pi", "questions.json"), "utf8"));

test("rule block is created, appended, replaced, and left alone when current", () => {
  const block = buildRuleBlock();
  assert.deepEqual(upsertRuleBlock(""), { content: `${block}\n`, action: "created" });
  assert.deepEqual(upsertRuleBlock("\n\n"), { content: `${block}\n`, action: "created" });
  assert.deepEqual(upsertRuleBlock("# Project\n"), { content: `# Project\n\n${block}\n`, action: "appended" });
  assert.deepEqual(upsertRuleBlock("# Project"), { content: `# Project\n\n${block}\n`, action: "appended" });
  assert.deepEqual(upsertRuleBlock(`# Project\n\n${block}\n\n## After\n`), {
    content: `# Project\n\n${block}\n\n## After\n`,
    action: "unchanged",
  });
  const stale = `# Project\n\n${RULE_START}\nold text\n${RULE_END}\n\n## After\n`;
  assert.deepEqual(upsertRuleBlock(stale), {
    content: `# Project\n\n${block}\n\n## After\n`,
    action: "replaced",
  });
});

test("the decision rule limits interruptions and preserves clarification and cancellation guidance", () => {
  assert.equal(buildRuleBlock(), [
    RULE_START,
    "## Decision questions",
    "",
    "Use `ask_user_question` only when missing information or an unresolved user decision materially affects the work.",
    "Do not ask the user to confirm a clear read-only request.",
    "Do not ask the user to repeat a decision they already made.",
    "Follow any separate access or approval requirements.",
    "Do not list open decisions as prose, except as allowed below.",
    "Write one short message before the tool call with the context the user needs to decide. It does not replace the tool call.",
    CONTEXT_FRAME_GUIDELINE,
    "Ask one question per tool call.",
    "Give options when the choices are known.",
    "If the user replies with a question or asks for clarification, answer it in prose and end the turn.",
    "For clarification replies, do not repeat or rephrase the pending decision in that turn, and wait for the user's next message.",
    "If the user cancels, do not repeat or rephrase the question unless the user requests it.",
    "After clarification or cancellation, you may briefly state that the decision remains open in prose.",
    "",
    RULE_END,
  ].join("\n"));
});

test("a damaged marker pair is never rewritten", () => {
  for (const text of [`# Project\n${RULE_START}\n`, `# Project\n${RULE_END}\n`]) {
    assert.deepEqual(upsertRuleBlock(text), { content: text, action: "invalid" });
  }
});

test("reversed or duplicated markers are damaged and never rewritten", () => {
  const block = buildRuleBlock();
  const damaged = [
    `# Project\n${RULE_END}\nold text\n${RULE_START}\n`,
    `${block}\nmiddle\n${block}\n`,
    `# Project\n${RULE_START}\n${RULE_START}\nold text\n${RULE_END}\n`,
    `# Project\n${RULE_START}\nold text\n${RULE_END}\n${RULE_END}\n`,
  ];
  for (const text of damaged) {
    assert.deepEqual(upsertRuleBlock(text), { content: text, action: "invalid" });
  }
});

test("writeConfig refuses to overwrite a structurally invalid configuration", async () => {
  for (const content of ['{"custom":1, BROKEN', "[]", '"text"']) {
    const cwd = await project({ ".pi/questions.json": content });
    await assert.rejects(writeConfig(cwd, { answerStore: "on" }), /Refusing to overwrite/);
    assert.equal(await readFile(join(cwd, ".pi", "questions.json"), "utf8"), content);
  }
});

test("writeConfig still preserves unknown keys in a valid object", async () => {
  const cwd = await project({ ".pi/questions.json": '{"custom":1,"decisionRule":"maybe"}' });
  await writeConfig(cwd, { answerStore: "on" });
  assert.deepEqual(await readConfigFile(cwd), { custom: 1, decisionRule: "maybe", answerStore: "on" });
});

test("configuration parsing keeps unknown keys and reports invalid values", () => {
  assert.deepEqual(parseConfig(null), { settings: {}, raw: {} });
  assert.deepEqual(parseConfig('{"decisionRule":"on","other":1}'), {
    settings: { decisionRule: "on" },
    raw: { decisionRule: "on", other: 1 },
  });
  assert.equal(parseConfig("").error, undefined);
  assert.match(parseConfig("{oops").error, /not valid JSON/);
  assert.match(parseConfig("[]").error, /JSON object/);
  assert.match(parseConfig('{"decisionRule":"maybe"}').error, /"on", "recover", or "off"/);
});

test("an accepted offer writes the block and records the decision", async () => {
  const cwd = await project({ "AGENTS.md": "# Project\n" });
  const ctx = host(cwd);
  await start(ctx);

  assert.equal(ctx.prompts.length, 2);
  assert.equal(ctx.prompts[0].title, OFFER_TITLE);
  assert.deepEqual(ctx.prompts[0].options, ['Yes', 'Yes, with one retry', 'No']);
  assert.equal(ctx.prompts[0].details, [...OFFER_PARAGRAPHS, OFFER_HINT].join('\n'));
  // The answer-store offer follows because its field is also unset.
  assert.equal(ctx.prompts[1].title, STORE_OFFER_TITLE);
  assert.deepEqual(ctx.prompts[1].options, ['Yes', 'No']);
  assert.equal((await readFile(join(cwd, "AGENTS.md"), "utf8")).startsWith("# Project\n\n"), true);
  assert.match(await readFile(join(cwd, "AGENTS.md"), "utf8"), /ask_user_question/);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "on", answerStore: "on" });
  assert.deepEqual(ctx.notes.map((note) => note.level), ["info", "info"]);
  assert.match(ctx.notes[0].message, /Run \/reload/);
  // The footer keeps the hint after Pi overwrites the chat status line on reload.
  assert.deepEqual(ctx.statuses.at(-1), { key: "pi-questions", text: "Run /reload to load the decision rule" });

  const again = host(cwd);
  await start(again);
  assert.equal(again.prompts.length, 0);
  assert.deepEqual(again.notes, []);
  assert.deepEqual(again.statuses, [{ key: "pi-questions", text: undefined }]);
});

test("the offer creates AGENTS.md when the project has none", async () => {
  const cwd = await project();
  await start(host(cwd));
  assert.equal(existsSync(join(cwd, "AGENTS.md")), true);
  assert.equal((await readFile(join(cwd, "AGENTS.md"), "utf8")), `${buildRuleBlock()}\n`);
});

test("a declined offer is remembered and touches no rule file", async () => {
  const cwd = await project();
  const ctx = host(cwd, { ui: { notify: () => {}, select: async () => "No" } });
  await start(ctx);

  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "off", answerStore: "off" });
  assert.equal(existsSync(join(cwd, "AGENTS.md")), false);
  assert.deepEqual(ctx.notes, []);

  const again = host(cwd, { ui: { notify: () => {}, select: async () => { throw new Error("must not ask"); } } });
  await start(again);
});

test("an existing block does not skip the offer and is not duplicated", async () => {
  const original = `# Project\n\n${buildRuleBlock()}\n`;
  const cwd = await project({ "AGENTS.md": original });
  const ctx = host(cwd);
  await start(ctx);

  assert.equal(ctx.prompts.length, 2);
  assert.equal(await readFile(join(cwd, "AGENTS.md"), "utf8"), original);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "on", answerStore: "on" });
  assert.deepEqual(ctx.notes.map((note) => note.level), ["info", "info"]);
  assert.match(ctx.notes[0].message, /already in .*AGENTS\.md\. No reload is needed/);
  // Nothing was written, so nothing needs a reload.
  assert.deepEqual(ctx.statuses, [{ key: "pi-questions", text: undefined }]);
});

test("dismissing the offer records nothing and asks again next session", async () => {
  const cwd = await project();
  await start(host(cwd, { ui: { notify: () => {}, select: async () => undefined } }));

  assert.equal(existsSync(join(cwd, ".pi", "questions.json")), false);
  assert.equal(existsSync(join(cwd, "AGENTS.md")), false);

  const again = host(cwd);
  await start(again);
  // Escape deferred both offers, so next session shows both again.
  assert.equal(again.prompts.length, 2);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "on", answerStore: "on" });
});

test("escaping the answer-store offer records nothing and offers again next session", async () => {
  const cwd = await project({ ".pi/questions.json": '{"decisionRule":"off"}' });
  await start(host(cwd, { ui: { notify: () => {}, setStatus: () => {}, select: async () => undefined } }));

  // Escape writes nothing, so the store stays off for that session and unset.
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "off" });

  const again = host(cwd);
  await start(again);
  assert.equal(again.prompts.length, 1);
  assert.equal(again.prompts[0].title, STORE_OFFER_TITLE);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "off", answerStore: "on" });
});

test("declining leaves an existing block in place", async () => {
  const original = `# Project\n\n${buildRuleBlock()}\n`;
  const cwd = await project({ "AGENTS.md": original });
  await start(host(cwd, { ui: { notify: () => {}, setStatus: () => {}, select: async () => "No" } }));

  assert.equal(await readFile(join(cwd, "AGENTS.md"), "utf8"), original);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "off", answerStore: "off" });
});

test("a recorded decision refreshes the previous rule and preserves surrounding instructions", async () => {
  const previousRule = [
    RULE_START,
    "## Decision questions",
    "",
    "When the next step depends on a choice, call the `ask_user_question` tool before you continue, unless an exception below applies.",
    "Do not list open decisions as prose, except as allowed below.",
    "Ask one question per tool call.",
    "Give options when the choices are known.",
    "",
    RULE_END,
  ].join("\n");
  const before = "# Project\n\nKeep these instructions.\n\n";
  const after = "\n\n## After\nKeep these too.\n";
  const cwd = await project({
    ".pi/questions.json": '{"decisionRule":"on","answerStore":"off"}',
    "AGENTS.md": `${before}${previousRule}${after}`,
  });
  const ctx = host(cwd);
  await start(ctx);

  assert.equal(ctx.prompts.length, 0);
  assert.equal(await readFile(join(cwd, "AGENTS.md"), "utf8"), `${before}${buildRuleBlock()}${after}`);
  assert.match(ctx.notes[0].message, /Run \/reload/);
  assert.deepEqual(ctx.statuses.at(-1), { key: "pi-questions", text: "Run /reload to load the decision rule" });
});

test("a recorded decision restores a deleted block", async () => {
  const cwd = await project({ ".pi/questions.json": '{"decisionRule":"on","answerStore":"off"}', "AGENTS.md": "# Project\n" });
  const ctx = host(cwd);
  await start(ctx);
  assert.equal((await readFile(join(cwd, "AGENTS.md"), "utf8")).includes(RULE_START), true);
  assert.equal(ctx.prompts.length, 0);
});

test("headless sessions write nothing and record nothing", async () => {
  const cwd = await project();
  const ctx = host(cwd, { hasUI: false });
  await start(ctx);
  assert.equal(ctx.prompts.length, 0);
  assert.equal(existsSync(join(cwd, "AGENTS.md")), false);
  assert.equal(existsSync(join(cwd, ".pi", "questions.json")), false);
});

test("an untrusted project is left alone", async () => {
  const cwd = await project();
  const ctx = host(cwd, { isProjectTrusted: () => false });
  await start(ctx);
  assert.equal(ctx.prompts.length, 0);
  assert.equal(existsSync(join(cwd, "AGENTS.md")), false);
});

test("an invalid configuration is reported before the offer", async () => {
  const cwd = await project({ ".pi/questions.json": '{"decisionRule":"maybe"}' });
  const ctx = host(cwd);
  await start(ctx);

  assert.match(ctx.notes[0].message, /decisionRule must be "on", "recover", or "off"/);
  assert.equal(ctx.notes[0].level, "warning");
  assert.equal(ctx.prompts.length, 2);
  assert.deepEqual(await readConfigFile(cwd), { decisionRule: "on", answerStore: "on" });
});

test("a structurally invalid configuration is reported and left alone", async () => {
  for (const broken of ['{"custom":1, BROKEN', "[]"]) {
    const cwd = await project({ ".pi/questions.json": broken, "AGENTS.md": "# Project\n" });
    const ctx = host(cwd);
    await start(ctx);

    assert.match(ctx.notes[0].message, /configuration/);
    assert.equal(ctx.notes[0].level, "warning");
    // No offer can ever be recorded in this file, so startup setup writes nothing:
    // no prompts, no rule block, and the broken contents stay intact.
    assert.equal(ctx.prompts.length, 0);
    assert.equal(await readFile(join(cwd, ".pi", "questions.json"), "utf8"), broken);
    assert.equal(await readFile(join(cwd, "AGENTS.md"), "utf8"), "# Project\n");
    assert.equal(ctx.notes.some((note) => note.message.includes("setup failed")), false);
  }
});

test("a damaged marker pair reports a warning and records nothing", async () => {
  const cwd = await project({ "AGENTS.md": `# Project\n${RULE_START}\n` });
  const ctx = host(cwd);
  await start(ctx);

  assert.equal(ctx.prompts.length, 1);
  assert.equal(ctx.notes[0].level, "warning");
  assert.match(ctx.notes[0].message, /damaged decision-rule markers/);
  assert.equal(existsSync(join(cwd, ".pi", "questions.json")), false);
  assert.equal(await readFile(join(cwd, "AGENTS.md"), "utf8"), `# Project\n${RULE_START}\n`);
});

test('the retry choice is recorded and maintained without another offer', async () => {
  const cwd = await project({ '.pi/questions.json': '{"other":1}' });
  const ctx = host(cwd, { ui: { notify: () => {}, select: async (_title, options) => options.includes('Yes, with one retry') ? 'Yes, with one retry' : 'No' } });
  await start(ctx);
  assert.deepEqual(await readConfigFile(cwd), { other: 1, decisionRule: 'recover', answerStore: 'off' });
  assert.equal(await readFile(join(cwd, 'AGENTS.md'), 'utf8'), `${buildRuleBlock()}\n`);
  const again = host(cwd);
  await start(again);
  assert.equal(again.prompts.length, 0);
  assert.equal((await readConfigFile(cwd)).decisionRule, 'recover');
});

test('only unset fields are offered', async () => {
  // Decision already set: only the answer-store offer appears.
  const storeOnly = await project({ '.pi/questions.json': '{"decisionRule":"off"}' });
  const storeCtx = host(storeOnly);
  await start(storeCtx);
  assert.equal(storeCtx.prompts.length, 1);
  assert.equal(storeCtx.prompts[0].title, STORE_OFFER_TITLE);
  assert.deepEqual(await readConfigFile(storeOnly), { decisionRule: 'off', answerStore: 'on' });

  // Answer store already set: only the decision offer appears.
  const decisionOnly = await project({ '.pi/questions.json': '{"answerStore":"on"}' });
  const decisionCtx = host(decisionOnly);
  await start(decisionCtx);
  assert.equal(decisionCtx.prompts.length, 1);
  assert.equal(decisionCtx.prompts[0].title, OFFER_TITLE);
  assert.deepEqual(await readConfigFile(decisionOnly), { answerStore: 'on', decisionRule: 'on' });
});

test('RPC startup does not open a terminal offer or record a decision', async () => {
  const cwd = await project();
  const ctx = host(cwd, { mode: 'rpc' });
  await start(ctx);
  assert.equal(ctx.prompts.length, 0);
  assert.equal(existsSync(join(cwd, '.pi/questions.json')), false);
});
