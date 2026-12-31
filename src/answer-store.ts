import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readConfig } from "./decision-rule.ts";

export const ANSWER_STORE_VERSION = 2;

export type AnswerStoreScope = "project" | "user";

export interface AnswerRecordInput {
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

export interface DeleteRecordInput {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  recordId: string;
  timestamp?: string;
  id?: string;
}

export function normalizeScope(value: unknown): AnswerStoreScope {
  return value === "user" ? "user" : "project";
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

export function createAnswerRecord(input: {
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

// Only answered results become store records. Cancelled and unavailable
// results leave no file write and no record behind.
export async function recordQuestionResult(input: AnswerRecordInput) {
  if (input.details?.status !== "answered") return null;
  const record = createAnswerRecord(input);
  const path = answersPath(input.root, input.projectPath, input.scope);
  await appendJsonl(path, record);
  return { path, record };
}

// Deletion appends a tombstone marker instead of rewriting the file. The
// marker hides its target in every reader, so the browser, status, and the
// history tool agree, while the file keeps the full history.
function visibleRecords(records: any[]): any[] {
  const deleted = new Set(records.map((record) => record.deletedRecordId).filter((value) => typeof value === "string"));
  return records.filter((record) =>
    typeof record.deletedRecordId !== "string"
    && !deleted.has(record.id)
    && record.status === "answered");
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

export async function deleteRecord(input: DeleteRecordInput) {
  const answers = await readAnswers(input.root, input.projectPath, input.scope);
  if (!answers.records.some((record) => record.id === input.recordId)) {
    throw new Error(`Record ${input.recordId} was not found in the ${input.scope} store.`);
  }
  const marker = tombstoneRecord(input, input.recordId);
  const path = answersPath(input.root, input.projectPath, input.scope);
  await appendJsonl(path, marker);
  return { path, record: marker };
}

export async function readAnswers(root: string, projectPath: string, scope: AnswerStoreScope) {
  const { records, invalid } = await readJsonl(answersPath(root, projectPath, scope));
  return { records: visibleRecords(records), invalid };
}

export function sortNewest(records: any[]): any[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => String(b.record.timestamp ?? "").localeCompare(String(a.record.timestamp ?? "")) || b.index - a.index)
    .map(({ record }) => record);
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
  const base: Record<string, unknown> = {
    id: raw.id,
    timestamp: raw.timestamp,
    status: raw.status,
    mode: raw.mode,
    question: raw.question,
    answers: raw.answers ?? [],
    answerText: answerText(raw),
  };
  if (full) {
    return {
      ...base,
      version: raw.version,
      sessionId: raw.sessionId,
      scope: raw.scope,
      projectPath: raw.projectPath,
      ...(raw.details !== undefined ? { details: raw.details } : {}),
      ...(raw.contextMessage !== undefined ? { contextMessage: raw.contextMessage } : {}),
      ...(raw.message !== undefined ? { message: raw.message } : {}),
      options: raw.options ?? [],
    };
  }
  return base;
}

export async function queryHistory(input: {
  root: string;
  projectPath: string;
  scope: AnswerStoreScope;
  query?: string;
  offset?: number;
  limit?: number;
  recordId?: string;
}) {
  const answers = await readAnswers(input.root, input.projectPath, input.scope);

  if (input.recordId) {
    const match = answers.records.find((record) => record.id === input.recordId);
    const entries = match ? [summarizeRecord({ raw: match }, true)] : [];
    return { entries, invalid: answers.invalid, mode: "full", total: entries.length, offset: 0, limit: entries.length, hasMore: false };
  }

  const filtered = answers.records.filter((record) => matchesQuery(record, input.query));
  const sorted = sortNewest(filtered);
  const requestedLimit = Number.isFinite(input.limit) ? Math.floor(Number(input.limit)) : 5;
  const limit = Math.min(20, Math.max(1, requestedLimit));
  const requestedOffset = Number.isFinite(input.offset) ? Math.floor(Number(input.offset)) : 0;
  const offset = Math.max(0, requestedOffset);
  const page = sorted.slice(offset, offset + limit);
  return {
    entries: page.map((record) => summarizeRecord({ raw: record }, false)),
    invalid: answers.invalid,
    mode: "summary",
    total: sorted.length,
    offset,
    limit,
    hasMore: offset + page.length < sorted.length,
  };
}

export async function resolveStoreState(ctx: any, root: string = answerStoreRoot()) {
  if (!ctx?.cwd) return { root, enabled: false, trusted: false, config: null, projectPath: undefined };
  const trusted = typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() !== false : true;
  if (!trusted) return { root, enabled: false, trusted: false, config: null, projectPath: undefined };
  const config = await readConfig(ctx.cwd);
  const enabled = !config.error && config.settings.answerStore === "on";
  return { root, enabled, trusted, config, projectPath: await canonicalProjectPath(ctx.cwd) };
}
