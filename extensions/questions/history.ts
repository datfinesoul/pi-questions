import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  normalizeScope,
  queryHistory,
  resolveStoreState,
} from "../../src/answer-store.ts";

export const QUESTION_HISTORY_TOOL = "question_history";

const HistoryParams = Type.Object({
  scope: Type.Optional(Type.String({
    description: 'Use "project" for answers in this project or "user" for answers shared across projects. Default "project".',
  })),
  query: Type.Optional(Type.String({
    description: "Optional case-insensitive text filter.",
  })),
  offset: Type.Optional(Type.Number({
    minimum: 0,
    description: "Number of matching summaries to skip. Default 0.",
  })),
  limit: Type.Optional(Type.Number({
    minimum: 1,
    maximum: 20,
    description: "Maximum number of summaries per page. Default 5.",
  })),
  recordId: Type.Optional(Type.String({
    description: "Return full details for one record id.",
  })),
});

function formatSummaries(entries: any[]): string {
  return entries.map((entry) => {
    const answer = entry.answerText ? ` -> ${entry.answerText}` : "";
    return `- ${entry.id} ${entry.timestamp} [${entry.status}] ${entry.question}${answer}`;
  }).join("\n");
}

export function registerQuestionHistory(pi: ExtensionAPI) {
  pi.registerTool({
    name: QUESTION_HISTORY_TOOL,
    label: QUESTION_HISTORY_TOOL,
    description: "Read saved question answers. This tool hides deleted records and never edits project documents.",
    promptSnippet: "Read saved question answers with question_history when the answer store is on.",
    promptGuidelines: [
      "question_history: Use this read-only tool to find saved answers. Do not read the answer store files directly, because deleted records stay in the files. Do not copy answers into project documents without a user request.",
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
        const result = await queryHistory({
          root: state.root,
          projectPath: state.projectPath,
          scope,
          query: params.query,
          offset: params.offset,
          limit: params.limit,
          recordId: params.recordId,
        });
        const entries = result.entries;
        let text: string;
        if (entries.length === 0) {
          text = result.mode === "summary" && result.total > 0
            ? `No records at this offset. Total: ${result.total}.`
            : "No matching records.";
        } else if (result.mode === "full") {
          text = JSON.stringify(entries, null, 2);
        } else {
          text = formatSummaries(entries);
          const start = result.offset + 1;
          const end = result.offset + entries.length;
          if (result.hasMore || result.offset > 0) {
            const more = result.hasMore ? ` Call again with offset=${end} for more.` : "";
            text += `\n\nShowing ${start}-${end} of ${result.total}.${more}`;
          }
        }
        if (result.invalid > 0) text += `\n\nSkipped ${result.invalid} malformed record lines.`;
        return {
          content: [{ type: "text", text }],
          details: {
            scope,
            entries,
            invalid: result.invalid,
            total: result.total,
            offset: result.offset,
            limit: result.limit,
            hasMore: result.hasMore,
          },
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
