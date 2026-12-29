import { resolve } from "node:path";
import {
  currentCuratedRecords,
  exportCurated,
  normalizeScope,
  projectHash,
  promoteRecord,
  readCuratedRecords,
  readRawRecords,
  resolveCurated,
  resolveStoreState,
  sortNewest,
  writeExport,
} from "../../src/answer-store.ts";

const MENU_ACTIONS = [
  "Status",
  "Browse raw answers",
  "Browse curated decisions",
  "Export curated decisions",
  "Cancel",
];

function shortId(id: unknown): string {
  return String(id ?? "").slice(0, 8);
}

function shortQuestion(text: unknown): string {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > 64 ? `${value.slice(0, 61)}...` : value;
}

function recordLabel(record: any, index: number): string {
  const date = String(record.timestamp ?? "").slice(0, 10);
  return `${index + 1}. ${shortId(record.id ?? record.curatedId)} ${date} ${record.status ?? ""} ${shortQuestion(record.question)}`.replace(/\s+/g, " ");
}

function rawDetail(raw: any, curated?: any): string {
  const lines = [
    `id: ${raw.id}`,
    ...(curated ? [`curated id: ${curated.id}`, ...(curated.corrects ? [`corrects: ${curated.corrects}`] : [])] : []),
    `time: ${raw.timestamp}`,
    `status: ${raw.status}`,
    `mode: ${raw.mode}`,
    `question: ${raw.question}`,
    ...(raw.details !== undefined ? [`details: ${raw.details}`] : []),
    ...(Array.isArray(raw.options) && raw.options.length ? [`options: ${raw.options.map((option: any) => option.label).join(", ")}`] : []),
    ...(Array.isArray(raw.answers) && raw.answers.length
      ? [`answers: ${raw.answers.map((answer: any) => answer.type === "option" ? `${answer.index}. ${answer.label}` : answer.label).join("; ")}`]
      : []),
    ...(raw.message ? [`message: ${raw.message}`] : []),
  ];
  return lines.join("\n");
}

async function selectRecord(ctx: any, title: string, records: any[]): Promise<any | undefined> {
  const options = records.map((record, index) => recordLabel(record, index));
  const choice = await ctx.ui.select(title, options);
  if (!choice) return undefined;
  const index = options.indexOf(choice);
  return index >= 0 ? records[index] : undefined;
}

function requireEnabled(ctx: any, state: any): boolean {
  if (!state.trusted && ctx.cwd) {
    ctx.ui.notify("pi-questions: The project is not trusted. Trust the project before using the answer store.", "warning");
    return false;
  }
  if (state.config?.error) {
    ctx.ui.notify(`pi-questions: ${state.config.error}. Answer store is off. Fix ${state.config.path}.`, "warning");
    return false;
  }
  if (!state.enabled || !state.projectPath) {
    ctx.ui.notify('pi-questions: Answer store is off. Set answerStore to "on" in .pi/questions.json and run /reload.', "info");
    return false;
  }
  return true;
}

async function showStatus(ctx: any, state: any, scope: string) {
  const lines = [
    `Scope: ${scope}`,
    `Answer store: ${state.enabled ? "on" : "off"}`,
    `Store directory: ${state.root}`,
  ];
  if (!state.trusted && ctx.cwd) lines.push("Project trust: not granted");
  if (state.config?.error) lines.push(`Configuration error: ${state.config.error}`);
  if (state.projectPath) {
    lines.push(`Project path: ${state.projectPath}`);
    lines.push(`Project hash: ${projectHash(state.projectPath)}`);
  }
  if (state.enabled && state.projectPath) {
    const raw = await readRawRecords(state.root, state.projectPath, scope);
    const curated = await readCuratedRecords(state.root, state.projectPath, scope);
    const current = currentCuratedRecords(curated.records);
    lines.push(`${scope === "user" ? "User" : "Project"} raw records: ${raw.records.length}`);
    lines.push(`${scope === "user" ? "User" : "Project"} current curated records: ${current.length}`);
    const otherScope = scope === "user" ? "project" : "user";
    const otherRaw = await readRawRecords(state.root, state.projectPath, otherScope);
    const otherCurated = await readCuratedRecords(state.root, state.projectPath, otherScope);
    lines.push(`${otherScope === "user" ? "User" : "Project"} raw records: ${otherRaw.records.length}`);
    lines.push(`${otherScope === "user" ? "User" : "Project"} current curated records: ${currentCuratedRecords(otherCurated.records).length}`);
  } else {
    lines.push("No records are written while the store is off.");
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function browseRaw(ctx: any, state: any, scope: string) {
  const raw = await readRawRecords(state.root, state.projectPath, scope);
  const records = sortNewest(raw.records).slice(0, 20);
  if (raw.records.length === 0) {
    ctx.ui.notify(`No raw ${scope} answers were recorded.`, "info");
    return;
  }
  const selected = await selectRecord(ctx, `Raw ${scope} answers (${raw.records.length})`, records);
  if (!selected) return;
  const options = [
    "Show details",
    "Promote to curated decisions",
    "Promote as correction",
    "Cancel",
  ];
  const action = await ctx.ui.select("Choose an action for the selected record", options);
  if (!action || action === "Cancel") return;
  if (action === "Show details") {
    ctx.ui.notify(rawDetail(selected), "info");
    return;
  }
  if (action === "Promote to curated decisions") {
    const promoted = await promoteRecord({
      root: state.root,
      projectPath: state.projectPath,
      scope: normalizeScope(scope),
      sourceRecordId: selected.id,
    });
    ctx.ui.notify(`Promoted ${selected.id} as curated decision ${promoted.record.id}.`, "info");
    return;
  }
  if (action === "Promote as correction") {
    const curated = await readCuratedRecords(state.root, state.projectPath, normalizeScope(scope));
    const current = resolveCurated(currentCuratedRecords(curated.records), raw.records);
    if (current.length === 0) {
      ctx.ui.notify("No curated decisions exist yet. Promote this record instead.", "info");
      return;
    }
    const targets = current.map((entry) => ({
      id: entry.curated.id,
      timestamp: entry.curated.timestamp,
      question: entry.raw.question,
    }));
    const target = await selectRecord(ctx, `Choose the curated decision to correct (${current.length})`, targets);
    if (!target) return;
    const promoted = await promoteRecord({
      root: state.root,
      projectPath: state.projectPath,
      scope: normalizeScope(scope),
      sourceRecordId: selected.id,
      corrects: target.id,
    });
    ctx.ui.notify(`Promoted ${selected.id} as a correction of ${target.id}. New curated decision: ${promoted.record.id}.`, "info");
  }
}

async function browseCurated(ctx: any, state: any, scope: string) {
  const raw = await readRawRecords(state.root, state.projectPath, scope);
  const curated = await readCuratedRecords(state.root, state.projectPath, scope);
  const current = currentCuratedRecords(curated.records);
  const resolved = resolveCurated(current, raw.records);
  if (resolved.length === 0) {
    ctx.ui.notify(`No current curated ${scope} decisions exist.`, "info");
    return;
  }
  const entries = sortNewest(resolved.map((entry) => ({
    id: entry.curated.id,
    timestamp: entry.curated.timestamp,
    status: entry.raw.status,
    question: entry.raw.question,
    entry,
  })));
  const selected = await selectRecord(ctx, `Curated ${scope} decisions (${entries.length})`, entries);
  if (!selected) return;
  ctx.ui.notify(rawDetail(selected.entry.raw, selected.entry.curated), "info");
}

async function exportDecisions(ctx: any, state: any, scope: string, pathArg: string) {
  const curated = await readCuratedRecords(state.root, state.projectPath, scope);
  const current = currentCuratedRecords(curated.records);
  if (current.length === 0) {
    ctx.ui.notify(`No current curated ${scope} decisions to export.`, "info");
    return;
  }
  let destination = pathArg.trim();
  if (!destination) {
    destination = (await ctx.ui.input("Export curated decisions to:", "decisions.md"))?.trim() ?? "";
  }
  if (!destination) return;
  const format = /\.json$/i.test(destination) ? "json" : "markdown";
  const content = await exportCurated({
    root: state.root,
    projectPath: state.projectPath,
    scope: normalizeScope(scope),
    format,
  });
  const target = resolve(ctx.cwd, destination);
  await writeExport(target, content);
  ctx.ui.notify(`Exported curated ${scope} decisions to ${target}.`, "info");
}

export async function runQuestionsCommand(args: string, ctx: any) {
  try {
    const tokens = String(args ?? "").trim().split(/\s+/).filter(Boolean);
    let scope = "project";
    if (tokens[0] === "user") {
      scope = "user";
      tokens.shift();
    }
    const action = tokens.shift() ?? "menu";
    const rest = tokens.join(" ");
    const state = await resolveStoreState(ctx);

    if (action === "status") {
      await showStatus(ctx, state, scope);
      return;
    }

    if (action === "menu") {
      const choice = await ctx.ui.select(`Questions (${scope})`, MENU_ACTIONS);
      if (!choice || choice === "Cancel") return;
      if (choice === "Status") {
        await showStatus(ctx, state, scope);
        return;
      }
      if (!requireEnabled(ctx, state)) return;
      if (choice === "Browse raw answers") return browseRaw(ctx, state, scope);
      if (choice === "Browse curated decisions") return browseCurated(ctx, state, scope);
      if (choice === "Export curated decisions") return exportDecisions(ctx, state, scope, "");
      return;
    }

    if (!requireEnabled(ctx, state)) return;
    if (action === "raw") return browseRaw(ctx, state, scope);
    if (action === "curated") return browseCurated(ctx, state, scope);
    if (action === "export") return exportDecisions(ctx, state, scope, rest);
    ctx.ui.notify("Usage: /questions [user] [status|raw|curated|export [path]]", "info");
  } catch (error) {
    ctx.ui.notify(`pi-questions: ${(error as Error).message}`, "error");
  }
}
