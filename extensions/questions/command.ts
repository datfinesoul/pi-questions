import { resolve } from "node:path";
import { Key, matchesKey, isKeyRelease, decodeKittyPrintable, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  deleteRecord,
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
  unpromoteRecord,
  writeExport,
} from "../../src/answer-store.ts";

// One-screen browser for the answer store. List, preview, search, delete
// confirmation, and help are modes of a single custom component so navigation
// never leaves the store: actions are single keys, previews stay in place,
// and promoting several records needs no reopening.

type BrowserTab = "raw" | "curated";
type BrowserMode = "list" | "preview" | "confirm-promote" | "confirm-uncurate" | "confirm-delete" | "help";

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
  const current = curated.records;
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
  "Tab switches between Raw and Curated.",
  "→ or Enter opens the preview. ← or Esc returns.",
  "c toggles curation: it curates an uncurated raw record, or removes the curation from a curated one.",
  "d deletes the selected record with a store marker. Readers hide it.",
  "e exports curated decisions (curated tab and its preview).",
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
  initialTab: BrowserTab;
  initialData: BrowserData;
  reload: (scope: string) => Promise<BrowserData>;
}) {
  const { tui, theme, done, state, reload } = options;
  let currentScope = options.scope;
  let data = options.initialData;
  let tab: BrowserTab = options.initialTab;
  let mode: BrowserMode = "list";
  let searching = false;
  let query = "";
  let statusLine = "";
  let busy = false;
  const cursors: Record<BrowserTab, number> = { raw: 0, curated: 0 };
  let listScroll = 0;
  let previewScroll = 0;
  let previewEntry: any;
  let helpScroll = 0;
  let helpReturn: BrowserMode = "list";
  let confirmReturn: BrowserMode = "list";
  let pendingRaw: any;
  let pendingUncurate: { tab: BrowserTab; entry: any } | undefined;
  let pendingDelete: { tab: BrowserTab; entry: any } | undefined;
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
      ? theme.fg("dim", `[${shortId(entry.curated.id)}] `)
      : which === "raw" && data.promoted.has(raw.id) ? theme.fg("accent", "◆ ") : "";
    const question = theme.fg(focused ? "text" : "muted", shortText(raw.question, 88));
    return truncateToWidth(`${pointer}${date} ${marker}${question}`, width);
  }

  function renderList(width: number, which: BrowserTab, cursor: number, scroll: number): { out: string[]; scroll: number } {
    const entries = visibleFor(which);
    if (entries.length === 0) {
      const text = query
        ? ` No records match "${query}".`
        : which === "raw" ? ` No ${currentScope} answers recorded yet.` : ` No current curated ${currentScope} decisions yet.`;
      return { out: [theme.fg("dim", text)], scroll: 0 };
    }
    const rows = entries.map((entry: any, index: number) => listRow(entry, index === cursor, which, width));
    return viewport(rows, cursor, scroll, maxView());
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
    lines.push(rule());

    let title: string;
    if (mode === "help") title = ` Questions — ${currentScope} · help`;
    else if (mode === "confirm-delete") title = " Delete record?";
    else if (mode === "confirm-promote") title = " Promote to curated?";
    else if (mode === "confirm-uncurate") title = " Remove curation?";
    else if (mode === "preview" && previewEntry) title = ` Preview — ${tab} · ${String(previewEntry.raw?.timestamp ?? "").slice(0, 16).replace("T", " ")}`;
    else title = ` Questions — ${tab === "raw" ? "Raw" : "Curated"} · ${currentScope} · ${data.rawCount} raw · ${data.curatedCount} curated${data.invalid ? ` · ${data.invalid} malformed skipped` : ""}${query ? ` · filter "${shortText(query, 24)}"` : ""}`;
    if (mode === "preview" && previewEntry) {
      // Date stays in the top row on the left. The short id sits muted at
      // the right edge. Full ids and other metadata are not shown.
      const rightPlain = shortId(tab === "curated" ? previewEntry.curated?.id : previewEntry.raw?.id);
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
    } else if (mode === "confirm-uncurate" && pendingUncurate) {
      const entry = pendingUncurate.entry;
      for (const line of wrapTextWithAnsi(entry.raw.question || "", Math.max(1, width - 1))) lines.push(truncateToWidth(theme.fg("muted", ` ${line}`), width));
      lines.push(theme.fg("muted", ` ${answerLines(entry.raw).join("; ")}`));
      lines.push(theme.fg("muted", " The raw record stays. Readers hide the curated decision."));
    } else if (mode === "confirm-delete" && pendingDelete) {
      const entry = pendingDelete.entry;
      const label = pendingDelete.tab === "raw" ? `Delete question ${entry.raw.id}?` : `Delete curated decision ${entry.curated.id}?`;
      lines.push(truncateToWidth(` ${label}`, width));
      lines.push("");
      for (const line of wrapTextWithAnsi(entry.raw.question || "", Math.max(1, width - 1))) lines.push(truncateToWidth(` ${line}`, width));
      lines.push(theme.fg("dim", ` ${answerLines(entry.raw).join("; ")}`));
      if (pendingDelete.tab === "raw" && data.promoted.has(entry.raw.id)) {
        lines.push(theme.fg("dim", " Its curated decisions are hidden too."));
      }
      lines.push(theme.fg("dim", " The store keeps a delete marker. History files stay intact."));
    } else {
      const cursor = clampCursor(tab);
      const view = renderList(width, tab, cursor, listScroll);
      listScroll = view.scroll;
      lines.push(...view.out);
    }

    lines.push("");
    if (statusLine) lines.push(truncateToWidth(theme.fg("success", ` ${statusLine}`), width));

    const switchHint = tab === "raw" ? "Tab curated" : "Tab raw";
    // The c hint names the toggle's effect on the selected record.
    const selectedEntry = mode === "preview" ? previewEntry : currentEntry();
    const selectedCurated = tab === "curated" || Boolean(selectedEntry?.raw?.id && data.promoted.has(selectedEntry.raw.id));
    const curateHint = selectedCurated ? "c un-curate" : "c curate";
    const scopeIcon = currentScope === "user" ? "👤" : "🏠";
    // Like the ask dialogs, the scope icon and [F1] hint lead the footer on
    // screens where F1 switches scope (list and search).
    const scopePrefix = mode === "list"
      ? `${theme.fg(currentScope === "user" ? "warning" : "accent", theme.bold(scopeIcon))}${theme.fg("dim", "[F1]")} `
      : "";
    let footer: string;
    if (mode === "help") footer = footerFor(["↑↓ scroll · ? / Esc back", "↑↓ · ? / Esc back"], width);
    else if (mode === "confirm-delete") footer = footerFor(["Enter delete · Esc back", "Enter · Esc back"], width);
    else if (mode === "confirm-promote") footer = footerFor(["Enter promote · Esc back", "Enter · Esc back"], width);
    else if (mode === "confirm-uncurate") footer = footerFor(["Enter remove curation · Esc back", "Enter · Esc back"], width, "", true);
    else if (mode === "preview") footer = footerFor(tab === "curated"
      ? ["↑↓ scroll · c un-curate · d delete · e export · ← back · Esc back", "↑↓ scroll · ← / Esc back"]
      : [`↑↓ scroll · ${curateHint} · d delete · ← back · Esc back`, "↑↓ scroll · ← back · Esc back"], width);
    else if (searching) footer = footerFor(["Type to filter · Tab switch tab · Enter keep · Esc clear · ↑↓ move", "Enter keep · Esc clear"], width, scopePrefix);
    else footer = footerFor([
      `↑↓ move · ${switchHint} · → preview · ${curateHint} · d delete · / search · ? help · Esc close`,
      `↑↓ move · ${switchHint} · → preview · ? help · Esc close`,
      "Tab switch · → preview · Esc close",
      "Esc close",
    ], width, scopePrefix);
    lines.push(footer);
    lines.push(rule());
    return lines;
  }

  async function applyPromote() {
    busy = true;
    try {
      const promoted = await promoteRecord({
        root: state.root,
        projectPath: state.projectPath,
        scope: normalizeScope(currentScope),
        sourceRecordId: pendingRaw.id,
      });
      const note = `Promoted ${pendingRaw.id} as curated decision ${promoted.record.id}.`;
      notes.push(note);
      statusLine = note;
      data = await reload(currentScope);
    } catch (error) {
      statusLine = `pi-questions: ${(error as Error).message}`;
    } finally {
      busy = false;
    }
    tui.requestRender();
  }

  // c is the one curation toggle: it opens the promote confirmation for an
  // uncurated raw record and the remove-curation confirmation otherwise.
  function startToggleCuration(fromPreview: boolean) {
    const entry = fromPreview ? previewEntry : currentEntry();
    if (!entry) return;
    confirmReturn = fromPreview ? "preview" : "list";
    if (tab === "curated" || data.promoted.has(entry.raw.id)) {
      pendingUncurate = { tab, entry };
      mode = "confirm-uncurate";
    } else {
      pendingRaw = entry.raw;
      mode = "confirm-promote";
    }
  }

  async function applyUncurate() {
    if (!pendingUncurate) return;
    busy = true;
    try {
      let note: string;
      if (pendingUncurate.tab === "raw") {
        await unpromoteRecord({
          root: state.root,
          projectPath: state.projectPath,
          scope: normalizeScope(currentScope),
          sourceRecordId: pendingUncurate.entry.raw.id,
        });
        note = `Removed curation from question ${pendingUncurate.entry.raw.id}.`;
      } else {
        await deleteRecord({
          root: state.root,
          projectPath: state.projectPath,
          scope: normalizeScope(currentScope),
          source: "curated",
          recordId: pendingUncurate.entry.curated.id,
        });
        note = `Removed curated decision ${pendingUncurate.entry.curated.id} for question ${pendingUncurate.entry.raw.id}.`;
      }
      notes.push(note);
      statusLine = note;
      data = await reload(currentScope);
    } catch (error) {
      statusLine = `pi-questions: ${(error as Error).message}`;
    } finally {
      busy = false;
      pendingUncurate = undefined;
    }
    tui.requestRender();
  }

  async function applyDelete() {
    if (!pendingDelete) return;
    busy = true;
    try {
      const result = await deleteRecord({
        root: state.root,
        projectPath: state.projectPath,
        scope: normalizeScope(currentScope),
        source: pendingDelete.tab,
        recordId: pendingDelete.tab === "raw" ? pendingDelete.entry.raw.id : pendingDelete.entry.curated.id,
      });
      const note = pendingDelete.tab === "raw"
        ? `Deleted question ${pendingDelete.entry.raw.id}.`
        : `Deleted curated decision ${pendingDelete.entry.curated.id}.`;
      notes.push(note);
      statusLine = note;
      void result;
      data = await reload(currentScope);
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
    pendingDelete = { tab, entry };
    confirmReturn = fromPreview ? "preview" : "list";
    mode = "confirm-delete";
  }

  function startExport(fromPreview: boolean) {
    void fromPreview;
    if (tab !== "curated") { statusLine = "Export uses curated decisions. Switch with Tab."; return; }
    done({ export: true, notes, scope: currentScope });
  }

  // F1 mirrors the ask dialog scope switch: same component, other store.
  async function switchScope() {
    busy = true;
    try {
      const other = currentScope === "user" ? "project" : "user";
      data = await reload(other);
      currentScope = other;
      cursors.raw = 0;
      cursors.curated = 0;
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

  function handleActionKey(dataKey: string, fromPreview: boolean): boolean {
    if (matchesKey(dataKey, "c")) { startToggleCuration(fromPreview); return true; }
    if (matchesKey(dataKey, "d")) { startDelete(fromPreview); return true; }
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

    if (mode === "list" && matchesKey(input, Key.f1)) { void switchScope(); return; }

    if (searching && mode === "list") {
      if (matchesKey(input, Key.escape)) { searching = false; query = ""; cursors[tab] = 0; }
      else if (matchesKey(input, Key.enter)) searching = false;
      // Tab switches Raw/Curated and keeps searching: the query is live,
      // so it filters the other tab's records immediately.
      else if (matchesKey(input, Key.tab)) { tab = tab === "raw" ? "curated" : "raw"; cursors[tab] = 0; listScroll = 0; }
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

    if (mode === "confirm-uncurate") {
      if (matchesKey(input, Key.enter)) {
        mode = confirmReturn;
        void applyUncurate();
        return;
      }
      if (matchesKey(input, Key.escape)) { pendingUncurate = undefined; mode = confirmReturn; }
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
    lines.push(`${scope === "user" ? "User" : "Project"} raw records: ${raw.records.length}`);
    lines.push(`${scope === "user" ? "User" : "Project"} current curated records: ${curated.records.length}`);
    const otherScope = scope === "user" ? "project" : "user";
    const otherRaw = await readRawRecords(state.root, state.projectPath, otherScope);
    const otherCurated = await readCuratedRecords(state.root, state.projectPath, otherScope);
    lines.push(`${otherScope === "user" ? "User" : "Project"} raw records: ${otherRaw.records.length}`);
    lines.push(`${otherScope === "user" ? "User" : "Project"} current curated records: ${otherCurated.records.length}`);
  } else {
    lines.push("No records are written while the store is off.");
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function exportDecisions(ctx: any, state: any, scope: string, pathArg: string) {
  const curated = await readCuratedRecords(state.root, state.projectPath, scope);
  if (curated.records.length === 0) {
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
      reload: (nextScope: string) => loadBrowserData(state, nextScope),
    }));
  for (const note of result?.notes ?? []) ctx.ui.notify(note, "info");
  if (result?.export) await exportDecisions(ctx, state, result.scope ?? scope, "");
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
