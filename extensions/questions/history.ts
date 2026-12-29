import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  normalizeScope,
  normalizeSource,
  queryHistory,
  resolveStoreState,
} from "../../src/answer-store.ts";

export const QUESTION_HISTORY_TOOL = "question_history";

const HistoryParams = Type.Object({
  scope: Type.Optional(Type.String({
    description: 'Use "project" for answers in this project or "user" for answers shared across projects. Default "project".',
  })),
  source: Type.Optional(Type.String({
    description: 'Use "curated" for promoted decisions or "raw" for all recorded results. Default "curated".',
  })),
  query: Type.Optional(Type.String({
    description: "Optional case-insensitive text filter.",
  })),
  status: Type.Optional(Type.String({
    description: 'Optional raw status filter: "answered", "cancelled", or "unavailable".',
  })),
  limit: Type.Optional(Type.Number({
    minimum: 1,
    maximum: 20,
    description: "Maximum number of summaries. Default 5.",
  })),
  recordId: Type.Optional(Type.String({
    description: "Return full details for one curated or raw record id.",
  })),
});

function formatSummaries(entries: any[]): string {
  return entries.map((entry) => {
    const id = entry.curatedId ?? entry.id;
    const raw = entry.curatedId ? ` (raw ${entry.rawId})` : "";
    const answer = entry.answerText ? ` -> ${entry.answerText}` : "";
    return `- ${id}${raw} ${entry.timestamp} [${entry.status}] ${entry.question}${answer}`;
  }).join("\n");
}

export function registerQuestionHistory(pi: ExtensionAPI) {
  pi.registerTool({
    name: QUESTION_HISTORY_TOOL,
    label: QUESTION_HISTORY_TOOL,
    description: "Read saved question answers through curated decisions or raw records. This tool is read-only and never edits project documents.",
    promptSnippet: "Read saved question answers when the answer store is on.",
    promptGuidelines: [
      "question_history: Use this read-only tool to look up saved answers. Do not copy answers into project documents without a user request.",
    ],
    parameters: HistoryParams,
    exposure: "model-only",
    defaultActive: false,

    async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
      try {
        const state = await resolveStoreState(ctx);
        if (!state.enabled || !state.projectPath) {
          return {
            content: [{ type: "text", text: "The answer store is off for this project." }],
            details: { enabled: false },
          };
        }
        const scope = normalizeScope(params.scope);
        const source = normalizeSource(params.source);
        const result = await queryHistory({
          root: state.root,
          projectPath: state.projectPath,
          scope,
          source,
          query: params.query,
          status: params.status,
          limit: params.limit,
          recordId: params.recordId,
        });
        const entries = result.entries;
        let text = entries.length === 0
          ? "No matching records."
          : result.mode === "full"
            ? JSON.stringify(entries, null, 2)
            : formatSummaries(entries);
        if (result.invalid > 0) text += `\n\nSkipped ${result.invalid} malformed record lines.`;
        return {
          content: [{ type: "text", text }],
          details: { scope, source, entries, invalid: result.invalid },
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: `pi-questions: Cannot read the answer store: ${(error as Error).message}` }],
          details: { error: (error as Error).message },
        };
      }
    },
  });
}

export async function syncQuestionHistoryTool(pi: any, ctx: any) {
  if (typeof pi?.getActiveTools !== "function" || typeof pi?.setActiveTools !== "function") return;
  let enabled = false;
  try {
    const state = await resolveStoreState(ctx);
    enabled = state.enabled;
  } catch {
    enabled = false;
  }
  const active = pi.getActiveTools();
  const has = active.includes(QUESTION_HISTORY_TOOL);
  if (enabled && !has) pi.setActiveTools([...active, QUESTION_HISTORY_TOOL]);
  else if (!enabled && has) pi.setActiveTools(active.filter((name: string) => name !== QUESTION_HISTORY_TOOL));
}
