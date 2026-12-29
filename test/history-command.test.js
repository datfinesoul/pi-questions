import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerStoreRoot,
  readCuratedRecords,
  readRawRecords,
  recordQuestionResult,
} from "../src/answer-store.ts";
import { loadExtension } from "./helpers/extension.js";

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

function host(cwd, picks = [], inputs = []) {
  const notes = [];
  let pickIndex = 0;
  let inputIndex = 0;
  const ctx = {
    cwd,
    isProjectTrusted: () => true,
    ui: {
      notify: (message, level) => notes.push({ message, level }),
      select: async (_title, options) => {
        const pick = picks[pickIndex++];
        if (pick === undefined || pick === null) return undefined;
        if (typeof pick === "function") return pick(options);
        return options.find((option) => option === pick)
          ?? options.find((option) => option.includes(pick));
      },
      input: async () => inputs[inputIndex++],
    },
  };
  return { ctx, notes };
}

async function record(cwd, id, question, timestamp) {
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
      answers: [{ type: "text", label: `Answer for ${question}`, value: `Answer for ${question}` }],
    },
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

test("questions command browses raw and curated records, promotes, corrects, and exports", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const projectPath = await realpath(cwd);
    const root = answerStoreRoot();
    await record(cwd, "q1", "First?", "2026-12-29T00:00:01.000Z");
    await record(cwd, "q2", "Second?", "2026-12-29T00:00:02.000Z");
    const { commands } = await loadExtension();
    const command = commands.get("questions");

    const detailsHost = host(cwd);
    detailsHost.ctx.ui.select = async (_title, options) => {
      if (options.includes("Show details")) return "Show details";
      return options.find((option) => option.includes("First?"));
    };
    await command.handler("raw", detailsHost.ctx);
    assert.match(detailsHost.notes.at(-1).message, /question: First\?/);
    assert.match(detailsHost.notes.at(-1).message, /answers: Answer for First\?/);

    const promoteHost = host(cwd);
    promoteHost.ctx.ui.select = async (_title, options) => {
      if (options.includes("Promote to curated decisions")) return "Promote to curated decisions";
      return options.find((option) => option.includes("First?"));
    };
    await command.handler("raw", promoteHost.ctx);
    assert.match(promoteHost.notes.at(-1).message, /Promoted q1 as curated decision d_/);
    let curated = (await readCuratedRecords(root, projectPath, "project")).records;
    assert.equal(curated.length, 1);
    const firstCurated = curated[0];
    assert.equal(firstCurated.sourceRecordId, "q1");
    assert.equal(firstCurated.corrects, undefined);

    const correctionHost = host(cwd);
    correctionHost.ctx.ui.select = async (title, options) => {
      if (options.includes("Promote as correction")) return "Promote as correction";
      if (title.includes("correct")) return options.find((option) => option.includes("First?"));
      return options.find((option) => option.includes("Second?"));
    };
    await command.handler("raw", correctionHost.ctx);
    assert.match(correctionHost.notes.at(-1).message, /correction of d_/);
    curated = (await readCuratedRecords(root, projectPath, "project")).records;
    assert.equal(curated.length, 2);
    assert.equal(curated[1].sourceRecordId, "q2");
    assert.equal(curated[1].corrects, firstCurated.id);

    const curatedHost = host(cwd);
    curatedHost.ctx.ui.select = async (_title, options) => options.find((option) => option.includes("Second?"));
    await command.handler("curated", curatedHost.ctx);
    assert.match(curatedHost.notes.at(-1).message, /curated id: d_/);
    assert.match(curatedHost.notes.at(-1).message, /corrects: d_/);
    assert.match(curatedHost.notes.at(-1).message, /question: Second\?/);

    const statusHost = host(cwd);
    await command.handler("status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Project raw records: 2/);
    assert.match(statusHost.notes.at(-1).message, /Project current curated records: 1/);

    const exportPath = join(cwd, "reports", "decisions.md");
    const exportHost = host(cwd);
    await command.handler(`export ${exportPath}`, exportHost.ctx);
    assert.match(exportHost.notes.at(-1).message, new RegExp(`Exported curated project decisions to ${exportPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    const markdown = await readFile(exportPath, "utf8");
    assert.match(markdown, /## Second question|## Second\?/);
    assert.match(markdown, /Corrects: `d_/);
    assert.doesNotMatch(markdown, /## First\?/);

    const jsonPath = join(cwd, "decisions.json");
    const jsonHost = host(cwd);
    await command.handler(`export ${jsonPath}`, jsonHost.ctx);
    const json = JSON.parse(await readFile(jsonPath, "utf8"));
    assert.equal(json.length, 1);
    assert.equal(json[0].record.id, "q2");
    assert.equal(json[0].corrects, firstCurated.id);

    const menuHost = host(cwd, ["Status"]);
    await command.handler("", menuHost.ctx);
    assert.match(menuHost.notes.at(-1).message, /Answer store: on/);

    const inputExportPath = join(cwd, "from-input.md");
    const inputHost = host(cwd, ["Export curated decisions"], [inputExportPath]);
    await command.handler("", inputHost.ctx);
    assert.equal(existsSync(inputExportPath), true);
    assert.match(await readFile(inputExportPath, "utf8"), /# Curated decisions/);
  });
});

test("questions command handles the user scope", async () => {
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
    const command = commands.get("questions");
    const statusHost = host(cwd);
    await command.handler("user status", statusHost.ctx);
    assert.match(statusHost.notes.at(-1).message, /Scope: user/);
    assert.match(statusHost.notes.at(-1).message, /User raw records: 1/);

    const userHost = host(cwd);
    userHost.ctx.ui.select = async (_title, options) => {
      if (options.includes("Promote to curated decisions")) return "Promote to curated decisions";
      return options.find((option) => option.includes("Global preference?"));
    };
    await command.handler("user raw", userHost.ctx);
    assert.match(userHost.notes.at(-1).message, /Promoted q_user as curated decision d_/);
    assert.equal((await readCuratedRecords(root, projectPath, "user")).records.length, 1);
    assert.equal((await readRawRecords(root, projectPath, "project")).records.length, 0);
  });
});

test("questions command shows an empty export notice and cancelled picker does nothing", async () => {
  const dataRoot = await tempDir("pi-questions-command-data-");
  await withDataRoot(dataRoot, async () => {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { commands } = await loadExtension();
    const command = commands.get("questions");
    const exportHost = host(cwd);
    await command.handler("export", exportHost.ctx);
    assert.match(exportHost.notes.at(-1).message, /No current curated project decisions to export/);

    await record(cwd, "q1", "Question?", "2026-12-29T00:00:01.000Z");
    const cancelHost = host(cwd, [null]);
    await command.handler("raw", cancelHost.ctx);
    assert.equal(cancelHost.notes.length, 0);

    const noActionHost = host(cwd);
    let call = 0;
    noActionHost.ctx.ui.select = async (_title, options) => {
      call++;
      if (call === 1) return options.find((option) => option.includes("Question?"));
      return null;
    };
    await command.handler("raw", noActionHost.ctx);
    assert.equal(noActionHost.notes.length, 0);
  });
});
