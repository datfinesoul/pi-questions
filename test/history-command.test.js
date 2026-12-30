import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerStoreRoot,
  promoteRecord,
  readCuratedRecords,
  readRawRecords,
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

function host(cwd, inputs = []) {
  const notes = [];
  let inputIndex = 0;
  const ctx = {
    cwd,
    isProjectTrusted: () => true,
    ui: {
      notify: (message, level) => notes.push({ message, level }),
      input: async () => inputs[inputIndex++],
    },
  };
  return { ctx, notes };
}

// Capture the custom browser component so tests can drive handleInput like a
// terminal. Key names match the test-double Key values ('down', 'tab', ...).
async function startBrowser(cwd, commands, args = "", inputs = []) {
  const notes = [];
  let inputIndex = 0;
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
      input: async () => inputs[inputIndex++],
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
  // File appends behind promote/correct settle over a few macrotasks.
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

    const rawHost = host(cwd);
    await command.handler("raw", rawHost.ctx);
    assert.match(rawHost.notes.at(-1).message, /Answer store is off/);
    assert.match(rawHost.notes.at(-1).message, /answerStore to "on"/);
  });
});

test("questions command reports invalid configuration and missing trust", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const invalidCwd = await projectWithConfig({ answerStore: "maybe" });
    const { commands } = await loadExtension();
    const command = commands.get("questions");
    const invalidHost = host(invalidCwd);
    await command.handler("raw", invalidHost.ctx);
    assert.match(invalidHost.notes.at(-1).message, /answerStore must be "off" or "on"/);

    const trustedCwd = await projectWithConfig({ answerStore: "on" });
    const untrustedHost = host(trustedCwd);
    untrustedHost.ctx.isProjectTrusted = () => false;
    await command.handler("raw", untrustedHost.ctx);
    assert.match(untrustedHost.notes.at(-1).message, /not trusted/);
  });
});

test("browser previews, curates with c, tabs to curated, exports with e, and deletes with d", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z", undefined, "First context text.");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    const { commands } = await loadExtension();

    const exportPath = join(cwd, "reports", "decisions.md");
    const browser = await startBrowser(cwd, commands, "", [exportPath]);

    // Opens straight into the raw list, newest first, answers visible inline.
    let view = browser.render();
    assert.ok(view.split("\n")[0].startsWith("─"));
    assert.ok(view.split("\n").at(-1).startsWith("─"));
    assert.match(view, /Questions — Raw · project · 2 raw · 0 curated/);
    assert.match(view, /> 2026-12-29 Second\?$/m);
    assert.doesNotMatch(view, /Answer for Second/);
    assert.doesNotMatch(view, /answered|cancelled/);
    assert.match(view, /Tab curated/);
    assert.ok(view.split("\n").some((line) => line.startsWith("🏠[F1] ")));

    // Move to q1 and open its preview; the full question and answer show.
    await browser.keys("down");
    assert.match(browser.render(), /> .*First\?/);
    await browser.keys("right");
    view = browser.render();
    assert.match(view, /Preview — raw/);
    assert.match(view, /Context\n {2}First context text\./);
    assert.ok(view.indexOf("Context\n") < view.indexOf("\nQuestion\n"));
    assert.match(view, /Question\n {2}First\?/);
    assert.match(view, /Answers\n {2}✓ Answer for First\?/);
    const titleLine = view.split("\n")[1];
    assert.match(titleLine, /Preview — raw · 2026-12-29 00:00/);
    assert.ok(titleLine.trimEnd().endsWith("q1"));
    assert.doesNotMatch(view, /id: q1|curated: d_|single-select ·|· text ·|Options shown/);
    await browser.keys("escape");
    assert.match(browser.render(), /> .*First\?/);

    // c asks for inline confirmation; Escape cancels without writing.
    await browser.keys("c");
    assert.match(browser.render(), /^ Promote to curated\?$/m);
    assert.doesNotMatch(browser.render(), /Promote raw record q1/);
    await browser.keys("escape");
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);

    // c + Enter promotes and stays in the browser.
    await browser.keys("c", "enter");
    assert.match(browser.render(), /Promoted q1 as curated decision d_/);
    assert.match(browser.render(), /> 2026-12-29 ◆ First\?/);
    assert.doesNotMatch(browser.render(), /\[curated\]/);
    let curated = (await readCuratedRecords(root, projectPath, "project")).records;
    assert.equal(curated.length, 1);
    const firstCurated = curated[0];
    assert.equal(firstCurated.sourceRecordId, "q1");
    assert.equal(firstCurated.corrects, undefined);

    // Tab switches to curated; e closes and runs the export prompt.
    await browser.keys("tab");
    view = browser.render();
    assert.match(view, /Questions — Curated · project · 2 raw · 1 curated/);
    assert.match(view, /First\?$/m);
    assert.doesNotMatch(view, /Answer for First/);
    await browser.keys("e");
    await browser.done;
    assert.equal(browser.notes.length, 2);
    assert.match(browser.notes[0].message, /Promoted q1 as curated decision d_/);
    assert.match(browser.notes.at(-1).message, new RegExp(`Exported curated project decisions to ${exportPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    const markdown = await readFile(exportPath, "utf8");
    assert.match(markdown, /## First\?/);
    assert.doesNotMatch(markdown, /## Second\?/);

    // The status and direct export subcommands keep their old behavior.
    const statusHost = host(cwd);
    await commands.get("questions").handler("status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Project raw records: 2/);
    assert.match(statusHost.notes.at(-1).message, /Project current curated records: 1/);

    const jsonPath = join(cwd, "decisions.json");
    const exportHost = host(cwd);
    await commands.get("questions").handler(`export ${jsonPath}`, exportHost.ctx);
    const json = JSON.parse(await readFile(jsonPath, "utf8"));
    assert.equal(json.length, 1);
    assert.equal(json[0].record.id, "q1");
    assert.equal(json[0].corrects, undefined);

    // d asks for inline confirmation. Cancelling keeps the record; confirming
    // hides the promoted question and its curated decision everywhere.
    const deleter = await startBrowser(cwd, commands, "raw");
    await deleter.keys("down", "d");
    assert.match(deleter.render(), /^ Delete record\?$/m);
    assert.doesNotMatch(deleter.render(), /Delete question q1\?|Delete curated decision d_/);
    assert.match(deleter.render(), /curated decisions are hidden too/);
    assert.match(deleter.render(), /delete marker/);
    await deleter.keys("escape");
    assert.match(deleter.render(), /> .*First\?/);
    await deleter.keys("d", "enter");
    assert.match(deleter.render(), /Deleted question q1\./);
    assert.deepEqual((await readRawRecords(root, projectPath, "project")).records.map((record) => record.id), ["q2"]);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);
    assert.match(deleter.render(), /1 raw · 0 curated/);
    assert.doesNotMatch(deleter.render(), /First\?/);
    await deleter.keys("tab");
    assert.match(deleter.render(), /No current curated project decisions yet/);
    await deleter.keys("escape");
    await deleter.done;
    assert.match(deleter.notes.at(-1).message, /Deleted question q1\./);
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

    const browser = await startBrowser(cwd, commands, "raw");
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
    assert.match(browser.render(), /Tab switches between Raw and Curated/);
    await browser.keys("escape");
    assert.match(browser.render(), /Questions — Raw/);

    // Tab to the empty curated tab, then Escape closes with no notes.
    await browser.keys("tab");
    assert.match(browser.render(), /No current curated project decisions yet/);
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});

test("browser Tab during search switches tab and keeps searching there", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q2", id: "d1" });

    const browser = await startBrowser(cwd, commands, "raw");
    await browser.keys("/", "s", "e", "c");
    assert.match(browser.render(), /Questions — Raw · project · 2 raw · 1 curated · filter "sec"/);
    assert.match(browser.render(), /Second\?/);
    assert.doesNotMatch(browser.render(), /First\?/);

    // Tab switches to Curated and keeps searching: the same query filters
    // the curated records at once, and typing keeps refining it there.
    await browser.keys("tab");
    let view = browser.render();
    assert.match(view, /Questions — Curated · project · 2 raw · 1 curated · filter "sec"/);
    assert.match(view, /Search: sec/);
    assert.match(view, /Second\?/);
    await browser.keys("o");
    assert.match(browser.render(), /Search: seco/);
    assert.match(browser.render(), /Second\?/);
    // Tab again switches back to Raw, still searching.
    await browser.keys("tab");
    assert.match(browser.render(), /Questions — Raw/);
    assert.match(browser.render(), /Search: seco/);
    // Enter leaves search input and keeps the filter on the current tab.
    await browser.keys("enter");
    assert.match(browser.render(), /Questions — Raw/);
    assert.match(browser.render(), /Second\?/);
    assert.doesNotMatch(browser.render(), /First\?/);
    await browser.keys("escape", "escape");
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
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 0);
    assert.equal((await readRawRecords(root, projectPath, "user")).records.length, 1);
    const { commands } = await loadExtension();

    const statusHost = host(cwd);
    await commands.get("questions").handler("user status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Scope: user/);
    assert.match(statusHost.notes.at(-1).message, /User raw records: 1/);

    const browser = await startBrowser(cwd, commands, "user raw");
    assert.match(browser.render(), /Questions — Raw · user/);
    assert.match(browser.render(), /Global preference\?/);
    assert.ok(browser.render().split("\n").some((line) => line.startsWith("👤[F1] ")));
    // F1 switches the list to the other store and back.
    await browser.keys("f1");
    assert.match(browser.render(), /Questions — Raw · project/);
    assert.match(browser.render(), /Now showing project answers\./);
    assert.match(browser.render(), /No project answers recorded yet/);
    assert.doesNotMatch(browser.render(), /Global preference\?/);
    await browser.keys("f1");
    assert.match(browser.render(), /Questions — Raw · user/);
    assert.match(browser.render(), /Global preference\?/);
    await browser.keys("c", "enter");
    assert.equal((await readCuratedRecords(root, projectPath, "user")).records.length, 1);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);
    await browser.keys("escape");
    await browser.done;
    assert.match(browser.notes.at(-1).message, /Promoted q_user as curated decision d_/);
  });
});

test("browser preview actions, delete cancel, and search enter keep the filter", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");

    const browser = await startBrowser(cwd, commands, "raw");
    // Double Enter on the confirm cannot promote twice: leaving confirm mode
    // turns the second Enter into opening the preview.
    await browser.keys("c", "enter", "enter");
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    assert.match(browser.render(), /Preview — raw/);
    // Help opens from the preview and returns to it.
    await browser.keys("?");
    assert.match(browser.render(), /Tab switches between Raw and Curated/);
    await browser.keys("escape");
    assert.match(browser.render(), /Preview — raw/);
    // The previewed record is curated now, so c toggles the other way:
    // cancelling the remove-curation returns to the preview unchanged.
    await browser.keys("c");
    assert.match(browser.render(), /^ Remove curation\?$/m);
    await browser.keys("escape");
    assert.match(browser.render(), /Preview — raw/);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    // Tab leaves the preview for the curated tab; c there removes that decision.
    await browser.keys("tab");
    assert.match(browser.render(), /Questions — Curated/);
    await browser.keys("right", "c");
    assert.match(browser.render(), /^ Remove curation\?$/m);
    assert.doesNotMatch(browser.render(), /Remove curated decision d_|Remove curation from question/);
    assert.match(browser.render(), /The raw record stays/);
    await browser.keys("escape");
    assert.match(browser.render(), /Preview — curated/);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    await browser.keys("escape", "escape");
    await browser.done;
    assert.equal(browser.notes.length, 1);
    assert.match(browser.notes[0].message, /Promoted q2 as curated decision d_/);

    const second = await startBrowser(cwd, commands, "raw");
    // Escape cancels a delete confirmation without writing a marker.
    await second.keys("d", "escape");
    assert.match(second.render(), /Questions — Raw/);
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 2);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    // Enter in search keeps the filter and returns keys to the list.
    await second.keys("/", "f", "i", "r", "s", "t", "enter");
    let view = second.render();
    assert.match(view, /Search: first/);
    assert.match(view, /> .*First\?/);
    assert.doesNotMatch(view, /Second\?/);
    await second.keys("down");
    assert.match(second.render(), /> .*First\?/);
    await second.keys("escape");
    assert.match(second.render(), /Second\?/);
    await second.keys("escape");
    await second.done;
    assert.equal(second.notes.length, 0);
  });
});

test("browser c toggles curation off from raw and curated rows and keeps the raw records", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");

    const browser = await startBrowser(cwd, commands, "raw");
    // c curates the newest record (q2); a second c on the ◆ row removes the
    // curation instead of promoting again, after an Escape-cancelled round.
    await browser.keys("c", "enter");
    assert.match(browser.render(), /> 2026-12-29 ◆ Second\?/);
    await browser.keys("c");
    assert.match(browser.render(), /^ Remove curation\?$/m);
    await browser.keys("escape");
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    await browser.keys("c", "enter");
    assert.match(browser.render(), /Removed curation from question q2\./);
    assert.doesNotMatch(browser.render(), /◆/);
    assert.match(browser.render(), /2 raw · 0 curated/);
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 2);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);

    // The toggle curates again, and c on the curated row removes just it.
    await browser.keys("c", "enter");
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 1);
    await browser.keys("tab", "c", "enter");
    assert.match(browser.render(), /Removed curated decision d_/);
    assert.match(browser.render(), /No current curated project decisions yet/);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 2);
    await browser.keys("escape");
    await browser.done;
    assert.match(browser.notes.at(-1).message, /Removed curated decision d_/);
  });
});

test("browser keeps confirmation, search, and empty-filter lines within a narrow width", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    for (let i = 1; i <= 16; i++) {
      await record(cwd, `q${i}`, `Question ${i}?`, `2026-12-29T00:00:${String(i).padStart(2, "0")}.000Z`, [
        { type: "text", label: "A very long answer ".repeat(8).trim(), value: "long" },
      ]);
    }
    const browser = await startBrowser(cwd, commands, "raw");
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

test("browser returns to the list after un-curating from a curated preview", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d1" });
    const browser = await startBrowser(cwd, commands, "curated");

    await browser.keys("right");
    assert.match(browser.render(), /Preview — curated/);
    await browser.keys("c");
    assert.match(browser.render(), /Remove curation\?/);
    await browser.keys("enter");

    assert.match(browser.render(), /Questions — Curated/);
    assert.doesNotMatch(browser.render(), /Preview — curated/);
    assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);
    await browser.keys("c");
    assert.doesNotMatch(browser.render(), /Remove curation\?/);
    await browser.keys("escape");
    await browser.done;
  });
});

test("browser lists answered records only while the store keeps every result", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const root = answerStoreRoot();
    const projectPath = await realpath(cwd);
    const { commands } = await loadExtension();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    for (const [id, status, question, timestamp] of [
      ["q2", "cancelled", "Cancelled question?", "2026-12-29T00:00:02.000Z"],
      ["q3", "unavailable", "Unavailable question?", "2026-12-29T00:00:03.000Z"],
    ]) {
      await recordQuestionResult({
        root, projectPath, scope: "project", id, timestamp,
        details: { status, question, mode: "text", answers: [], message: `${status} result` },
      });
    }
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 3);

    const browser = await startBrowser(cwd, commands, "raw");
    const view = browser.render();
    assert.match(view, /1 raw · 0 curated/);
    assert.match(view, /First\?/);
    assert.doesNotMatch(view, /Cancelled question\?|Unavailable question\?|cancelled|unavailable/);
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
  });
});

test("browser refuses non-interactive sessions, and direct export with no decisions still reports", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    const command = commands.get("questions");

    const exportHost = host(cwd);
    await command.handler("export", exportHost.ctx);
    assert.match(exportHost.notes.at(-1).message, /No current curated project decisions to export/);

    const rpcHost = host(cwd);
    rpcHost.ctx.mode = "rpc";
    rpcHost.ctx.hasUI = false;
    await command.handler("raw", rpcHost.ctx);
    assert.match(rpcHost.notes.at(-1).message, /requires interactive mode UI/);

    // Escape on a one-record list closes without notes or writes.
    await record(cwd, "q1", "Question?", "2026-12-29T00:00:01.000Z");
    const browser = await startBrowser(cwd, commands, "raw");
    await browser.keys("escape");
    await browser.done;
    assert.equal(browser.notes.length, 0);
    assert.equal(existsSync(join(cwd, "decisions.md")), false);
  });
});
