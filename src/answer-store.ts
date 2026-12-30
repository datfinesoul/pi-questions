import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readConfig } from "./decision-rule.ts";

export const ANSWER_STORE_VERSION = 1;

export type AnswerStoreScope = "project" | "user";
export type AnswerStoreSource = "curated" | "raw";

export interface RawRecordInput {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  details: any;
  options?: any[];
  sessionId?: string | null;
  timestamp?: string;
  id?: string;
  contextMessage?: string;
}

export interface CuratedRecordInput {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  sourceRecordId: string;
  timestamp?: string;
  id?: string;
}

export interface DeleteRecordInput {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  source: AnswerStoreSource;
  recordId: string;
  timestamp?: string;
  id?: string;
}

export function normalizeScope(value: unknown): AnswerStoreScope {
  return value === "user" ? "user" : "project";
}

export function normalizeSource(value: unknown): AnswerStoreSource {
  return value === "raw" ? "raw" : "curated";
}

export function answerStoreRoot(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const xdg = env.XDG_DATA_HOME;
  return xdg && isAbsolute(xdg) ? join(xdg, "pi-questions") : join(home, ".local", "share", "pi-questions");
}

export async function canonicalProjectPath(cwd: string): Promise<string> {
  const absolute = resolve(cwd);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

export function projectHash(projectPath: string): string {
  return createHash("sha256").update(projectPath).digest("hex");
}

export function projectDir(root: string, projectPath: string): string {
  return join(root, "projects", projectHash(projectPath));
}

export function answersPath(root: string, projectPath: string, scope: AnswerStoreScope): string {
  return scope === "user"
    ? join(root, "user", "answers.jsonl")
    : join(projectDir(root, projectPath), "answers.jsonl");
}

export function curatedPath(root: string, projectPath: string, scope: AnswerStoreScope): string {
  return scope === "user"
    ? join(root, "user", "curated.jsonl")
    : join(projectDir(root, projectPath), "curated.jsonl");
}

async function appendJsonl(path: string, record: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "a", mode: 0o600 });
}

export async function readJsonl(path: string): Promise<{ records: any[]; invalid: number }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") return { records: [], invalid: 0 };
    throw error;
  }
  const records: any[] = [];
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) records.push(parsed);
      else invalid++;
    } catch {
      invalid++;
    }
  }
  return { records, invalid };
}

export function createRawRecord(input: {
  projectPath: string;
  scope: AnswerStoreScope;
  details: any;
  options?: any[];
  sessionId?: string | null;
  timestamp?: string;
  id?: string;
  contextMessage?: string;
}) {
  const details = input.details ?? {};
  const record: Record<string, unknown> = {
    version: ANSWER_STORE_VERSION,
    id: input.id ?? `q_${randomUUID()}`,
    timestamp: input.timestamp ?? new Date().toISOString(),
    sessionId: input.sessionId ?? null,
    scope: input.scope,
    projectPath: input.projectPath,
    status: details.status,
    question: details.question,
    mode: details.mode,
    options: input.options ?? [],
    answers: details.answers ?? [],
  };
  if (details.context !== undefined || details.details !== undefined) {
    record.details = details.details ?? details.context;
  }
  if (details.message !== undefined) record.message = details.message;
  if (typeof input.contextMessage === "string" && input.contextMessage.trim()) record.contextMessage = input.contextMessage;
  return record;
}

export async function recordQuestionResult(input: RawRecordInput) {
  const record = createRawRecord(input);
  const path = answersPath(input.root, input.projectPath, input.scope);
  await appendJsonl(path, record);
  return { path, record };
}

// Deletion appends a tombstone marker instead of rewriting the file. The
// marker hides its target in every reader, so browser, history, status, and
// export all agree, while the files keep the full history.
function visibleRecords(records: any[]): any[] {
  const deleted = new Set(records.map((record) => record.deletedRecordId).filter((value) => typeof value === "string"));
  return records.filter((record) => typeof record.deletedRecordId !== "string" && !deleted.has(record.id));
}

async function readVisibleJsonl(path: string) {
  const { records, invalid } = await readJsonl(path);
  return { records: visibleRecords(records), invalid };
}

function tombstoneRecord(input: DeleteRecordInput, deletedRecordId: string) {
  return {
    version: ANSWER_STORE_VERSION,
    id: input.id ?? `x_${randomUUID()}`,
    timestamp: input.timestamp ?? new Date().toISOString(),
    scope: input.scope,
    projectPath: input.projectPath,
    deletedRecordId,
  };
}

// Deleting a raw record also tombstones curated decisions sourced from it.
// Deleting a curated record leaves its raw record in place.
export async function deleteRecord(input: DeleteRecordInput) {
  if (input.source === "raw") {
    const raw = await readRawRecords(input.root, input.projectPath, input.scope);
    if (!raw.records.some((record) => record.id === input.recordId)) {
      throw new Error(`Raw record ${input.recordId} was not found in the ${input.scope} store.`);
    }
    const curated = await readCuratedRecords(input.root, input.projectPath, input.scope);
    const marker = tombstoneRecord(input, input.recordId);
    const path = answersPath(input.root, input.projectPath, input.scope);
    await appendJsonl(path, marker);
    const deletedCuratedIds: string[] = [];
    for (const record of curated.records.filter((candidate) => candidate.sourceRecordId === input.recordId)) {
      const curatedMarker = tombstoneRecord(input, record.id);
      await appendJsonl(curatedPath(input.root, input.projectPath, input.scope), curatedMarker);
      deletedCuratedIds.push(record.id);
    }
    return { path, record: marker, deletedCuratedIds };
  }
  const curated = await readCuratedRecords(input.root, input.projectPath, input.scope);
  if (!curated.records.some((record) => record.id === input.recordId)) {
    throw new Error(`Curated record ${input.recordId} was not found in the ${input.scope} store.`);
  }
  const marker = tombstoneRecord(input, input.recordId);
  const path = curatedPath(input.root, input.projectPath, input.scope);
  await appendJsonl(path, marker);
  return { path, record: marker, deletedCuratedIds: [input.recordId] };
}

export async function readRawRecords(root: string, projectPath: string, scope: AnswerStoreScope) {
  return readVisibleJsonl(answersPath(root, projectPath, scope));
}

export async function readCuratedRecords(root: string, projectPath: string, scope: AnswerStoreScope) {
  return readVisibleJsonl(curatedPath(root, projectPath, scope));
}

export async function promoteRecord(input: CuratedRecordInput) {
  const raw = await readRawRecords(input.root, input.projectPath, input.scope);
  if (!raw.records.some((record) => record.id === input.sourceRecordId)) {
    throw new Error(`Raw record ${input.sourceRecordId} was not found in the ${input.scope} store.`);
  }
  const record: Record<string, unknown> = {
    version: ANSWER_STORE_VERSION,
    id: input.id ?? `d_${randomUUID()}`,
    timestamp: input.timestamp ?? new Date().toISOString(),
    scope: input.scope,
    projectPath: input.projectPath,
    sourceRecordId: input.sourceRecordId,
  };
  const path = curatedPath(input.root, input.projectPath, input.scope);
  await appendJsonl(path, record);
  return { path, record };
}

// Un-curating appends the same tombstone markers as deleting one curated
// record, for every current curated record sourced from the raw record.
// The raw record stays, so the record can be promoted again later.
export async function unpromoteRecord(input: {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  sourceRecordId: string;
  timestamp?: string;
  id?: string;
}) {
  const raw = await readRawRecords(input.root, input.projectPath, input.scope);
  if (!raw.records.some((record) => record.id === input.sourceRecordId)) {
    throw new Error(`Raw record ${input.sourceRecordId} was not found in the ${input.scope} store.`);
  }
  const curated = await readCuratedRecords(input.root, input.projectPath, input.scope);
  const path = curatedPath(input.root, input.projectPath, input.scope);
  const removedCuratedIds: string[] = [];
  for (const record of curated.records.filter((candidate) => candidate.sourceRecordId === input.sourceRecordId)) {
    const marker = tombstoneRecord({ ...input, source: "curated", recordId: record.id }, record.id);
    await appendJsonl(path, marker);
    removedCuratedIds.push(record.id);
  }
  return { path, removedCuratedIds };
}

export function sortNewest(records: any[]): any[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => String(b.record.timestamp ?? "").localeCompare(String(a.record.timestamp ?? "")) || b.index - a.index)
    .map(({ record }) => record);
}

export function resolveCurated(curated: any[], raw: any[]): any[] {
  const byId = new Map(raw.filter((record) => typeof record.id === "string").map((record) => [record.id, record]));
  return curated
    .map((entry) => ({ curated: entry, raw: byId.get(entry.sourceRecordId) }))
    .filter((entry) => entry.raw);
}

export function answerText(raw: any): string {
  const answers = Array.isArray(raw.answers) ? raw.answers : [];
  if (answers.length === 0) return raw.message ? String(raw.message) : "";
  return answers
    .map((answer: any) => {
      if (answer.type === "option") return `${answer.index}. ${answer.label}`;
      if (answer.type === "custom") return `${answer.label}`;
      return answer.label;
    })
    .join("; ");
}

export function matchesQuery(record: any, query: string | undefined): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  const parts: unknown[] = [
    record.question,
    record.details,
    record.context,
    record.contextMessage,
    record.message,
    ...(Array.isArray(record.answers) ? record.answers.flatMap((answer: any) => [answer.label, answer.value]) : []),
    ...(Array.isArray(record.options)
      ? record.options.flatMap((option: any) => [option.label, option.value, option.description])
      : []),
  ];
  return parts.some((part) => typeof part === "string" && part.toLowerCase().includes(needle));
}

export function summarizeRecord(entry: any, full = false) {
  const raw = entry.raw ?? entry;
  const curated = entry.curated;
  const base: Record<string, unknown> = {
    id: curated?.id ?? raw.id,
    rawId: raw.id,
    timestamp: raw.timestamp,
    status: raw.status,
    mode: raw.mode,
    question: raw.question,
    answers: raw.answers ?? [],
    answerText: answerText(raw),
  };
  if (curated) {
    base.curatedId = curated.id;
  }
  if (full) {
    return {
      ...base,
      version: raw.version,
      sessionId: raw.sessionId,
      scope: raw.scope ?? curated?.scope,
      projectPath: raw.projectPath ?? curated?.projectPath,
      ...(raw.details !== undefined ? { details: raw.details } : {}),
      ...(raw.contextMessage !== undefined ? { contextMessage: raw.contextMessage } : {}),
      ...(raw.message !== undefined ? { message: raw.message } : {}),
      options: raw.options ?? [],
      ...(curated ? { curated } : {}),
    };
  }
  return base;
}

export async function queryHistory(input: {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  source?: AnswerStoreSource;
  query?: string;
  status?: string;
  limit?: number;
  recordId?: string;
}) {
  const scope = input.scope;
  const source = input.source ?? "curated";
  const raw = await readRawRecords(input.root, input.projectPath, scope);
  const curated = await readCuratedRecords(input.root, input.projectPath, scope);
  const resolved = resolveCurated(curated.records, raw.records);

  if (input.recordId) {
    const curatedMatch = resolved.find((entry) => entry.curated.id === input.recordId);
    if (curatedMatch) return { entries: [summarizeRecord(curatedMatch, true)], invalid: raw.invalid + curated.invalid, mode: "full" };
    const rawMatch = raw.records.find((record) => record.id === input.recordId);
    if (rawMatch) return { entries: [summarizeRecord({ raw: rawMatch }, true)], invalid: raw.invalid + curated.invalid, mode: "full" };
    return { entries: [], invalid: raw.invalid + curated.invalid, mode: "full" };
  }

  const entries = source === "raw"
    ? raw.records.map((record) => ({ raw: record }))
    : curated.records.map((entry) => ({ curated: entry }))
        .map((entry) => resolved.find((candidate) => candidate.curated.id === entry.curated.id))
        .filter(Boolean);

  const filtered = entries.filter((entry: any) => {
    const rawRecord = entry.raw;
    if (input.status && rawRecord.status !== input.status) return false;
    return matchesQuery(rawRecord, input.query);
  });
  const sorted = sortNewest(filtered.map((entry: any) => ({ ...entry, timestamp: entry.raw.timestamp })));
  const limit = Math.min(20, Math.max(1, Number.isFinite(input.limit) ? Number(input.limit) : 5));
  return {
    entries: sorted.slice(0, limit).map((entry: any) => summarizeRecord(entry, false)),
    invalid: raw.invalid + curated.invalid,
    mode: "summary",
  };
}

export async function exportCurated(input: {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  format: "markdown" | "json";
}) {
  const raw = await readRawRecords(input.root, input.projectPath, input.scope);
  const curated = await readCuratedRecords(input.root, input.projectPath, input.scope);
  const resolved = curated.records
    .map((entry) => resolveCurated([entry], raw.records)[0])
    .filter(Boolean);
  if (input.format === "json") {
    const items = resolved.map((entry: any) => ({
      curatedId: entry.curated.id,
      sourceRecordId: entry.curated.sourceRecordId,
      promotedAt: entry.curated.timestamp,
      record: entry.raw,
    }));
    return `${JSON.stringify(items, null, 2)}\n`;
  }
  const lines: string[] = ["# Curated decisions", ""];
  for (const entry of resolved) {
    const rawRecord = entry.raw;
    lines.push(`## ${rawRecord.question ?? "(no question)"}`, "");
    lines.push(`- Curated id: \`${entry.curated.id}\``);
    lines.push(`- Source id: \`${entry.curated.sourceRecordId}\``);
    lines.push(`- Status: ${rawRecord.status ?? "unknown"}`);
    lines.push(`- Mode: ${rawRecord.mode ?? "unknown"}`);
    lines.push(`- Time: ${rawRecord.timestamp ?? "unknown"}`);
    if (rawRecord.details) lines.push(`- Details: ${String(rawRecord.details).replace(/\n/g, " ")}`);
    lines.push("- Answers:");
    const answers = Array.isArray(rawRecord.answers) ? rawRecord.answers : [];
    if (answers.length === 0) lines.push("  - (none)");
    for (const answer of answers) {
      const label = answer.type === "option" ? `${answer.index}. ${answer.label}` : answer.label;
      lines.push(`  - ${label}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function writeExport(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, content, "utf8");
}

export async function resolveStoreState(ctx: any, root: string = answerStoreRoot()) {
  if (!ctx?.cwd) return { root, enabled: false, trusted: false, config: null, projectPath: undefined };
  const trusted = typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() !== false : true;
  if (!trusted) return { root, enabled: false, trusted: false, config: null, projectPath: undefined };
  const config = await readConfig(ctx.cwd);
  const enabled = !config.error && config.settings.answerStore === "on";
  return { root, enabled, trusted, config, projectPath: await canonicalProjectPath(ctx.cwd) };
}
