import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerStoreRoot,
  answersPath,
  readAnswers,
  recordQuestionResult,
} from "../src/answer-store.ts";
import { loadExtension, tick } from "./helpers/extension.js";

async function tempDir(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

async function withDataRoot(root, fn) {
  const previous = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = root;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
  }
}

async function projectWithConfig(config) {
  const cwd = await tempDir("pi-questions-command-project-");
  if (config !== undefined) {
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "questions.json"), JSON.stringify(config), "utf8");
  }
  return cwd;
}

function host(cwd) {
  const notes = [];
  const ctx = {
    cwd,
    isProjectTrusted: () => true,
    ui: {
      notify: (message, level) => notes.push({ message, level }),
    },
  };
  return { ctx, notes };
}

// Capture the custom browser component so tests can drive handleInput like a
// terminal. Key names match the test-double Key values ('down', 'enter', ...).
async function startBrowser(cwd, commands, args = "") {
  const notes = [];
  let component;
  let signalOpen;
  const opened = new Promise((resolve) => { signalOpen = resolve; });
  const ctx = {
    cwd,
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    ui: {
      notify: (message, level) => notes.push({ message, level }),
      custom(factory) {
        return new Promise((resolve) => {
          const done = (value) => { component?.dispose?.(); resolve(value); };
          component = factory(
            { requestRender() {}, terminal: { rows: 24, columns: 80 } },
            { fg: (_color, text) => text, bold: (text) => text },
            {},
            done,
          );
          signalOpen();
        });
      },
    },
  };
  const handlerPromise = commands.get("questions").handler(args, ctx);
  await opened;
  // File appends behind delete settle over a few macrotasks.
  async function settle() { for (let i = 0; i < 10; i++) { await tick(); await new Promise((resolve) => setTimeout(resolve, 5)); } }
  async function keys(...sent) {
    for (const key of sent) {
      component.handleInput(key);
      await settle();
    }
  }
  const render = (width = 80) => component.render(width).join("\n");
  async function send(key) { component.handleInput(key); await settle(); }
  return { ctx, notes, keys, send, render, done: handlerPromise };
}

async function record(cwd, id, question, timestamp, answers, contextMessage) {
  const root = answerStoreRoot();
  const projectPath = await realpath(cwd);
  return recordQuestionResult({
    root,
    projectPath,
    scope: "project",
    id,
    timestamp,
    details: {
      status: "answered",
      question,
      context: `${question} details`,
      mode: "text",
      answers: answers ?? [{ type: "text", label: `Answer for ${question}`, value: `Answer for ${question}` }],
    },
    ...(contextMessage ? { contextMessage } : {}),
  });
}

test("questions command reports off status and refuses actions while the store is off", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig();
    const { commands } = await loadExtension();
    const command = commands.get("questions");
    assert.ok(command);
    const statusHost = host(cwd);
    await command.handler("status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Answer store: off/);
    assert.match(statusHost.notes.at(-1).message, /No records are written while the store is off/);

    const openHost = host(cwd);
    await command.handler("", openHost.ctx);
    assert.match(openHost.notes.at(-1).message, /Answer store is off/);
    assert.match(openHost.notes.at(-1).message, /answerStore to "on"/);
  });
});

test("questions command reports invalid configuration and missing trust", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const invalidCwd = await projectWithConfig({ answerStore: "maybe" });
    const { commands } = await loadExtension();
    const command = commands.get("questions");
    const invalidHost = host(invalidCwd);
    await command.handler("", invalidHost.ctx);
    assert.match(invalidHost.notes.at(-1).message, /answerStore must be "off" or "on"/);

    const trustedCwd = await projectWithConfig({ answerStore: "on" });
    const untrustedHost = host(trustedCwd);
    untrustedHost.ctx.isProjectTrusted = () => false;
    await command.handler("", untrustedHost.ctx);
    assert.match(untrustedHost.notes.at(-1).message, /not trusted/);

    const usageHost = host(trustedCwd);
    usageHost.ctx.mode = "tui";
    usageHost.ctx.hasUI = true;
    usageHost.ctx.ui.custom = () => Promise.resolve({});
    await command.handler("curated", usageHost.ctx);
    assert.match(usageHost.notes.at(-1).message, /Usage: \/questions \[user\] \[status\]/);
  });
});

test("browser previews records and deletes with confirmation by appending a tombstone", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z", undefined, "First context text.");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    const { commands } = await loadExtension();

    const browser = await startBrowser(cwd, commands, "");

    // Opens into the visible list, newest first.
    let view = browser.render();
    assert.ok(view.split("\n")[0].startsWith("─"));
    assert.ok(view.split("\n").at(-1).startsWith("─"));
    assert.match(view, /Questions — project · 2 answers/);
    assert.match(view, /> 2026-12-29 Second\?$/m);
    assert.doesNotMatch(view, /Answer for Second/);
    assert.match(view, /→ preview/);
    assert.match(view, /d delete/);
    assert.doesNotMatch(view, /Tab|curated|export|◆/);
    assert.ok(view.split("\n").some((line) => line.startsWith("🏠[F1] ")));

    // Move to q1 and open its preview; the full question and answer show.
    await browser.keys("down");
    assert.match(browser.render(), /> .*First\?/);
    await browser.keys("right");
    view = browser.render();
    assert.match(view, /Preview — project · 2026-12-29 00:00/);
    assert.match(view, /Context\n {2}First context text\./);
    assert.ok(view.indexOf("Context\n") < view.indexOf("\nQuestion\n"));
    assert.match(view, /Question\n {2}First\?/);
    assert.match(view, /Answers\n {2}✓ Answer for First\?/);
    const titleLine = view.split("\n")[1];
    assert.ok(titleLine.trimEnd().endsWith("q1"));
    assert.doesNotMatch(view, /id: q1|curated: d_|single-select ·|· text ·|Options shown/);

    // d in the preview opens the confirmation. Escape returns to the preview.
    await browser.keys("d");
    assert.match(browser.render(), /^ Delete record\?$/m);
    assert.match(browser.render(), /delete marker/);
    await browser.keys("escape");
    assert.match(browser.render(), /Preview — project/);
    await browser.keys("escape");
    assert.match(browser.render(), /> .*First\?/);

    // Delete cancel keeps the record; confirm hides it in the browser and tool.
    await browser.keys("d");
    await browser.keys("escape");
    assert.match(browser.render(), /> .*First\?/);
    assert.equal((await readAnswers(root, projectPath, "project")).records.length, 2);
    await browser.keys("d", "enter");
    assert.match(browser.render(), /Deleted question q1\./);
    assert.match(browser.render(), /Questions — project · 1 answer/);
    assert.doesNotMatch(browser.render(), /First\?/);
    assert.deepEqual((await readAnswers(root, projectPath, "project")).records.map((entry) => entry.id), ["q2"]);

    // The file keeps the record and the delete marker.
    const text = await readFile(answersPath(root, projectPath, "project"), "utf8");
    assert.match(text, /"id":"q1"/);
    assert.match(text, /"deletedRecordId":"q1"/);

    // Status shows visible answers only.
    const statusHost = host(cwd);
    await commands.get("questions").handler("status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Project answers: 1/);
    assert.match(statusHost.notes.at(-1).message, /User answers: 0/);

    await browser.keys("escape");
    await browser.done;
    assert.match(browser.notes.at(-1).message, /Deleted question q1\./);
  });
});

test("browser search filters live, help overlays, and Escape unwinds levels", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    await record(cwd, "q3", "Dark theme?", "2026-12-29T00:00:03.000Z");

    const browser = await startBrowser(cwd, commands, "");
    await browser.keys("/", "d", "a", "r", "k");
    let view = browser.render();
    assert.match(view, /Search: dark/);
    assert.match(view, /Dark theme\?/);
    assert.doesNotMatch(view, /Second\?/);

    // Escape clears search and filter; the full list returns.
    await browser.keys("escape");
    view = browser.render();
    assert.match(view, /Second\?/);
    assert.doesNotMatch(view, /Search:/);

    // ? shows help and returns to the list.
    await browser.keys("?");
    assert.match(browser.render(), /d opens a delete confirmation/);
    await browser.keys("escape");
    assert.match(browser.render(), /Questions — project · 3 answers/);

    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});

test("browser handles the user scope", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const root = answerStoreRoot();
    const projectPath = await realpath(cwd);
    await recordQuestionResult({
      root,
      projectPath,
      scope: "user",
      id: "q_user",
      timestamp: "2026-12-29T00:00:01.000Z",
      details: { status: "answered", question: "Global preference?", mode: "text", answers: [{ type: "text", label: "Dark", value: "Dark" }] },
    });
    assert.equal((await readAnswers(root, projectPath, "project")).records.length, 0);
    assert.equal((await readAnswers(root, projectPath, "user")).records.length, 1);
    const { commands } = await loadExtension();

    const statusHost = host(cwd);
    await commands.get("questions").handler("user status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Scope: user/);
    assert.match(statusHost.notes.at(-1).message, /User answers: 1/);

    const browser = await startBrowser(cwd, commands, "user");
    assert.match(browser.render(), /Questions — user · 1 answer/);
    assert.match(browser.render(), /Global preference\?/);
    assert.ok(browser.render().split("\n").some((line) => line.startsWith("👤[F1] ")));
    // F1 switches the list to the other store and back.
    await browser.keys("f1");
    assert.match(browser.render(), /Questions — project · 0 answers/);
    assert.match(browser.render(), /Now showing project answers\./);
    assert.match(browser.render(), /No project answers recorded yet/);
    assert.doesNotMatch(browser.render(), /Global preference\?/);
    await browser.keys("f1");
    assert.match(browser.render(), /Questions — user · 1 answer/);
    assert.match(browser.render(), /Global preference\?/);
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});

test("browser deletes the previewed record and returns to the list", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");

    const browser = await startBrowser(cwd, commands, "");
    await browser.keys("right");
    assert.match(browser.render(), /Preview — project/);
    await browser.keys("d");
    assert.match(browser.render(), /^ Delete record\?$/m);
    await browser.keys("enter");
    const view = browser.render();
    assert.match(view, /Deleted question q2\./);
    assert.match(view, /Questions — project · 1 answer/);
    assert.doesNotMatch(view, /Preview — project|Second\?/);
    assert.deepEqual((await readAnswers(root, projectPath, "project")).records.map((entry) => entry.id), ["q1"]);
    await browser.keys("escape");
    await browser.done;
    assert.match(browser.notes.at(-1).message, /Deleted question q2\./);
  });
});

test("browser keeps search and deletion controls within a narrow width", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    for (let i = 1; i <= 16; i++) {
      await record(cwd, `q${i}`, `Question ${i}?`, `2026-12-29T00:00:${String(i).padStart(2, "0")}.000Z`, [
        { type: "text", label: "A very long answer ".repeat(8).trim(), value: "long" },
      ]);
    }
    const browser = await startBrowser(cwd, commands, "");
    const assertFits = (width) => {
      for (const line of browser.render(width).split("\n")) {
        const lineWidth = Array.from(line.replace(/\x1b\[[0-9;]*m/g, "")).length;
        assert.ok(lineWidth <= width, `line wider than ${width} columns (${lineWidth}): ${line}`);
      }
    };

    assertFits(8);
    await browser.keys("d");
    assert.match(browser.render(40), /Delete record\?/);
    assertFits(40);
    await browser.keys("escape");

    await browser.keys("/");
    for (let i = 0; i < 60; i++) await browser.keys("x");
    assert.match(browser.render(40), /No records match/);
    assertFits(8);
    assertFits(40);
    await browser.keys("escape", "escape");
    await browser.done;
  });
});

test("browser hides deleted records and non-answered lines left in the file", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    const path = answersPath(root, projectPath, "project");
    await writeFile(path, [
      await readFile(path, "utf8"),
      `${JSON.stringify({ version: 1, id: "q_cancelled", timestamp: "2026-12-29T00:00:03.000Z", status: "cancelled", question: "Cancelled question?", mode: "text", answers: [] })}\n`,
      `${JSON.stringify({ version: 2, id: "x_1", timestamp: "2026-12-29T00:00:04.000Z", deletedRecordId: "q1" })}\n`,
    ].join(""), "utf8");

    const browser = await startBrowser(cwd, commands, "");
    const view = browser.render();
    assert.match(view, /Questions — project · 1 answer/);
    assert.match(view, /Second\?/);
    assert.doesNotMatch(view, /First\?|Cancelled question\?/);
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});

test("browser refuses non-interactive sessions and Escape on a one-record list closes without notes", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    const command = commands.get("questions");

    const rpcHost = host(cwd);
    rpcHost.ctx.mode = "rpc";
    rpcHost.ctx.hasUI = false;
    await command.handler("", rpcHost.ctx);
    assert.match(rpcHost.notes.at(-1).message, /requires interactive mode UI/);

    // Escape on a one-record list closes without notes or writes.
    await record(cwd, "q1", "Question?", "2026-12-29T00:00:01.000Z");
    const browser = await startBrowser(cwd, commands, "");
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});
