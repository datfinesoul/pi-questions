import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerStoreRoot,
  answersPath,
  canonicalProjectPath,
  createRawRecord,
  deleteRecord,
  exportCurated,
  normalizeScope,
  normalizeSource,
  projectHash,
  promoteRecord,
  queryHistory,
  readCuratedRecords,
  readJsonl,
  readRawRecords,
  recordQuestionResult,
  resolveStoreState,
  unpromoteRecord,
  writeExport,
} from "../src/answer-store.ts";
import { parseConfig } from "../src/decision-rule.ts";
import { loadExtension, tick, ui } from "./helpers/extension.js";

async function tempDir(prefix = "pi-questions-store-") {
  return mkdtemp(join(tmpdir(), prefix));
}

async function setDataRoot(root) {
  const previous = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = root;
  return () => {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
  };
}

async function projectWithConfig(config) {
  const cwd = await tempDir("pi-questions-project-");
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "questions.json"), JSON.stringify(config), "utf8");
  return cwd;
}

test("answerStore configuration defaults off, accepts off and on, and rejects other values", () => {
  assert.deepEqual(parseConfig('{"decisionRule":"on"}').settings, { decisionRule: "on" });
  assert.deepEqual(parseConfig('{"decisionRule":"on","answerStore":"on","other":1}'), {
    settings: { decisionRule: "on", answerStore: "on" },
    raw: { decisionRule: "on", answerStore: "on", other: 1 },
  });
  assert.deepEqual(parseConfig('{"answerStore":"off"}').settings, { answerStore: "off" });
  assert.match(parseConfig('{"answerStore":"maybe"}').error, /answerStore must be "off" or "on"/);
  assert.match(parseConfig('{"decisionRule":"maybe","answerStore":"maybe"}').error, /decisionRule.*answerStore/);
});

test("store root follows absolute XDG_DATA_HOME and otherwise uses ~/.local/share", () => {
  assert.equal(answerStoreRoot({ XDG_DATA_HOME: "/tmp/data" }, "/home/u"), join("/tmp/data", "pi-questions"));
  assert.equal(answerStoreRoot({ XDG_DATA_HOME: "relative" }, "/home/u"), join("/home/u", ".local", "share", "pi-questions"));
  assert.equal(answerStoreRoot({}, "/home/u"), join("/home/u", ".local", "share", "pi-questions"));
});

test("project identity uses the canonical working directory", async () => {
  const base = await tempDir("pi-questions-project-root-");
  const real = join(base, "real");
  const link = join(base, "link");
  await mkdir(real);
  await symlink(real, link);
  const canonical = await canonicalProjectPath(link);
  assert.equal(canonical, await realpath(real));
  assert.equal(canonicalProjectPath.length > 0, true);
  assert.equal(projectHash(canonical), projectHash(await realpath(real)));
  assert.notEqual(projectHash(canonical), projectHash(join(base, "other")));
});

test("scope and source parsing default to project and curated", () => {
  assert.equal(normalizeScope(undefined), "project");
  assert.equal(normalizeScope("project"), "project");
  assert.equal(normalizeScope("user"), "user");
  assert.equal(normalizeScope("nope"), "project");
  assert.equal(normalizeSource(undefined), "curated");
  assert.equal(normalizeSource("raw"), "raw");
  assert.equal(normalizeSource("nope"), "curated");
});

test("raw records keep all fields and write to project and user logs", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const timestamp = "2026-12-29T00:00:00.000Z";
  const details = {
    status: "answered",
    question: "Choose?",
    context: "Pick one.",
    mode: "single-select",
    answers: [{ type: "option", label: "A", value: "a", index: 1 }],
    message: undefined,
  };
  const options = [{ label: "A", value: "a", description: "First." }];
  const projectRecord = await recordQuestionResult({
    root,
    projectPath,
    scope: "project",
    details,
    options,
    sessionId: "session-1",
    timestamp,
    id: "q_project",
  });
  assert.equal(projectRecord.path, answersPath(root, projectPath, "project"));
  assert.equal(existsSync(projectRecord.path), true);
  const lines = (await readFile(projectRecord.path, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], {
    version: 1,
    id: "q_project",
    timestamp,
    sessionId: "session-1",
    scope: "project",
    projectPath,
    status: "answered",
    question: "Choose?",
    mode: "single-select",
    options,
    answers: details.answers,
    details: "Pick one.",
  });

  const userRecord = await recordQuestionResult({
    root,
    projectPath,
    scope: "user",
    details: { status: "cancelled", question: "User?", mode: "text", answers: [], context: undefined, message: "User cancelled the question" },
    sessionId: null,
    timestamp,
    id: "q_user",
  });
  assert.equal(userRecord.path, join(root, "user", "answers.jsonl"));
  assert.equal(userRecord.record.scope, "user");
  assert.equal(userRecord.record.status, "cancelled");
  assert.equal(userRecord.record.message, "User cancelled the question");
  assert.deepEqual((await readRawRecords(root, projectPath, "project")).records.map((record) => record.id), ["q_project"]);
  assert.deepEqual((await readRawRecords(root, projectPath, "user")).records.map((record) => record.id), ["q_user"]);
});

test("raw records cover unavailable outcomes and malformed lines are skipped", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const result = await recordQuestionResult({
    root,
    projectPath,
    scope: "project",
    details: { status: "unavailable", question: "Question?", mode: "text", answers: [], context: undefined, message: "not interactive" },
    id: "q_unavailable",
  });
  assert.equal(result.record.status, "unavailable");
  assert.equal(result.record.message, "not interactive");
  await writeFile(result.path, `${await readFile(result.path, "utf8")}not json\n{"broken":\n`, "utf8");
  const parsed = await readJsonl(result.path);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.invalid, 2);
});

test("curation appends pointers and exports current records", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  await recordQuestionResult({
    root, projectPath, scope: "project", id: "q1", timestamp: "2026-12-29T00:00:01.000Z",
    details: { status: "answered", question: "First question?", context: "Context one.", mode: "text", answers: [{ type: "text", label: "One", value: "One" }] },
  });
  await recordQuestionResult({
    root, projectPath, scope: "project", id: "q2", timestamp: "2026-12-29T00:00:02.000Z",
    details: { status: "answered", question: "Second question?", context: "Context two.", mode: "single-select", answers: [{ type: "option", label: "B", value: "b", index: 1 }] },
    options: [{ label: "B", value: "b" }],
  });

  const first = await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d1", timestamp: "2026-12-29T00:00:03.000Z" });
  assert.equal(first.record.sourceRecordId, "q1");
  assert.equal(first.record.corrects, undefined);
  const second = await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q2", id: "d2", timestamp: "2026-12-29T00:00:04.000Z" });
  assert.equal(second.record.sourceRecordId, "q2");
  assert.equal(second.record.corrects, undefined);
  await assert.rejects(() => promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "missing" }), /was not found/);

  const curated = await readCuratedRecords(root, projectPath, "project");
  assert.deepEqual(curated.records.map((record) => record.id), ["d1", "d2"]);

  const summary = await queryHistory({ root, projectPath, scope: "project", source: "curated", limit: 5 });
  assert.equal(summary.mode, "summary");
  assert.equal(summary.entries.length, 2);
  assert.equal(summary.entries[0].curatedId, "d2");
  assert.equal(summary.entries[0].rawId, "q2");
  assert.equal(summary.entries[0].corrects, undefined);
  assert.equal(summary.entries[0].answerText, "1. B");
  assert.equal(summary.entries[0].details, undefined);

  const rawSearch = await queryHistory({ root, projectPath, scope: "project", source: "raw", query: "first", limit: 1 });
  assert.deepEqual(rawSearch.entries.map((entry) => entry.id), ["q1"]);
  const statusFilter = await queryHistory({ root, projectPath, scope: "project", source: "raw", status: "cancelled" });
  assert.equal(statusFilter.entries.length, 0);
  const full = await queryHistory({ root, projectPath, scope: "project", recordId: "q2" });
  assert.equal(full.mode, "full");
  assert.equal(full.entries[0].details, "Context two.");
  assert.deepEqual(full.entries[0].options, [{ label: "B", value: "b" }]);
  const fullCurated = await queryHistory({ root, projectPath, scope: "project", recordId: "d2" });
  assert.equal(fullCurated.entries[0].curatedId, "d2");
  assert.equal(fullCurated.entries[0].curated.corrects, undefined);

  const markdown = await exportCurated({ root, projectPath, scope: "project", format: "markdown" });
  assert.match(markdown, /# Curated decisions/);
  assert.match(markdown, /## Second question\?/);
  assert.match(markdown, /Curated id: `d2`/);
  assert.match(markdown, /Source id: `q2`/);
  assert.match(markdown, /- 1\. B/);
  assert.match(markdown, /## First question\?/);
  assert.doesNotMatch(markdown, /Corrects/);

  const json = JSON.parse(await exportCurated({ root, projectPath, scope: "project", format: "json" }));
  assert.equal(json.length, 2);
  assert.equal(json[0].curatedId, "d1");
  assert.equal(json[0].record.id, "q1");
  assert.equal(json[1].curatedId, "d2");
  assert.equal(json[1].sourceRecordId, "q2");
  assert.equal(json[1].corrects, undefined);
  assert.equal(json[1].record.id, "q2");

  const destination = join(root, "out", "decisions.md");
  await writeExport(destination, markdown);
  assert.equal(await readFile(destination, "utf8"), markdown);
});

test("delete appends tombstones that hide raw records, their curated decisions, and curated records", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  for (const [id, question] of [["q1", "First question?"], ["q2", "Second question?"]]) {
    await recordQuestionResult({
      root, projectPath, scope: "project", id, timestamp: "2026-12-29T00:00:01.000Z",
      details: { status: "answered", question, mode: "text", answers: [{ type: "text", label: "Yes", value: "Yes" }] },
    });
  }
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d1" });
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q2", id: "d2" });

  // Deleting a curated record hides only that decision; its raw record stays.
  await deleteRecord({ root, projectPath, scope: "project", source: "curated", recordId: "d2" });
  assert.deepEqual((await readCuratedRecords(root, projectPath, "project")).records.map((record) => record.id), ["d1"]);
  assert.deepEqual((await readRawRecords(root, projectPath, "project")).records.map((record) => record.id).sort(), ["q1", "q2"]);

  // Deleting a raw record also hides curated decisions sourced from it.
  const deleted = await deleteRecord({ root, projectPath, scope: "project", source: "raw", recordId: "q1" });
  assert.deepEqual(deleted.deletedCuratedIds, ["d1"]);
  assert.deepEqual((await readRawRecords(root, projectPath, "project")).records.map((record) => record.id), ["q2"]);
  assert.equal((await readCuratedRecords(root, projectPath, "project")).records.length, 0);
  await assert.rejects(() => promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1" }), /was not found/);
  await assert.rejects(() => deleteRecord({ root, projectPath, scope: "project", source: "raw", recordId: "q1" }), /was not found/);
  const history = await queryHistory({ root, projectPath, scope: "project", source: "raw", limit: 5 });
  assert.deepEqual(history.entries.map((entry) => entry.id), ["q2"]);

  // Files keep the full history; only markers were appended.
  const answersText = await readFile(answersPath(root, projectPath, "project"), "utf8");
  assert.match(answersText, /"id":"q1"/);
  assert.match(answersText, /"deletedRecordId":"q1"/);
  const curatedText = await readFile(join(root, "projects", projectHash(projectPath), "curated.jsonl"), "utf8");
  assert.match(curatedText, /"deletedRecordId":"d1"/);
  assert.match(curatedText, /"deletedRecordId":"d2"/);
});

test("unpromote tombstones every curated record of a raw record and keeps the raw record", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  for (const [id, question] of [["q1", "First question?"], ["q2", "Second question?"]]) {
    await recordQuestionResult({
      root, projectPath, scope: "project", id, timestamp: "2026-12-29T00:00:01.000Z",
      details: { status: "answered", question, mode: "text", answers: [{ type: "text", label: "Yes", value: "Yes" }] },
    });
  }
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d1" });
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d1b" });
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q2", id: "d2" });

  const removed = await unpromoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1" });
  assert.deepEqual(removed.removedCuratedIds, ["d1", "d1b"]);
  assert.deepEqual((await readCuratedRecords(root, projectPath, "project")).records.map((record) => record.id), ["d2"]);
  assert.deepEqual((await readRawRecords(root, projectPath, "project")).records.map((record) => record.id).sort(), ["q1", "q2"]);

  // Un-curating again is a no-op, and the record can be promoted afresh.
  assert.deepEqual((await unpromoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1" })).removedCuratedIds, []);
  await promoteRecord({ root, projectPath, scope: "project", sourceRecordId: "q1", id: "d3" });
  assert.deepEqual((await readCuratedRecords(root, projectPath, "project")).records.map((record) => record.id), ["d2", "d3"]);
  await assert.rejects(() => unpromoteRecord({ root, projectPath, scope: "project", sourceRecordId: "missing" }), /was not found/);
});

test("store state is disabled for untrusted projects and missing cwd", async () => {
  const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
  const untrusted = await resolveStoreState({ cwd, isProjectTrusted: () => false });
  assert.equal(untrusted.enabled, false);
  assert.equal(untrusted.trusted, false);
  const missing = await resolveStoreState({});
  assert.equal(missing.enabled, false);
});

test("the extension records only when the store is on and trusted", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const restore = await setDataRoot(dataRoot);
  try {
    const offProject = await tempDir("pi-questions-off-");
    const { tool, tools, handlers, getActiveTools } = await loadExtension();
    assert.equal(tools.has("question_history"), true);
    assert.equal(getActiveTools().includes("question_history"), false);

    let ctx = Object.assign(ui(), { cwd: offProject, isProjectTrusted: () => true, sessionManager: { getSessionId: () => "session-off" } });
    const controller = new AbortController();
    controller.abort();
    const offResult = await tool.execute("off", { question: "Off?" }, controller.signal, undefined, ctx);
    assert.equal(offResult.details.status, "cancelled");
    assert.equal(existsSync(join(dataRoot, "pi-questions")), false);

    const onProject = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const canonical = await realpath(onProject);
    ctx = Object.assign(ui(), {
      cwd: onProject,
      isProjectTrusted: () => true,
      sessionManager: {
        getSessionId: () => "session-on",
        getBranch: () => [{
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "**╭─ ◇ Context for the next question**\n\nStored context.\n\n**╰─ Your choice follows below ↓**" },
              { type: "toolCall", name: "ask_user_question" },
            ],
          },
        }],
      },
    });
    const pending = tool.execute("on", { question: "On?", details: "Record me." }, undefined, undefined, ctx);
    for (let i = 0; i < 100 && !ctx.component; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.match(ctx.component.render(80).join("\n"), /🏠\[F1\] Enter submit/);
    ctx.component.handleInput("ready");
    ctx.component.handleInput("enter");
    const onResult = await pending;
    assert.equal(onResult.details.status, "answered");
    const path = answersPath(join(dataRoot, "pi-questions"), canonical, "project");
    const lines = (await readFile(path, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].id.startsWith("q_"), true);
    assert.equal(lines[0].sessionId, "session-on");
    assert.equal(lines[0].scope, "project");
    assert.equal(lines[0].projectPath, canonical);
    assert.equal(lines[0].status, "answered");
    assert.equal(lines[0].question, "On?");
    assert.equal(lines[0].details, "Record me.");
    assert.equal(lines[0].contextMessage, "Stored context.");
    assert.equal(lines[0].mode, "text");
    assert.deepEqual(lines[0].options, []);
    assert.deepEqual(lines[0].answers, [{ type: "text", label: "ready", value: "ready" }]);

    const untrustedCtx = Object.assign(ui(), { cwd: onProject, isProjectTrusted: () => false, sessionManager: { getSessionId: () => "session-untrusted" } });
    const abortUntrusted = new AbortController();
    abortUntrusted.abort();
    await tool.execute("untrusted", { question: "No?" }, abortUntrusted.signal, undefined, untrustedCtx);
    assert.equal((await readRawRecords(join(dataRoot, "pi-questions"), canonical, "project")).records.length, 1);

    const userAbort = new AbortController();
    userAbort.abort();
    await tool.execute("user", { question: "User?", scope: "user" }, userAbort.signal, undefined, ctx);
    const userLines = (await readRawRecords(join(dataRoot, "pi-questions"), canonical, "user")).records;
    assert.equal(userLines.length, 1);
    assert.equal(userLines[0].scope, "user");
    assert.equal(userLines[0].status, "cancelled");

    const rpcCtx = Object.assign(ui("rpc"), { cwd: onProject, isProjectTrusted: () => true, sessionManager: { getSessionId: () => "session-rpc" } });
    const unavailable = await tool.execute("rpc", { question: "Rpc?" }, undefined, undefined, rpcCtx);
    assert.equal(unavailable.details.status, "unavailable");
    const projectRecords = (await readRawRecords(join(dataRoot, "pi-questions"), canonical, "project")).records;
    assert.equal(projectRecords.length, 2);
    assert.equal(projectRecords[1].status, "unavailable");
    assert.equal(projectRecords[1].message, "ask_user_question requires interactive mode UI");

    const sessionStart = handlers.get("session_start")[0];
    await sessionStart({ type: "session_start", reason: "startup" }, {
      cwd: onProject,
      isProjectTrusted: () => true,
      hasUI: true,
      mode: "tui",
      ui: { notify() {}, setStatus() {} },
    });
    assert.equal(getActiveTools().includes("question_history"), true);
    await writeFile(join(onProject, ".pi", "questions.json"), JSON.stringify({ decisionRule: "off", answerStore: "off" }), "utf8");
    await sessionStart({ type: "session_start", reason: "reload" }, {
      cwd: onProject,
      isProjectTrusted: () => true,
      hasUI: true,
      mode: "tui",
      ui: { notify() {}, setStatus() {} },
    });
    assert.equal(getActiveTools().includes("question_history"), false);
  } finally {
    restore();
  }
});

test("F1 switches the dialog scope and records the selected scope", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const restore = await setDataRoot(dataRoot);
  try {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const canonical = await realpath(cwd);
    const root = join(dataRoot, "pi-questions");
    const { tool } = await loadExtension();

    const choiceCtx = Object.assign(ui(), {
      cwd,
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "session-choice" },
    });
    const choice = tool.execute("choice", {
      question: "Toggle?",
      options: [{ label: "A", value: "a" }],
    }, undefined, undefined, choiceCtx);
    for (let i = 0; i < 100 && !choiceCtx.component; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    let rendered = choiceCtx.component.render(80).join("\n");
    assert.match(rendered, /🏠\[F1\]/);
    assert.doesNotMatch(rendered, /👤/);
    choiceCtx.component.handleInput("f1");
    rendered = choiceCtx.component.render(80).join("\n");
    assert.match(rendered, /👤\[F1\]/);
    assert.doesNotMatch(rendered, /🏠/);
    choiceCtx.component.handleInput("f1");
    assert.match(choiceCtx.component.render(80).join("\n"), /🏠\[F1\]/);
    choiceCtx.component.handleInput("f1");
    choiceCtx.component.handleInput("1");
    choiceCtx.component.handleInput("ctrl+enter");
    const choiceResult = await choice;
    assert.equal(choiceResult.details.status, "answered");
    assert.equal((await readRawRecords(root, canonical, "project")).records.length, 0);
    const userRecords = (await readRawRecords(root, canonical, "user")).records;
    assert.equal(userRecords.length, 1);
    assert.equal(userRecords[0].scope, "user");
    assert.equal(userRecords[0].answers[0].value, "a");

    const textCtx = Object.assign(ui(), {
      cwd,
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "session-text" },
    });
    const textQuestion = tool.execute("text", { question: "Text?" }, undefined, undefined, textCtx);
    for (let i = 0; i < 100 && !textCtx.component; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.match(textCtx.component.render(80).join("\n"), /🏠\[F1\]/);
    textCtx.component.handleInput("f1");
    assert.match(textCtx.component.render(80).join("\n"), /👤\[F1\]/);
    textCtx.component.handleInput("`answer`");
    textCtx.component.handleInput("enter");
    const textResult = await textQuestion;
    assert.equal(textResult.details.answers[0].value, "`answer`");
    const textUser = (await readRawRecords(root, canonical, "user")).records;
    assert.equal(textUser.length, 2);
    assert.equal(textUser[1].scope, "user");
    assert.equal(textUser[1].answers[0].value, "`answer`");

    const offCtx = Object.assign(ui(), {
      cwd: await tempDir("pi-questions-off-"),
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "session-off" },
    });
    const offQuestion = tool.execute("offtext", { question: "Off?" }, undefined, undefined, offCtx);
    for (let i = 0; i < 100 && !offCtx.component; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.doesNotMatch(offCtx.component.render(80).join("\n"), /\[F1\]/);
    offCtx.component.handleInput("`");
    offCtx.component.handleInput("enter");
    const offResult = await offQuestion;
    assert.equal(offResult.details.answers[0].value, "`");
    assert.equal(existsSync(root), true);
  } finally {
    restore();
  }
});

test("F1 switches the dialog scope while editing custom answer text", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const restore = await setDataRoot(dataRoot);
  try {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const canonical = await realpath(cwd);
    const root = join(dataRoot, "pi-questions");
    const { tool } = await loadExtension();

    const ctx = Object.assign(ui(), {
      cwd,
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "session-edit-f1" },
    });
    const pending = tool.execute("edit", {
      question: "Toggle while editing?",
      options: [{ label: "A", value: "a" }],
    }, undefined, undefined, ctx);
    for (let i = 0; i < 100 && !ctx.component; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    // Open the Feedback editor, then switch scope without leaving it.
    ctx.component.handleInput("2");
    assert.match(ctx.component.render(80).join("\n"), /Your answer/);
    ctx.component.handleInput("f1");
    const rendered = ctx.component.render(80).join("\n");
    assert.match(rendered, /👤\[F1\]/);
    assert.match(rendered, /Your answer/);
    assert.doesNotMatch(rendered, /f1\n/);
    ctx.component.handleInput("note");
    ctx.component.handleInput("enter");
    ctx.component.handleInput("ctrl+enter");
    const result = await pending;
    assert.equal(result.details.status, "answered");
    assert.equal((await readRawRecords(root, canonical, "project")).records.length, 0);
    const userRecords = (await readRawRecords(root, canonical, "user")).records;
    assert.equal(userRecords.length, 1);
    assert.equal(userRecords[0].scope, "user");
    assert.deepEqual(userRecords[0].answers, [{ type: "custom", label: "note", value: "note" }]);
  } finally {
    restore();
  }
});

test("a store write failure warns without changing the tool result", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const fileAsRoot = join(dataRoot, "not-a-directory");
  await writeFile(fileAsRoot, "x", "utf8");
  const restore = await setDataRoot(fileAsRoot);
  try {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const { tool } = await loadExtension();
    const notes = [];
    const ctx = Object.assign(ui(), {
      cwd,
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "session-fail" },
    });
    ctx.ui.notify = (message, level) => notes.push({ message, level });
    const controller = new AbortController();
    controller.abort();
    const result = await tool.execute("fail", { question: "Still returns?" }, controller.signal, undefined, ctx);
    assert.equal(result.details.status, "cancelled");
    assert.equal(notes.length, 1);
    assert.equal(notes[0].level, "warning");
    assert.match(notes[0].message, /answer store failed/);
  } finally {
    restore();
  }
});

test("question_history reads curated and raw records and handles malformed lines", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const restore = await setDataRoot(dataRoot);
  try {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const canonical = await realpath(cwd);
    const root = join(dataRoot, "pi-questions");
    await recordQuestionResult({
      root, projectPath: canonical, scope: "project", id: "q1", timestamp: "2026-12-29T00:00:01.000Z",
      details: { status: "answered", question: "Which color?", mode: "text", answers: [{ type: "text", label: "Blue", value: "Blue" }] },
    });
    await promoteRecord({ root, projectPath: canonical, scope: "project", sourceRecordId: "q1", id: "d1", timestamp: "2026-12-29T00:00:02.000Z" });
    await writeFile(answersPath(root, canonical, "project"), `${await readFile(answersPath(root, canonical, "project"), "utf8")}bad line\n`, "utf8");
    const { tools } = await loadExtension();
    const history = tools.get("question_history");
    const ctx = { cwd, isProjectTrusted: () => true };
    const listed = await history.execute("h1", {}, undefined, undefined, ctx);
    assert.equal(listed.details.entries.length, 1);
    assert.equal(listed.details.entries[0].curatedId, "d1");
    assert.equal(listed.details.invalid, 1);
    assert.match(listed.content[0].text, /Skipped 1 malformed record lines/);
    const raw = await history.execute("h2", { source: "raw", query: "color" }, undefined, undefined, ctx);
    assert.equal(raw.details.entries[0].rawId, "q1");
    const full = await history.execute("h3", { recordId: "q1" }, undefined, undefined, ctx);
    assert.match(full.content[0].text, /Which color\?/);
    const missing = await history.execute("h4", { recordId: "nope" }, undefined, undefined, ctx);
    assert.match(missing.content[0].text, /No matching records/);
    const offCtx = { cwd: await tempDir("pi-questions-off-"), isProjectTrusted: () => true };
    const off = await history.execute("h5", {}, undefined, undefined, offCtx);
    assert.match(off.content[0].text, /answer store is off/);
  } finally {
    restore();
  }
});
