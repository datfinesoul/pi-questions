import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// The extension owns only the text between these markers. Everything else in
// AGENTS.md stays untouched.
export const RULE_START = "<!-- pi-questions:decision-rule:start -->";
export const RULE_END = "<!-- pi-questions:decision-rule:end -->";

export const RULE_FILE = "AGENTS.md";
export const CONFIG_DIR = ".pi";
export const CONFIG_NAME = "questions.json";

export type DecisionRule = "on" | "recover" | "off";
export type AnswerStore = "off" | "on";
export type Settings = { decisionRule?: DecisionRule; answerStore?: AnswerStore };
export type UpsertAction = "created" | "appended" | "replaced" | "unchanged" | "invalid";

export const CONFIRMATION_GUIDELINES = [
  "Do not ask the user to confirm a clear read-only request.",
  "Do not ask the user to repeat a decision they already made.",
  "Follow any separate access or approval requirements.",
] as const;

export const CONTEXT_FRAME_GUIDELINE = 'Frame the context message with "**╭─ ◇ Context for the next question**" on its own line above the context and "**╰─ Your choice follows below ↓**" on its own line below it. Put a blank line between each label and the context. Keep this frame outside the tool call and its details field.';

const RULE_LINES = [
  RULE_START,
  "## Decision questions",
  "",
  "Use `ask_user_question` only when missing information or an unresolved user decision materially affects the work.",
  ...CONFIRMATION_GUIDELINES,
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
];

export function buildRuleBlock(): string {
  return RULE_LINES.join("\n");
}

function countMarker(text: string, marker: string): number {
  return text.split(marker).length - 1;
}

export function hasRuleBlock(text: string): boolean {
  if (countMarker(text, RULE_START) !== 1 || countMarker(text, RULE_END) !== 1) return false;
  return text.indexOf(RULE_START) < text.indexOf(RULE_END);
}

// Any marker that does not form exactly one ordered pair is damaged:
// a missing partner, a reversed pair, or duplicated markers.
export function hasDamagedRuleBlock(text: string): boolean {
  return (text.includes(RULE_START) || text.includes(RULE_END)) && !hasRuleBlock(text);
}

// Replace only the marked block. Append it when the file has no markers.
// Return the input unchanged when markers are damaged, so a damaged file is
// never rewritten.
export function upsertRuleBlock(text: string): { content: string; action: UpsertAction } {
  const current = typeof text === "string" ? text : "";
  if (hasDamagedRuleBlock(current)) {
    return { content: current, action: "invalid" };
  }
  if (hasRuleBlock(current)) {
    const start = current.indexOf(RULE_START);
    const end = current.indexOf(RULE_END) + RULE_END.length;
    const content = current.slice(0, start) + buildRuleBlock() + current.slice(end);
    return { content, action: content === current ? "unchanged" : "replaced" };
  }
  if (current.trim().length === 0) {
    return { content: `${buildRuleBlock()}\n`, action: "created" };
  }
  const separator = current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  return { content: `${current}${separator}${buildRuleBlock()}\n`, action: "appended" };
}

export function parseDecisionRule(value: unknown): DecisionRule | undefined {
  return value === "on" || value === "recover" || value === "off" ? value : undefined;
}

export function parseAnswerStore(value: unknown): AnswerStore | undefined {
  return value === "on" || value === "off" ? value : undefined;
}

export function parseConfig(text: string | null): { settings: Settings; raw: Record<string, unknown>; error?: string } {
  if (typeof text !== "string" || text.trim().length === 0) {
    return { settings: {}, raw: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { settings: {}, raw: {}, error: "the configuration is not valid JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { settings: {}, raw: {}, error: "the configuration must be a JSON object" };
  }
  const raw = parsed as Record<string, unknown>;
  const settings: Settings = {};
  const errors: string[] = [];
  if (raw.decisionRule !== undefined) {
    const decisionRule = parseDecisionRule(raw.decisionRule);
    if (decisionRule) {
      settings.decisionRule = decisionRule;
    } else {
      errors.push('decisionRule must be "on", "recover", or "off"');
    }
  }
  if (raw.answerStore !== undefined) {
    const answerStore = parseAnswerStore(raw.answerStore);
    if (answerStore) {
      settings.answerStore = answerStore;
    } else {
      errors.push('answerStore must be "off" or "on"');
    }
  }
  return errors.length ? { settings, raw, error: errors.join(" and ") } : { settings, raw };
}

export function configPath(cwd: string): string {
  return join(cwd, CONFIG_DIR, CONFIG_NAME);
}

export function rulePath(cwd: string): string {
  return join(cwd, RULE_FILE);
}

async function readTextFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") return null;
    throw error;
  }
}

export async function readConfig(cwd: string): Promise<{
  settings: Settings;
  raw: Record<string, unknown>;
  error?: string;
  path: string;
  exists: boolean;
  structuralError: boolean;
}> {
  const path = configPath(cwd);
  const text = await readTextFile(path);
  const parsed = parseConfig(text);
  return { ...parsed, path, exists: text !== null, structuralError: Boolean(parsed.error) && isStructurallyInvalidConfig(text) };
}

function isStructurallyInvalidConfig(text: string | null): boolean {
  if (typeof text !== "string" || text.trim().length === 0) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return !parsed || typeof parsed !== "object" || Array.isArray(parsed);
  } catch {
    return true;
  }
}

// Keep unknown keys so another feature or a newer version can share the file.
// Refuse to overwrite a file that is not a JSON object: an unparseable file
// may hold keys the user still needs, and replacing it would discard them.
// A valid object with an invalid field value is safe to rewrite, because
// parseConfig keeps its raw keys.
export async function writeConfig(cwd: string, patch: Settings): Promise<string> {
  const path = configPath(cwd);
  const text = await readTextFile(path);
  const { raw, error } = parseConfig(text);
  if (error && isStructurallyInvalidConfig(text)) {
    throw new Error(`${path}: ${error}. Refusing to overwrite it; fix or delete it first.`);
  }
  const next = { ...raw, ...patch };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return path;
}

export async function installRuleBlock(cwd: string): Promise<{ content: string; action: UpsertAction; path: string }> {
  const path = rulePath(cwd);
  const current = await readTextFile(path);
  const result = upsertRuleBlock(current ?? "");
  if (result.action !== "unchanged" && result.action !== "invalid") {
    await writeFile(path, result.content, "utf8");
  }
  return { ...result, path };
}
