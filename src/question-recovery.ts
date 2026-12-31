import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readConfig } from "./decision-rule.ts";

export const RECOVERY_INSTRUCTION = "You announced a decision question but did not call ask_user_question. Call ask_user_question now for that announced decision. Do not repeat the context frame or merely promise a call. If no decision is needed, explain why instead. This reminder grants no permission to change files or take other actions. Do not repeat a cancelled question or a question awaiting user clarification.";
const OPEN = "╭─ ◇ Context for the next question";
const CLOSE = "╰─ Your choice follows below ↓";

// Deliberately narrow: only a complete, trailing, unquoted context frame.
// User messages, thinking, fenced examples, and historical text are not scanned.
export function announcesQuestion(text: string): boolean {
  let fence: { character: string; length: number } | undefined;
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = line.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = { character: marker[1][0], length: marker[1].length };
      else if (marker[1][0] === fence.character && marker[1].length >= fence.length && line.slice(marker[1].length).trim() === "") fence = undefined;
      continue;
    }
    if (fence || line.startsWith(">")) continue;
    if (line) lines.push(line.replace(/^\*\*(.*?)\*\*$/, "$1"));
  }
  const open = lines.lastIndexOf(OPEN);
  return open >= 0 && lines.at(-1) === CLOSE && open < lines.length - 2;
}

// Extract the inner text of a complete context frame. Fenced examples and
// blockquoted lines never count as markers, matching announcesQuestion.
export function extractFramedContext(text: string): string | undefined {
  let fence: { character: string; length: number } | undefined;
  const rawLines = text.split(/\r?\n/);
  const cleaned: (string | null)[] = [];
  for (const raw of rawLines) {
    const line = raw.trim();
    const marker = line.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = { character: marker[1][0], length: marker[1].length };
      else if (marker[1][0] === fence.character && marker[1].length >= fence.length && line.slice(marker[1].length).trim() === "") fence = undefined;
      cleaned.push(null);
      continue;
    }
    if (fence || line.startsWith(">")) { cleaned.push(null); continue; }
    cleaned.push(line.replace(/^\*\*(.*?)\*\*$/, "$1"));
  }
  const open = cleaned.lastIndexOf(OPEN);
  if (open < 0) return undefined;
  const close = cleaned.findIndex((line, index) => index > open + 1 && line === CLOSE);
  if (close < 0) return undefined;
  const inner = rawLines.slice(open + 1, close).join("\n").trim();
  return inner || undefined;
}

export function registerQuestionRecovery(pi: ExtensionAPI) {
  let enabled = false;
  let pending = false;
  let retried = false;
  let suppressed = false;
  const reset = () => { pending = false; retried = false; suppressed = false; };
  const eligible = (ctx: any) => ctx.hasUI && ctx.mode === "tui" &&
    typeof ctx.isProjectTrusted === "function" && ctx.isProjectTrusted() &&
    pi.getActiveTools().includes("ask_user_question");

  pi.on("before_agent_start", async (_event, ctx) => {
    reset();
    enabled = false;
    if (!eligible(ctx)) return;
    try {
      const config = await readConfig(ctx.cwd);
      enabled = !config.error && config.settings.decisionRule === "recover";
    } catch {
      ctx.ui.notify("pi-questions: Cannot read the retry decision. Automatic retry is disabled for this interaction.", "warning");
    }
  });
  pi.on("message_start", (event) => {
    if (event.message.role === "user") reset();
  });
  pi.on("turn_end", (event) => {
    if (!enabled || suppressed || event.outcome !== "completed" || event.message.role !== "assistant") return;
    for (const block of event.message.content) {
      if (block.type === "text" && announcesQuestion(block.text)) pending = true;
      if (block.type === "toolCall" && block.name === "ask_user_question") pending = false;
    }
  });
  pi.on("tool_execution_end", (event) => {
    if (event.toolName !== "ask_user_question") return;
    pending = false;
    const status = (event.result.details as { status?: string } | undefined)?.status;
    if (event.isError || status === "cancelled" || status === "unavailable") suppressed = true;
  });
  pi.on("agent_before_settle", (event, ctx) => {
    if (!enabled || !pending || suppressed || event.outcome !== "completed" || ctx.signal?.aborted || !eligible(ctx)) return;
    if (retried) {
      pending = false;
      suppressed = true;
      ctx.ui.notify("pi-questions: The assistant still did not ask the announced question. The automatic retry stopped.", "warning");
      return;
    }
    retried = true;
    ctx.ui.notify("pi-questions: Asking the assistant to complete its announced question. One retry is allowed.", "info");
    return {
      entries: [...event.entries, {
        type: "custom_message" as const,
        customType: "pi-questions-retry",
        content: RECOVERY_INSTRUCTION,
        display: false,
      }],
      continue: true,
    };
  });
  pi.on("agent_settled", () => reset());
  pi.on("session_tree", () => { reset(); enabled = false; });
  pi.on("session_shutdown", () => { reset(); enabled = false; });
}
