import { Key, matchesKey, isKeyRelease, decodeKittyPrintable, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  deleteRecord,
  matchesQuery,
  normalizeScope,
  projectHash,
  readAnswers,
  resolveStoreState,
  sortNewest,
} from "../../src/answer-store.ts";

// One-screen browser for the answer store. List, preview, delete
// confirmation, and help are modes of a single custom component so navigation
// never leaves the store: actions are single keys and previews stay in place.

type BrowserMode = "list" | "preview" | "confirm-delete" | "help";

interface BrowserData {
  entries: any[];
  count: number;
  invalid: number;
}

function shortId(id: unknown): string {
  return String(id ?? "").slice(0, 8);
}

function shortText(text: unknown, max = 64): string {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

async function loadBrowserData(state: any, scope: string): Promise<BrowserData> {
  const answers = await readAnswers(state.root, state.projectPath, scope);
  return {
    entries: sortNewest(answers.records).map((record: any) => ({ raw: record })),
    count: answers.records.length,
    invalid: answers.invalid,
  };
}

function answerLines(raw: any): string[] {
  const answers = Array.isArray(raw.answers) ? raw.answers : [];
  if (answers.length === 0) return [`(no answer${raw.message ? `: ${raw.message}` : ""})`];
  return answers.map((answer: any) => {
    if (answer.type === "option") return `${answer.index}. ${answer.label}`;
    if (answer.type === "custom") return `${raw.mode === "single-select" ? "Feedback" : "Other"}: ${answer.label}`;
    return answer.label || "(empty response)";
  });
}

function previewLines(entry: any, width: number, theme: any): string[] {
  const raw = entry.raw;
  const lines: string[] = [];
  const add = (text: string) => lines.push(truncateToWidth(text, width));
  const section = (label: string, text: string) => {
    add(theme.fg("accent", theme.bold(label)));
    for (const line of wrapTextWithAnsi(text, Math.max(1, width - 2))) add(truncateToWidth(`  ${line}`, width));
  };
  if (raw.contextMessage) {
    section("Context", String(raw.contextMessage));
    lines.push("");
  }
  section("Question", raw.question || "(no question)");
  if (raw.details !== undefined && raw.details !== "") {
    lines.push("");
    section("Details", String(raw.details));
  }
  lines.push("");
  add(theme.fg("accent", theme.bold("Answers")));
  // Options stay on disk and in full history records, but the preview shows
  // only answers. A selected option carries its muted value and description
  // under the answer line.
  const answers = Array.isArray(raw.answers) ? raw.answers : [];
  const answerTexts = answerLines(raw);
  answers.forEach((answer: any, answerIndex: number) => {
    const chunks = wrapTextWithAnsi(answerTexts[answerIndex] ?? "", Math.max(1, width - 4));
    chunks.forEach((wrapped, index) => {
      const marker = index === 0 ? theme.fg("success", "✓") : " ";
      add(truncateToWidth(`  ${marker} ${wrapped}`, width));
    });
    if (answer.type === "option" && Array.isArray(raw.options)) {
      const option = raw.options[answer.index - 1];
      const parts: string[] = [];
      if (option?.value && option.value !== answer.label) parts.push(`= ${option.value}`);
      if (option?.description) parts.push(option.description);
      if (parts.length) {
        for (const line of wrapTextWithAnsi(parts.join(" — "), Math.max(1, width - 4))) {
          add(truncateToWidth(`    ${theme.fg("muted", line)}`, width));
        }
      }
    }
  });
  if (answers.length === 0) {
    for (const line of answerTexts) add(truncateToWidth(`  ${theme.fg("success", "✓")} ${line}`, width));
  }
  return lines;
}

const HELP_LINES = [
  "↑↓ move between records (wraps at the ends).",
  "→ or Enter opens the preview. ← or Esc returns.",
  "d opens a delete confirmation. It hides the record from this browser and the assistant.",
  "/ searches the question, details, options, and answers.",
  "Esc clears the search first, then closes the browser.",
  "F1 switches between project and user answers.",
];

function createBrowserComponent(options: {
  tui: any;
  theme: any;
  done: (value: any) => void;
  state: any;
  scope: string;
  initialData: BrowserData;
  reload: (scope: string) => Promise<BrowserData>;
}) {
  const { tui, theme, done, state, reload } = options;
  let currentScope = options.scope;
  let data = options.initialData;
  let mode: BrowserMode = "list";
  let searching = false;
  let query = "";
  let statusLine = "";
  let busy = false;
  let cursor = 0;
  let listScroll = 0;
  let previewScroll = 0;
  let previewEntry: any;
  let helpScroll = 0;
  let helpReturn: BrowserMode = "list";
  let confirmReturn: BrowserMode = "list";
  let pendingDelete: any;
  const notes: string[] = [];

  const visibleEntries = () => (query ? data.entries.filter((entry: any) => matchesQuery(entry.raw, query)) : data.entries);
  const clampCursor = () => {
    const length = visibleEntries().length;
    cursor = length === 0 ? 0 : Math.min(Math.max(0, cursor), length - 1);
    return cursor;
  };
  const currentEntry = () => visibleEntries()[clampCursor()];

  function moveCursor(delta: number) {
    const length = visibleEntries().length;
    if (length === 0) return;
    cursor = ((clampCursor() + delta) % length + length) % length;
  }

  function viewport(rows: string[], cursorRow: number, scroll: number, maxView: number, width: number): { out: string[]; scroll: number } {
    const clipped = rows.length > maxView;
    const view = clipped ? Math.max(1, maxView - 2) : maxView;
    let start = Math.min(Math.max(0, scroll), Math.max(0, rows.length - view));
    if (cursorRow >= 0) {
      if (cursorRow < start) start = cursorRow;
      else if (cursorRow >= start + view) start = Math.min(cursorRow, Math.max(0, rows.length - view));
    }
    const out = rows.slice(start, start + view);
    if (clipped) {
      if (start > 0) out.unshift(truncateToWidth(theme.fg("dim", `  ↑ ${start} more`), width));
      const below = rows.length - (start + view);
      if (below > 0) out.push(truncateToWidth(theme.fg("dim", `  ↓ ${below} more`), width));
    }
    return { out, scroll: start };
  }

  function maxView(): number {
    let rows = 24;
    try { rows = Number(tui.terminal?.rows) || 24; } catch { rows = 24; }
    return Math.max(1, rows - 9);
  }

  function listRow(entry: any, focused: boolean, width: number): string {
    const raw = entry.raw;
    const pointer = focused ? theme.fg("accent", "> ") : "  ";
    const date = String(raw.timestamp ?? "").slice(0, 10);
    const question = theme.fg(focused ? "text" : "muted", shortText(raw.question, 88));
    return truncateToWidth(`${pointer}${date} ${question}`, width);
  }

  function renderList(width: number, focusedCursor: number, scroll: number): { out: string[]; scroll: number } {
    const entries = visibleEntries();
    if (entries.length === 0) {
      const text = query ? ` No records match "${query}".` : ` No ${currentScope} answers recorded yet.`;
      const rows = wrapTextWithAnsi(text, Math.max(1, width)).map((line) => truncateToWidth(theme.fg("dim", line), width));
      return { out: rows, scroll: 0 };
    }
    const rows = entries.map((entry: any, index: number) => listRow(entry, index === focusedCursor, width));
    return viewport(rows, focusedCursor, scroll, maxView(), width);
  }

  function footerFor(candidates: string[], width: number, prefix = "", highlight = false): string {
    const prefixWidth = visibleWidth(prefix);
    const footer = candidates.find((text) => visibleWidth(text) + prefixWidth + 1 <= width) ?? "Esc close";
    const hint = highlight
      ? (prefix ? theme.fg("accent", theme.bold(footer)) : theme.fg("accent", theme.bold(` ${footer}`)))
      : (prefix ? theme.fg("dim", footer) : theme.fg("dim", ` ${footer}`));
    return truncateToWidth(`${prefix}${hint}`, width);
  }

  function render(width: number): string[] {
    const lines: string[] = [];
    const rule = () => truncateToWidth(theme.fg("accent", "─".repeat(width)), width);
    const addMuted = (text: string) => {
      for (const line of wrapTextWithAnsi(text, Math.max(1, width - 1))) {
        lines.push(truncateToWidth(theme.fg("muted", ` ${line}`), width));
      }
    };
    lines.push(rule());

    let title: string;
    if (mode === "help") title = ` Questions — ${currentScope} · help`;
    else if (mode === "confirm-delete") title = " Delete record?";
    else if (mode === "preview" && previewEntry) title = ` Preview — ${currentScope} · ${String(previewEntry.raw?.timestamp ?? "").slice(0, 16).replace("T", " ")}`;
    else title = ` Questions — ${currentScope} · ${data.count} answer${data.count === 1 ? "" : "s"}${data.invalid ? ` · ${data.invalid} malformed skipped` : ""}${query ? ` · filter "${shortText(query, 24)}"` : ""}`;
    if (mode === "preview" && previewEntry) {
      // Date and scope stay in the top row on the left. The short id sits
      // muted at the right edge. Full ids and other metadata are not shown.
      const rightPlain = shortId(previewEntry.raw?.id);
      const rightWidth = visibleWidth(rightPlain);
      const leftPlain = visibleWidth(title) + 1 + rightWidth > width
        ? truncateToWidth(title, Math.max(0, width - rightWidth - 1))
        : title;
      const gap = Math.max(1, width - visibleWidth(leftPlain) - rightWidth);
      const left = theme.fg("accent", theme.bold(leftPlain));
      lines.push(truncateToWidth(`${left}${" ".repeat(gap)}${theme.fg("dim", rightPlain)}`, width));
    } else {
      lines.push(truncateToWidth(theme.fg("accent", theme.bold(title)), width));
    }
    lines.push("");

    if (searching || (query && mode === "list")) {
      lines.push(truncateToWidth(theme.fg("accent", ` Search: ${query}`), width));
    }

    if (mode === "help") {
      const rows = HELP_LINES.map((line) => truncateToWidth(` ${line}`, width));
      const view = viewport(rows, -1, helpScroll, maxView(), width);
      helpScroll = view.scroll;
      lines.push(...view.out);
    } else if (mode === "preview" && previewEntry) {
      const rows = previewLines(previewEntry, width, theme);
      const view = viewport(rows, -1, previewScroll, maxView(), width);
      previewScroll = view.scroll;
      lines.push(...view.out);
    } else if (mode === "confirm-delete" && pendingDelete) {
      addMuted(pendingDelete.question || "");
      addMuted(answerLines(pendingDelete).join("; "));
      addMuted("The store keeps a delete marker. The browser and assistant hide the record.");
    } else {
      const focused = clampCursor();
      const view = renderList(width, focused, listScroll);
      listScroll = view.scroll;
      lines.push(...view.out);
    }

    lines.push("");
    if (statusLine) lines.push(truncateToWidth(theme.fg("success", ` ${statusLine}`), width));

    const scopeIcon = currentScope === "user" ? "👤" : "🏠";
    // Like the ask dialogs, the scope icon and [F1] hint lead the footer on
    // screens where F1 switches scope (list and search).
    const scopePrefix = mode === "list"
      ? `${theme.fg(currentScope === "user" ? "warning" : "accent", theme.bold(scopeIcon))}${theme.fg("dim", "[F1]")} `
      : "";
    let footer: string;
    if (mode === "help") footer = footerFor(["↑↓ scroll · ? / Esc back", "↑↓ · ? / Esc back"], width);
    else if (mode === "confirm-delete") footer = footerFor(["Enter delete · Esc back", "Enter · Esc back"], width, "", true);
    else if (mode === "preview") footer = footerFor(["↑↓ scroll · d delete · ← back · Esc back", "↑↓ scroll · ← / Esc back"], width);
    else if (searching) footer = footerFor(["Type to filter · Enter keep · Esc clear · ↑↓ move", "Enter keep · Esc clear"], width, scopePrefix);
    else footer = footerFor([
      "↑↓ move · → preview · d delete · / search · ? help · Esc close",
      "↑↓ move · → preview · ? help · Esc close",
      "→ preview · Esc close",
      "Esc close",
    ], width, scopePrefix);
    lines.push(footer);
    lines.push(rule());
    return lines;
  }

  async function applyDelete() {
    if (!pendingDelete) return;
    const recordId = pendingDelete.id;
    busy = true;
    try {
      await deleteRecord({
        root: state.root,
        projectPath: state.projectPath,
        scope: normalizeScope(currentScope),
        recordId,
      });
      const note = `Deleted question ${recordId}.`;
      notes.push(note);
      statusLine = note;
      data = await reload(currentScope);
      previewEntry = undefined;
    } catch (error) {
      statusLine = `pi-questions: ${(error as Error).message}`;
    } finally {
      busy = false;
      pendingDelete = undefined;
    }
    tui.requestRender();
  }

  function startDelete(fromPreview: boolean) {
    const entry = fromPreview ? previewEntry : currentEntry();
    if (!entry) return;
    pendingDelete = entry.raw;
    confirmReturn = fromPreview ? "preview" : "list";
    mode = "confirm-delete";
  }

  // F1 mirrors the ask dialog scope switch: same component, other store.
  async function switchScope() {
    busy = true;
    try {
      const other = currentScope === "user" ? "project" : "user";
      data = await reload(other);
      currentScope = other;
      cursor = 0;
      query = "";
      searching = false;
      listScroll = 0;
      previewEntry = undefined;
      mode = "list";
      statusLine = `Now showing ${currentScope} answers.`;
    } catch (error) {
      statusLine = `pi-questions: ${(error as Error).message}`;
    } finally {
      busy = false;
    }
    tui.requestRender();
  }

  function handleInput(input: string) {
    if (isKeyRelease?.(input)) return;
    if (busy) return;
    statusLine = "";

    if (mode === "help") {
      if (matchesKey(input, "?") || matchesKey(input, Key.escape)) mode = helpReturn;
      else if (matchesKey(input, Key.up)) helpScroll = Math.max(0, helpScroll - 1);
      else if (matchesKey(input, Key.down)) helpScroll++;
      tui.requestRender();
      return;
    }

    if (mode === "list" && matchesKey(input, Key.f1)) { void switchScope(); return; }

    if (searching && mode === "list") {
      if (matchesKey(input, Key.escape)) { searching = false; query = ""; cursor = 0; }
      else if (matchesKey(input, Key.enter)) searching = false;
      else if (matchesKey(input, Key.backspace)) { query = query.slice(0, -1); cursor = 0; }
      else if (matchesKey(input, Key.up)) moveCursor(-1);
      else if (matchesKey(input, Key.down)) moveCursor(1);
      else {
        const char = decodeKittyPrintable(input) ?? (Array.from(input).length === 1 && input >= " " ? input : undefined);
        if (char !== undefined) { query += char; cursor = 0; }
      }
      tui.requestRender();
      return;
    }

    if (mode === "confirm-delete") {
      if (matchesKey(input, Key.enter)) {
        mode = "list";
        void applyDelete();
        return;
      }
      if (matchesKey(input, Key.escape)) { pendingDelete = undefined; mode = confirmReturn; }
      tui.requestRender();
      return;
    }

    if (mode === "preview") {
      if (matchesKey(input, "?")) { helpReturn = "preview"; helpScroll = 0; mode = "help"; }
      else if (matchesKey(input, Key.escape) || matchesKey(input, Key.left)) mode = "list";
      else if (matchesKey(input, Key.up)) previewScroll = Math.max(0, previewScroll - 1);
      else if (matchesKey(input, Key.down)) previewScroll++;
      else if (matchesKey(input, "d")) startDelete(true);
      tui.requestRender();
      return;
    }

    // List mode.
    if (matchesKey(input, "?")) { helpReturn = "list"; helpScroll = 0; mode = "help"; }
    else if (matchesKey(input, Key.escape)) {
      if (query) { query = ""; cursor = 0; }
      else { done({ notes }); return; }
    } else if (matchesKey(input, Key.up)) moveCursor(-1);
    else if (matchesKey(input, Key.down)) moveCursor(1);
    else if (matchesKey(input, Key.right) || matchesKey(input, Key.enter)) {
      const entry = currentEntry();
      if (entry) { previewEntry = entry; previewScroll = 0; mode = "preview"; }
    } else if (matchesKey(input, "/")) {
      if (data.count > 0) searching = true;
    } else if (matchesKey(input, "d")) startDelete(false);
    tui.requestRender();
  }

  return { render, invalidate() {}, handleInput };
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
    const answers = await readAnswers(state.root, state.projectPath, scope);
    lines.push(`${scope === "user" ? "User" : "Project"} answers: ${answers.records.length}`);
    const otherScope = scope === "user" ? "project" : "user";
    const otherAnswers = await readAnswers(state.root, state.projectPath, otherScope);
    lines.push(`${otherScope === "user" ? "User" : "Project"} answers: ${otherAnswers.records.length}`);
  } else {
    lines.push("No records are written while the store is off.");
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function openBrowser(ctx: any, state: any, scope: string) {
  if (!ctx.hasUI || ctx.mode !== "tui" || typeof ctx.ui?.custom !== "function") {
    ctx.ui.notify("pi-questions: The /questions browser requires interactive mode UI.", "warning");
    return;
  }
  const initialData = await loadBrowserData(state, scope);
  const result: any = await ctx.ui.custom((tui: any, theme: any, _keybindings: any, done: (value: any) => void) =>
    createBrowserComponent({
      tui,
      theme,
      done,
      state,
      scope,
      initialData,
      reload: (nextScope: string) => loadBrowserData(state, nextScope),
    }));
  for (const note of result?.notes ?? []) ctx.ui.notify(note, "info");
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
    const state = await resolveStoreState(ctx);

    if (action === "status") {
      await showStatus(ctx, state, scope);
      return;
    }

    if (!requireEnabled(ctx, state)) return;
    if (action === "menu") return openBrowser(ctx, state, scope);
    ctx.ui.notify("Usage: /questions [user] [status]", "info");
  } catch (error) {
    ctx.ui.notify(`pi-questions: ${(error as Error).message}`, "error");
  }
}
