import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ANSWER_STORE_VERSION,
  answerStoreRoot,
  answersPath,
  canonicalProjectPath,
  deleteRecord,
  normalizeScope,
  projectHash,
  queryHistory,
  readAnswers,
  readJsonl,
  recordQuestionResult,
  resolveStoreState,
} from "../src/answer-store.ts";
import { parseConfig } from "../src/decision-rule.ts";
import { loadExtension, ui } from "./helpers/extension.js";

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

function answeredDetails(question, extra = {}) {
  return {
    status: "answered",
    question,
    context: "Pick one.",
    mode: "single-select",
    answers: [{ type: "option", label: "A", value: "a", index: 1 }],
    ...extra,
  };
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

test("scope parsing defaults to project", () => {
  assert.equal(normalizeScope(undefined), "project");
  assert.equal(normalizeScope("project"), "project");
  assert.equal(normalizeScope("user"), "user");
  assert.equal(normalizeScope("nope"), "project");
});

test("answered records keep all fields and write to project and user logs", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const timestamp = "2026-12-29T00:00:00.000Z";
  const details = answeredDetails("Choose?");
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
    version: ANSWER_STORE_VERSION,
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
    details: answeredDetails("User?"),
    sessionId: null,
    timestamp,
    id: "q_user",
  });
  assert.equal(userRecord.path, join(root, "user", "answers.jsonl"));
  assert.equal(userRecord.record.scope, "user");
  assert.deepEqual((await readAnswers(root, projectPath, "project")).records.map((record) => record.id), ["q_project"]);
  assert.deepEqual((await readAnswers(root, projectPath, "user")).records.map((record) => record.id), ["q_user"]);
});

test("cancelled and unavailable results write no record", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const cancelled = await recordQuestionResult({
    root,
    projectPath,
    scope: "project",
    details: { status: "cancelled", question: "Cancelled?", mode: "text", answers: [], message: "User cancelled the question" },
    id: "q_cancelled",
  });
  const unavailable = await recordQuestionResult({
    root,
    projectPath,
    scope: "user",
    details: { status: "unavailable", question: "Unavailable?", mode: "text", answers: [], message: "not interactive" },
    id: "q_unavailable",
  });
  assert.equal(cancelled, null);
  assert.equal(unavailable, null);
  assert.equal(existsSync(join(root, "projects")), false);
  assert.equal(existsSync(join(root, "user")), false);
});

test("malformed lines are skipped without stopping reads", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const result = await recordQuestionResult({
    root,
    projectPath,
    scope: "project",
    details: answeredDetails("Question?"),
    id: "q_ok",
  });
  await writeFile(result.path, `${await readFile(result.path, "utf8")}not json\n{"broken":\n`, "utf8");
  const parsed = await readJsonl(result.path);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.invalid, 2);
  const answers = await readAnswers(root, projectPath, "project");
  assert.deepEqual(answers.records.map((record) => record.id), ["q_ok"]);
  assert.equal(answers.invalid, 2);
});

test("delete appends tombstones that hide records while the file keeps the full history", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  for (const [id, question] of [["q1", "First question?"], ["q2", "Second question?"]]) {
    await recordQuestionResult({
      root, projectPath, scope: "project", id, timestamp: "2026-12-29T00:00:01.000Z",
      details: answeredDetails(question),
    });
  }

  const deleted = await deleteRecord({ root, projectPath, scope: "project", recordId: "q1", timestamp: "2026-12-29T00:00:02.000Z", id: "x1" });
  assert.equal(deleted.record.deletedRecordId, "q1");
  assert.equal(deleted.record.version, ANSWER_STORE_VERSION);
  assert.deepEqual((await readAnswers(root, projectPath, "project")).records.map((record) => record.id), ["q2"]);
  await assert.rejects(() => deleteRecord({ root, projectPath, scope: "project", recordId: "q1" }), /was not found/);
  await assert.rejects(() => deleteRecord({ root, projectPath, scope: "project", recordId: "missing" }), /was not found/);

  const history = await queryHistory({ root, projectPath, scope: "project" });
  assert.deepEqual(history.entries.map((entry) => entry.id), ["q2"]);
  assert.equal(history.total, 1);
  const fullDeleted = await queryHistory({ root, projectPath, scope: "project", recordId: "q1" });
  assert.deepEqual(fullDeleted.entries, []);

  // Files keep the full history; only markers were appended.
  const answersText = await readFile(answersPath(root, projectPath, "project"), "utf8");
  assert.match(answersText, /"id":"q1"/);
  assert.match(answersText, /"deletedRecordId":"q1"/);
});

test("visible records include answered records only", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  const path = answersPath(root, projectPath, "project");
  await mkdir(join(root, "projects", projectHash(projectPath)), { recursive: true });
  const records = [
    { version: 1, id: "q_cancelled", timestamp: "2026-12-29T00:00:01.000Z", status: "cancelled", question: "Cancelled?", mode: "text", answers: [] },
    { version: 1, id: "q_unavailable", timestamp: "2026-12-29T00:00:02.000Z", status: "unavailable", question: "Unavailable?", mode: "text", answers: [] },
    { version: 1, id: "q_answered", timestamp: "2026-12-29T00:00:03.000Z", status: "answered", question: "Answered?", mode: "text", answers: [{ type: "text", label: "Yes", value: "Yes" }] },
  ];
  await writeFile(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
  const answers = await readAnswers(root, projectPath, "project");
  assert.deepEqual(answers.records.map((record) => record.id), ["q_answered"]);
  const history = await queryHistory({ root, projectPath, scope: "project" });
  assert.deepEqual(history.entries.map((entry) => entry.id), ["q_answered"]);
});

test("queryHistory pages through every visible record and returns full details by id", async () => {
  const root = await tempDir("pi-questions-root-");
  const projectPath = "/canonical/project";
  for (let i = 1; i <= 3; i++) {
    await recordQuestionResult({
      root,
      projectPath,
      scope: "project",
      id: `q${i}`,
      timestamp: `2026-12-29T00:00:0${i}.000Z`,
      details: answeredDetails(`Question ${i}?`),
      options: [{ label: "A", value: "a", description: "First." }],
    });
  }

  const first = await queryHistory({ root, projectPath, scope: "project", limit: 2 });
  assert.equal(first.mode, "summary");
  assert.equal(first.total, 3);
  assert.equal(first.offset, 0);
  assert.equal(first.limit, 2);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.entries.map((entry) => entry.id), ["q3", "q2"]);
  assert.equal(first.entries[0].question, "Question 3?");
  assert.equal(first.entries[0].answerText, "1. A");
  assert.equal(first.entries[0].details, undefined);

  const second = await queryHistory({ root, projectPath, scope: "project", limit: 2, offset: 2 });
  assert.deepEqual(second.entries.map((entry) => entry.id), ["q1"]);
  assert.equal(second.hasMore, false);
  assert.equal(second.offset, 2);

  const filtered = await queryHistory({ root, projectPath, scope: "project", query: "question 1" });
  assert.deepEqual(filtered.entries.map((entry) => entry.id), ["q1"]);

  const full = await queryHistory({ root, projectPath, scope: "project", recordId: "q2" });
  assert.equal(full.mode, "full");
  assert.equal(full.entries[0].id, "q2");
  assert.equal(full.entries[0].details, "Pick one.");
  assert.deepEqual(full.entries[0].options, [{ label: "A", value: "a", description: "First." }]);

  const tooFar = await queryHistory({ root, projectPath, scope: "project", offset: 99 });
  assert.deepEqual(tooFar.entries, []);
  assert.equal(tooFar.total, 3);
});

test("store state is disabled for untrusted projects and missing cwd", async () => {
  const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
  const untrusted = await resolveStoreState({ cwd, isProjectTrusted: () => false });
  assert.equal(untrusted.enabled, false);
  assert.equal(untrusted.trusted, false);
  const missing = await resolveStoreState({});
  assert.equal(missing.enabled, false);
});

test("the extension records answered results only when the store is on and trusted", async () => {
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

    // A cancelled question writes no record.
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await tool.execute("cancel", { question: "Cancel?" }, aborted.signal, undefined, ctx);
    assert.equal(cancelled.details.status, "cancelled");
    assert.equal(existsSync(answersPath(join(dataRoot, "pi-questions"), canonical, "project")), false);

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
    assert.equal(lines[0].version, ANSWER_STORE_VERSION);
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
    assert.equal((await readAnswers(join(dataRoot, "pi-questions"), canonical, "project")).records.length, 1);

    // A cancelled user-scope question writes no user record.
    const userAbort = new AbortController();
    userAbort.abort();
    await tool.execute("user", { question: "User?", scope: "user" }, userAbort.signal, undefined, ctx);
    assert.equal(existsSync(join(dataRoot, "pi-questions", "user", "answers.jsonl")), false);

    // An unavailable RPC call writes no record.
    const rpcCtx = Object.assign(ui("rpc"), { cwd: onProject, isProjectTrusted: () => true, sessionManager: { getSessionId: () => "session-rpc" } });
    const unavailable = await tool.execute("rpc", { question: "Rpc?" }, undefined, undefined, rpcCtx);
    assert.equal(unavailable.details.status, "unavailable");
    const projectRecords = (await readAnswers(join(dataRoot, "pi-questions"), canonical, "project")).records;
    assert.equal(projectRecords.length, 1);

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
    assert.equal((await readAnswers(root, canonical, "project")).records.length, 0);
    const userRecords = (await readAnswers(root, canonical, "user")).records;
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
    const textUser = (await readAnswers(root, canonical, "user")).records;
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
    assert.equal((await readAnswers(root, canonical, "project")).records.length, 0);
    const userRecords = (await readAnswers(root, canonical, "user")).records;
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
    const pending = tool.execute("fail", { question: "Still returns?" }, undefined, undefined, ctx);
    for (let i = 0; i < 100 && !ctx.component; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    ctx.component.handleInput("ok");
    ctx.component.handleInput("enter");
    const result = await pending;
    assert.equal(result.details.status, "answered");
    assert.equal(notes.length, 1);
    assert.equal(notes[0].level, "warning");
    assert.match(notes[0].message, /answer store failed/);
  } finally {
    restore();
  }
});

test("question_history pages visible records and handles deleted records and malformed lines", async () => {
  const dataRoot = await tempDir("pi-questions-data-");
  const restore = await setDataRoot(dataRoot);
  try {
    const cwd = await projectWithConfig({ decisionRule: "off", answerStore: "on" });
    const canonical = await realpath(cwd);
    const root = join(dataRoot, "pi-questions");
    for (let i = 1; i <= 3; i++) {
      await recordQuestionResult({
        root,
        projectPath: canonical,
        scope: "project",
        id: `q${i}`,
        timestamp: `2026-12-29T00:00:0${i}.000Z`,
        details: answeredDetails(`Question ${i}?`),
        options: [{ label: "A", value: "a", description: "First." }],
      });
    }
    await deleteRecord({ root, projectPath: canonical, scope: "project", recordId: "q1" });
    await writeFile(answersPath(root, canonical, "project"), `${await readFile(answersPath(root, canonical, "project"), "utf8")}bad line\n`, "utf8");
    const { tools } = await loadExtension();
    const history = tools.get("question_history");
    const ctx = { cwd, isProjectTrusted: () => true };

    const listed = await history.execute("h1", { limit: 1 }, undefined, undefined, ctx);
    assert.equal(listed.details.entries.length, 1);
    assert.equal(listed.details.entries[0].id, "q3");
    assert.equal(listed.details.total, 2);
    assert.equal(listed.details.offset, 0);
    assert.equal(listed.details.limit, 1);
    assert.equal(listed.details.hasMore, true);
    assert.equal(listed.details.invalid, 1);
    assert.match(listed.content[0].text, /Showing 1-1 of 2\. Call again with offset=1 for more\./);
    assert.match(listed.content[0].text, /Skipped 1 malformed record lines/);

    const next = await history.execute("h2", { limit: 1, offset: 1 }, undefined, undefined, ctx);
    assert.equal(next.details.entries[0].id, "q2");
    assert.equal(next.details.hasMore, false);
    assert.match(next.content[0].text, /Showing 2-2 of 2\./);

    const filtered = await history.execute("h3", { query: "question 2" }, undefined, undefined, ctx);
    assert.deepEqual(filtered.details.entries.map((entry) => entry.id), ["q2"]);

    const full = await history.execute("h4", { recordId: "q3" }, undefined, undefined, ctx);
    assert.match(full.content[0].text, /Question 3\?/);
    assert.deepEqual(full.details.entries[0].options, [{ label: "A", value: "a", description: "First." }]);

    const deleted = await history.execute("h5", { recordId: "q1" }, undefined, undefined, ctx);
    assert.match(deleted.content[0].text, /No matching records/);

    const missing = await history.execute("h6", { recordId: "nope" }, undefined, undefined, ctx);
    assert.match(missing.content[0].text, /No matching records/);

    const tooFar = await history.execute("h7", { offset: 99 }, undefined, undefined, ctx);
    assert.match(tooFar.content[0].text, /No records at this offset\. Total: 2\./);

    const offCtx = { cwd: await tempDir("pi-questions-off-"), isProjectTrusted: () => true };
    const off = await history.execute("h8", {}, undefined, undefined, offCtx);
    assert.match(off.content[0].text, /answer store is off/);
  } finally {
    restore();
  }
});
