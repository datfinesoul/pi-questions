import { resolve } from "node:path";
import { Key, matchesKey, isKeyRelease, decodeKittyPrintable, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  answerText,
  currentCuratedRecords,
  exportCurated,
  matchesQuery,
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

// One-screen browser for the answer store. List, preview, search, correction
// targeting, and help are modes of a single custom component so navigation
// never leaves the store: actions are single keys, previews stay in place,
// and promoting several records needs no reopening.

type BrowserTab = "raw" | "curated";
type BrowserMode = "list" | "preview" | "correct" | "confirm-promote" | "help";

interface BrowserData {
  rawEntries: any[];
  curatedEntries: any[];
  promoted: Set<string>;
  rawCount: number;
  curatedCount: number;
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
  const raw = await readRawRecords(state.root, state.projectPath, scope);
  const curated = await readCuratedRecords(state.root, state.projectPath, scope);
  const current = currentCuratedRecords(curated.records);
  // The browser lists answered records only. Cancelled and unavailable
  // results stay in the store for question_history and /questions status.
  const answeredRaw = raw.records.filter((record: any) => record.status === "answered");
  const resolved = resolveCurated(current, raw.records).filter((entry: any) => entry.raw.status === "answered");
  return {
    rawEntries: sortNewest(answeredRaw).map((record: any) => ({ raw: record })),
    curatedEntries: sortNewest(resolved.map((entry: any) => ({ curated: entry.curated, raw: entry.raw, timestamp: entry.curated.timestamp }))),
    promoted: new Set(current.map((record: any) => record.sourceRecordId).filter((value: any) => typeof value === "string")),
    rawCount: answeredRaw.length,
    curatedCount: resolved.length,
    invalid: raw.invalid + curated.invalid,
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
  section("Question", raw.question || "(no question)");
  if (raw.details !== undefined && raw.details !== "") {
    lines.push("");
    section("Details", String(raw.details));
  }
  if (Array.isArray(raw.options) && raw.options.length) {
    lines.push("");
    add(theme.fg("accent", theme.bold("Options shown")));
    raw.options.forEach((option: any, index: number) => {
      const value = option.value && option.value !== option.label ? theme.fg("dim", ` = ${option.value}`) : "";
      add(truncateToWidth(`  ${index + 1}. ${option.label}${value}`, width));
      if (option.description) {
        for (const line of wrapTextWithAnsi(option.description, Math.max(1, width - 5))) add(truncateToWidth(`     ${theme.fg("muted", line)}`, width));
      }
    });
  }
  lines.push("");
  add(theme.fg("accent", theme.bold("Answers")));
  for (const line of answerLines(raw)) {
    const chunks = wrapTextWithAnsi(line, Math.max(1, width - 4));
    chunks.forEach((wrapped, index) => {
      const marker = index === 0 ? theme.fg("success", "✓") : " ";
      add(truncateToWidth(`  ${marker} ${wrapped}`, width));
    });
  }
  lines.push("");
  const curated = entry.curated;
  add(theme.fg("dim", `  id: ${raw.id}`));
  if (curated) {
    add(theme.fg("dim", `  curated: ${curated.id}${curated.corrects ? ` · corrects: ${curated.corrects}` : ""}`));
  }
  add(theme.fg("dim", `  ${raw.timestamp} · ${raw.mode}${raw.scope ? ` · ${raw.scope}` : ""}`));
  return lines;
}

const HELP_LINES = [
  "↑↓ move between records (wraps at the ends).",
  "Tab switches between Raw and Curated.",
  "→ or Enter opens the preview. ← or Esc returns.",
  "p promotes the selected raw record to a curated decision.",
  "c corrects a curated decision with the selected raw record.",
  "e exports curated decisions (curated tab and its preview).",
  "/ searches the question, details, options, and answers.",
  "Esc clears the search first, then closes the browser.",
];

function createBrowserComponent(options: {
  tui: any;
  theme: any;
  done: (value: any) => void;
  state: any;
  scope: string;
  initialTab: BrowserTab;
  initialData: BrowserData;
  reload: () => Promise<BrowserData>;
}) {
  const { tui, theme, done, state, scope, reload } = options;
  let data = options.initialData;
  let tab: BrowserTab = options.initialTab;
  let mode: BrowserMode = "list";
  let searching = false;
  let query = "";
  let statusLine = "";
  let busy = false;
  const cursors: Record<BrowserTab, number> = { raw: 0, curated: 0 };
  let correctCursor = 0;
  let listScroll = 0;
  let previewScroll = 0;
  let previewEntry: any;
  let correctScroll = 0;
  let helpScroll = 0;
  let helpReturn: BrowserMode = "list";
  let confirmReturn: BrowserMode = "list";
  let pendingRaw: any;
  const notes: string[] = [];

  const entriesFor = (which: BrowserTab) => (which === "raw" ? data.rawEntries : data.curatedEntries);
  const visibleFor = (which: BrowserTab) => {
    const entries = entriesFor(which);
    return query ? entries.filter((entry: any) => matchesQuery(entry.raw, query)) : entries;
  };
  const clampCursor = (which: BrowserTab) => {
    const length = visibleFor(which).length;
    cursors[which] = length === 0 ? 0 : Math.min(Math.max(0, cursors[which]), length - 1);
    return cursors[which];
  };
  const currentEntry = () => visibleFor(tab)[clampCursor(tab)];

  function moveCursor(which: BrowserTab, delta: number) {
    const length = visibleFor(which).length;
    if (length === 0) return;
    cursors[which] = ((clampCursor(which) + delta) % length + length) % length;
  }

  function viewport(rows: string[], cursorRow: number, scroll: number, maxView: number): { out: string[]; scroll: number } {
    const clipped = rows.length > maxView;
    const view = clipped ? Math.max(1, maxView - 2) : maxView;
    let start = Math.min(Math.max(0, scroll), Math.max(0, rows.length - view));
    if (cursorRow >= 0) {
      if (cursorRow < start) start = cursorRow;
      else if (cursorRow >= start + view) start = Math.min(cursorRow, Math.max(0, rows.length - view));
    }
    const out = rows.slice(start, start + view);
    if (clipped) {
      if (start > 0) out.unshift(theme.fg("dim", `  ↑ ${start} more`));
      const below = rows.length - (start + view);
      if (below > 0) out.push(theme.fg("dim", `  ↓ ${below} more`));
    }
    return { out, scroll: start };
  }

  function maxView(): number {
    let rows = 24;
    try { rows = Number(tui.terminal?.rows) || 24; } catch { rows = 24; }
    return Math.max(1, rows - 9);
  }

  function listRow(entry: any, focused: boolean, which: BrowserTab, width: number): string {
    const raw = entry.raw;
    const pointer = focused ? theme.fg("accent", "> ") : "  ";
    const date = String(raw.timestamp ?? "").slice(0, 10);
    const marker = which === "curated" && entry.curated
      ? theme.fg("dim", `[${shortId(entry.curated.id)}${entry.curated.corrects ? " ↩" : ""}] `)
      : which === "raw" && data.promoted.has(raw.id) ? theme.fg("accent", "◆ ") : "";
    const question = theme.fg(focused ? "text" : "muted", shortText(raw.question, 56));
    const answer = answerText(raw);
    const suffix = answer ? theme.fg("dim", ` → ${shortText(answer, 40)}`) : "";
    return truncateToWidth(`${pointer}${date} ${marker}${question}${suffix}`, width);
  }

  function renderList(width: number, which: BrowserTab, cursor: number, scroll: number): { out: string[]; scroll: number } {
    const entries = visibleFor(which);
    if (entries.length === 0) {
      const text = query
        ? ` No records match "${query}".`
        : which === "raw" ? ` No ${scope} answers recorded yet.` : ` No current curated ${scope} decisions yet.`;
      return { out: [theme.fg("dim", text)], scroll: 0 };
    }
    const rows = entries.map((entry: any, index: number) => listRow(entry, index === cursor, which, width));
    return viewport(rows, cursor, scroll, maxView());
  }

  function footerFor(candidates: string[], width: number): string {
    const footer = candidates.find((text) => visibleWidth(text) + 1 <= width) ?? "Esc close";
    return truncateToWidth(theme.fg("dim", ` ${footer}`), width);
  }

  function render(width: number): string[] {
    const lines: string[] = [];
    const rule = () => truncateToWidth(theme.fg("accent", "─".repeat(width)), width);
    lines.push(rule());

    let title: string;
    if (mode === "help") title = ` Questions — ${scope} · help`;
    else if (mode === "correct") title = ` Correct a curated decision — ${scope}`;
    else if (mode === "confirm-promote") title = " Promote to curated?";
    else if (mode === "preview" && previewEntry) title = ` Preview — ${tab} · ${shortId(tab === "curated" ? previewEntry.curated?.id : previewEntry.raw?.id)}`;
    else title = ` Questions — ${tab === "raw" ? "Raw" : "Curated"} · ${scope} · ${data.rawCount} raw · ${data.curatedCount} curated${data.invalid ? ` · ${data.invalid} malformed skipped` : ""}${query ? ` · filter "${shortText(query, 24)}"` : ""}`;
    lines.push(truncateToWidth(theme.fg("accent", theme.bold(title)), width));
    lines.push("");

    if (searching || (query && mode === "list")) {
      lines.push(theme.fg("accent", ` Search: ${query}`));
    }

    if (mode === "help") {
      const rows = HELP_LINES.map((line) => truncateToWidth(` ${line}`, width));
      const view = viewport(rows, -1, helpScroll, maxView());
      helpScroll = view.scroll;
      lines.push(...view.out);
    } else if (mode === "preview" && previewEntry) {
      const rows = previewLines(previewEntry, width, theme);
      const view = viewport(rows, -1, previewScroll, maxView());
      previewScroll = view.scroll;
      lines.push(...view.out);
    } else if (mode === "confirm-promote" && pendingRaw) {
      lines.push(truncateToWidth(` Promote raw record ${pendingRaw.id} to a curated decision?`, width));
      lines.push("");
      for (const line of wrapTextWithAnsi(pendingRaw.question || "", Math.max(1, width - 1))) lines.push(truncateToWidth(` ${line}`, width));
      lines.push(theme.fg("dim", ` ${answerLines(pendingRaw).join("; ")}`));
    } else if (mode === "correct") {
      lines.push(theme.fg("muted", truncateToWidth(` Correct with: ${shortText(pendingRaw?.question, 56)}`, width)));
      lines.push(theme.fg("dim", " Choose the curated decision to correct:"));
      const entries = data.curatedEntries;
      correctCursor = entries.length === 0 ? 0 : Math.min(Math.max(0, correctCursor), entries.length - 1);
      const rows = entries.map((entry: any, index: number) => listRow(entry, index === correctCursor, "curated", width));
      const view = viewport(rows, correctCursor, correctScroll, maxView());
      correctScroll = view.scroll;
      lines.push(...view.out);
    } else {
      const cursor = clampCursor(tab);
      const view = renderList(width, tab, cursor, listScroll);
      listScroll = view.scroll;
      lines.push(...view.out);
    }

    lines.push("");
    if (statusLine) lines.push(truncateToWidth(theme.fg("success", ` ${statusLine}`), width));

    const switchHint = tab === "raw" ? "Tab curated" : "Tab raw";
    let footer: string;
    if (mode === "help") footer = footerFor(["↑↓ scroll · ? / Esc back", "↑↓ · ? / Esc back"], width);
    else if (mode === "correct") footer = footerFor(["↑↓ choose · Enter correct · Esc back", "Enter correct · Esc back"], width);
    else if (mode === "confirm-promote") footer = footerFor(["Enter promote · Esc back", "Enter · Esc back"], width);
    else if (mode === "preview") footer = footerFor(tab === "curated"
      ? ["↑↓ scroll · e export · ← back · Esc back", "↑↓ scroll · ← / Esc back"]
      : ["↑↓ scroll · p promote · c correct · ← back · Esc back", "↑↓ scroll · ← back · Esc back"], width);
    else if (searching) footer = footerFor(["Type to filter · Enter keep · Esc clear · ↑↓ move", "Enter keep · Esc clear"], width);
    else footer = footerFor([
      `↑↓ move · ${switchHint} · → preview · p promote · c correct · / search · ? help · Esc close`,
      `↑↓ move · ${switchHint} · → preview · ? help · Esc close`,
      "Tab switch · → preview · Esc close",
      "Esc close",
    ], width);
    lines.push(footer);
    lines.push(rule());
    return lines;
  }

  async function applyPromote(corrects?: string) {
    busy = true;
    try {
      const promoted = await promoteRecord({
        root: state.root,
        projectPath: state.projectPath,
        scope: normalizeScope(scope),
        sourceRecordId: pendingRaw.id,
        ...(corrects ? { corrects } : {}),
      });
      const note = corrects
        ? `Promoted ${pendingRaw.id} as a correction of ${corrects}. New curated decision: ${promoted.record.id}.`
        : `Promoted ${pendingRaw.id} as curated decision ${promoted.record.id}.`;
      notes.push(note);
      statusLine = note;
      data = await reload();
    } catch (error) {
      statusLine = `pi-questions: ${(error as Error).message}`;
    } finally {
      busy = false;
    }
    tui.requestRender();
  }

  function startPromote(fromPreview: boolean) {
    const entry = fromPreview ? previewEntry : currentEntry();
    if (!entry) return;
    if (tab === "curated") { statusLine = "Promote applies to raw records. Switch with Tab."; return; }
    pendingRaw = entry.raw;
    confirmReturn = fromPreview ? "preview" : "list";
    mode = "confirm-promote";
  }

  function startCorrect(fromPreview: boolean) {
    const entry = fromPreview ? previewEntry : currentEntry();
    if (!entry) return;
    if (tab === "curated") { statusLine = "Correct applies to raw records. Switch with Tab."; return; }
    if (data.curatedEntries.length === 0) { statusLine = "No curated decisions exist yet. Press p to promote first."; return; }
    pendingRaw = entry.raw;
    correctCursor = 0;
    correctScroll = 0;
    mode = "correct";
  }

  function startExport(fromPreview: boolean) {
    void fromPreview;
    if (tab !== "curated") { statusLine = "Export uses curated decisions. Switch with Tab."; return; }
    done({ export: true, notes });
  }

  function handleActionKey(dataKey: string, fromPreview: boolean): boolean {
    if (matchesKey(dataKey, "p")) { startPromote(fromPreview); return true; }
    if (matchesKey(dataKey, "c")) { startCorrect(fromPreview); return true; }
    if (matchesKey(dataKey, "e")) { startExport(fromPreview); return true; }
    return false;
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

    if (searching && mode === "list") {
      if (matchesKey(input, Key.escape)) { searching = false; query = ""; cursors[tab] = 0; }
      else if (matchesKey(input, Key.enter) || matchesKey(input, Key.tab)) searching = false;
      else if (matchesKey(input, Key.backspace)) { query = query.slice(0, -1); cursors[tab] = 0; }
      else if (matchesKey(input, Key.up)) moveCursor(tab, -1);
      else if (matchesKey(input, Key.down)) moveCursor(tab, 1);
      else {
        const char = decodeKittyPrintable(input) ?? (Array.from(input).length === 1 && input >= " " ? input : undefined);
        if (char !== undefined) { query += char; cursors[tab] = 0; }
      }
      tui.requestRender();
      return;
    }

    if (mode === "confirm-promote") {
      if (matchesKey(input, Key.enter)) {
        mode = confirmReturn;
        void applyPromote();
        return;
      }
      if (matchesKey(input, Key.escape)) mode = confirmReturn;
      tui.requestRender();
      return;
    }

    if (mode === "correct") {
      if (matchesKey(input, Key.escape)) mode = "list";
      else if (matchesKey(input, Key.up)) {
        const length = data.curatedEntries.length;
        if (length) correctCursor = (correctCursor - 1 + length) % length;
      } else if (matchesKey(input, Key.down)) {
        const length = data.curatedEntries.length;
        if (length) correctCursor = (correctCursor + 1) % length;
      } else if (matchesKey(input, Key.enter)) {
        const target = data.curatedEntries[correctCursor];
        if (target) {
          mode = "list";
          void applyPromote(target.curated.id);
          return;
        }
      }
      tui.requestRender();
      return;
    }

    if (mode === "preview") {
      if (matchesKey(input, "?")) { helpReturn = "preview"; helpScroll = 0; mode = "help"; }
      else if (matchesKey(input, Key.escape) || matchesKey(input, Key.left)) mode = "list";
      else if (matchesKey(input, Key.tab)) { tab = tab === "raw" ? "curated" : "raw"; mode = "list"; }
      else if (matchesKey(input, Key.up)) previewScroll = Math.max(0, previewScroll - 1);
      else if (matchesKey(input, Key.down)) previewScroll++;
      else handleActionKey(input, true);
      tui.requestRender();
      return;
    }

    // List mode.
    if (matchesKey(input, "?")) { helpReturn = "list"; helpScroll = 0; mode = "help"; }
    else if (matchesKey(input, Key.escape)) {
      if (query) { query = ""; cursors[tab] = 0; }
      else { done({ export: false, notes }); return; }
    } else if (matchesKey(input, Key.up)) moveCursor(tab, -1);
    else if (matchesKey(input, Key.down)) moveCursor(tab, 1);
    else if (matchesKey(input, Key.tab)) { tab = tab === "raw" ? "curated" : "raw"; searching = false; }
    else if (matchesKey(input, Key.right) || matchesKey(input, Key.enter)) {
      const entry = currentEntry();
      if (entry) { previewEntry = entry; previewScroll = 0; mode = "preview"; }
    } else if (matchesKey(input, "/")) {
      if (data.rawCount + data.curatedCount > 0) searching = true;
    } else handleActionKey(input, false);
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

async function openBrowser(ctx: any, state: any, scope: string, initialTab: BrowserTab) {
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
      initialTab,
      initialData,
      reload: () => loadBrowserData(state, scope),
    }));
  for (const note of result?.notes ?? []) ctx.ui.notify(note, "info");
  if (result?.export) await exportDecisions(ctx, state, scope, "");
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

    if (!requireEnabled(ctx, state)) return;
    if (action === "menu" || action === "raw") return openBrowser(ctx, state, scope, "raw");
    if (action === "curated") return openBrowser(ctx, state, scope, "curated");
    if (action === "export") return exportDecisions(ctx, state, scope, rest);
    ctx.ui.notify("Usage: /questions [user] [status|raw|curated|export [path]]", "info");
  } catch (error) {
    ctx.ui.notify(`pi-questions: ${(error as Error).message}`, "error");
  }
}
