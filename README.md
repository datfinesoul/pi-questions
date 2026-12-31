# pi-questions

[![License scope](https://img.shields.io/badge/license-see_LICENSE-lightgrey.svg)](LICENSE)

A [Pi](https://github.com/earendil-works/pi) extension that provides `ask_user_question` for focused decisions. It supports free-form text, single-select choices, and multi-select choices with a custom answer.

## Installation

### Global installation

```sh
pi install git:github.com/datfinesoul/pi-questions
```

Pi records the package in `~/.pi/agent/settings.json`.

### Project installation

```sh
pi install --local git:github.com/datfinesoul/pi-questions
```

Pi records the package in `.pi/settings.json`. Project packages load only after Pi grants project trust. Run `/reload` or start a new session after installation.

> [!NOTE]
> Pi identifies a package by where it was installed from. Installing pi-questions globally and for a project from the same source is fine: the project installation replaces the global one. Installing it from different locations, such as GitHub globally and a local checkout for a project, loads both copies, and Pi does not reconcile them.

Installation scope and the configuration layer are independent. A global installation still reads the configuration of a trusted project, and a project installation writes only its own project. See [Configuration](#configuration).

<details>
<summary>Install from a local checkout</summary>

Install globally:

```sh
pi install /path/to/pi-questions
```

Install for the current project:

```sh
pi install --local /path/to/pi-questions
```

Try the checkout without changing settings:

```sh
pi --no-extensions --extension ./extensions/questions/index.ts
```

> The former entry point was `pi-questions.ts`. Replace direct extension entries with the package directory. Remove other copies of `ask_user_question` to prevent duplicate registration.

</details>

## Usage

The model calls `ask_user_question` when missing information or a decision materially affects the work. The extension also adds the human `/questions` command and no global shortcut.

Before the call, the model writes one short message with the context for the decision. The message states the facts, the trade-off, and any constraint. The dialog then asks a short question and refers to that message by a named subject, such as a plan name. The question and choices still make sense when the message has scrolled away. Context that must stay visible while the dialog is open belongs in `details`.

The tool has three question types: **Text**, **Single-select**, and **Multi-select**. Their result `mode` values are `text`, `single-select`, and `multi-select`. A **choice question** means single-select or multi-select. The custom text row is not a fourth type.

- **Text:** Type an answer. Press Enter to submit or Esc to cancel. Empty text answers are permitted.
- **Single-select:** Use Up and Down to move the cursor. Press **SPACE** or the option number to select it, and press it again to clear the selection. When an answer is selected, Enter on an option row moves the cursor to Submit. Press Enter again to submit. Selecting another option replaces the first.
- **Multi-select:** Use **SPACE** to select or clear an option, or press 1–9 to select or clear that numbered option. When at least one answer is selected, Enter on an option row moves the cursor to Submit. Press Enter again to submit. Enter on Other opens custom text entry.
- **Feedback and Other:** Both choice types end with a custom text row. Single-select calls it `[Feedback]` and multi-select calls it `[Other]`. The row takes the next number after the last option. Its number or SPACE opens the text editor. The row fills as soon as the editor opens. Enter saves the text. Enter with empty text clears the saved text. After Enter saves text, the cursor moves to Submit. Esc returns to the choices and keeps the saved text. In a single-select question, the extension returns the custom text together with the selected option. Custom text must not be empty.
- **Cancel:** Press Esc to cancel any question type.

Tool arguments:

| Field | Meaning |
| --- | --- |
| `question` | One direct question. |
| `details` | Optional context the user must see while the dialog is open. Longer context belongs in the message before the call. |
| `options` | Optional list of `{ label, value?, description? }` objects. Omit it or use an empty list for text input. |
| `multiSelect` | Set to `true` to permit multiple choices. It has no effect without options. |
| `scope` | Optional answer store scope: `"project"` or `"user"`. Default `"project"`. It has no effect while the answer store is off. |

Option labels, values, and descriptions lose surrounding whitespace. A missing or blank value defaults to its label. Blank labels are omitted. Choice lists always include the custom row, numbered after the last option and shown in square brackets: `[Feedback]` in single-select and `[Other]` in multi-select. If a supplied option has that same name, the row becomes `[Feedback (custom)]` or `[Other (custom)]`. A single-select answer can contain one option and custom text.

Custom text can answer the question or ask for clarification. For clarification, the guidance tells the model to explain and end its turn without repeating or rephrasing the pending decision. After cancellation, the guidance tells the model not to repeat or rephrase the question unless you request it. These instructions depend on model compliance.

## Configuration

The extension records one decision for each project. A global installation still reads the configuration of a trusted project, and a project installation writes only its own project.

| Layer | Location | Notes |
| --- | --- | --- |
| Project | `<project>/.pi/questions.json` | Written at the working directory. Read only after Pi grants project trust. |

The extension creates the file and keeps unknown keys. It does not overwrite a file that is not a valid JSON object. Fix or delete such a file first. While the file is not a valid JSON object, startup setup writes nothing: it shows no startup offers and does not install or update the rule block. A missing file means the project has no decision yet.

| Field | Type | Meaning |
| --- | --- | --- |
| `decisionRule` | `"on"`, `"recover"`, or `"off"` | `"on"` maintains the rule in `AGENTS.md`. `"recover"` also permits one corrective response for an announced question without a tool call. `"off"` stops rule maintenance, retries, and later offers. |
| `answerStore` | `"off"` or `"on"` | `"on"` records question results and enables `question_history`. Missing or invalid values keep the store off. |

Any other value is invalid. The extension reports it with a warning, then offers that field again. An invalid `answerStore` value leaves the store off.

### Accept or decline the rule

The first eligible interactive session asks about each field that the config does not set. It asks **Set up decision questions for this project?** for `decisionRule`. It asks **Turn on the answer store for this project?** for `answerStore`. A set field never appears again. Escape on either offer ends offers for that session and records nothing. The answer-store offer selects No first. The offers arrive before a model turn, so the model does not ask them.

> Adds decision-question guidance to `AGENTS.md`.
>
> Models that follow guidance reliably may not need a retry. For models that miss questions, one retry offers another chance but uses an extra model response when triggered.

- **Yes:** Add the rule block to `AGENTS.md` and record `"on"`. A current block needs no changes or reload.
- **Yes, with one retry:** Add the same rule block and record `"recover"`. Permit one corrective response when the assistant announces a question without a tool call.
- **No:** Record `"off"` and stop later offers. Leave any existing rule block in place.
- **Escape:** Record nothing and write nothing. Offer again at the next eligible session start.
- **No interactive terminal UI, or an untrusted project:** Write nothing and record nothing. Start an interactive session in a trusted project to get the offer.

Existing `"on"` and `"off"` decisions retain their meanings and do not cause a new offer. All three choices leave the question tool registered.

The configuration file is the only record of the decision. A rule block that is already in `AGENTS.md` does not skip the offer. An accept reuses that block and writes no duplicate.

Pi loads context files at session start and on `/reload`. The extension shows a notification after it writes the block. Pi replaces the last chat status line with its own reload message, so the extension also sets a footer hint. The hint stays until the next session start, which means the rule is loaded. Run `/reload` to load the new rule.

### Change the decision

Set `decisionRule` to `"on"`, `"recover"`, or `"off"` to change the mode. Delete the field to offer the three choices again. Run `/reload` after configuration changes.

```json
{
  "decisionRule": "on"
}
```

Delete the file to make the extension offer the rule again.


### Answer store

The answer store is off by default. The startup offer selects No first, so Enter alone leaves the store off. The startup offer can turn it on when `answerStore` is not set. You can also set `answerStore` to `"on"` in `.pi/questions.json` and run `/reload` to enable it. Accepting the startup offer takes effect in that session.

```json
{
  "decisionRule": "on",
  "answerStore": "on"
}
```

The extension records each result without a model turn or a model file edit. It records `answered`, `cancelled`, and `unavailable` outcomes. A store write failure shows a warning and does not change the tool result. The extension records only when the project is trusted. When the store is on, each question dialog shows a store icon and a `[F1]` hint at the bottom left of the footer. The icon is `🏠` for project scope and `👤` for user scope. The project scope is the default. Press F1 to switch the scope before submitting.

The base directory is `$XDG_DATA_HOME/pi-questions` when `XDG_DATA_HOME` is an absolute path. Otherwise it is `~/.local/share/pi-questions`. The project path is the canonical working directory with symlinks resolved. The directory name uses a SHA-256 hash of that path.

```text
pi-questions/
├── projects/
│   └── <project-hash>/
│       ├── answers.jsonl
│       └── curated.jsonl
└── user/
    ├── answers.jsonl
    └── curated.jsonl
```

Each raw record is one JSON object on one line. It contains the schema version, record id, timestamp, session id, scope, canonical project path, status, question, optional details, mode, shown options, and answers. When the model sends the framed context message before the call, the record also stores its plain text as `contextMessage`. The extension captures it at call time from the nearest assistant message on the session branch. Records written before this capture have no `contextMessage`. The `scope` argument writes a result to the project log or the user log.

The extension exposes the read-only `question_history` tool only when the store is on. The tool returns compact summaries by default. It returns full details only for a requested record id. It supports `scope`, `source` (`"curated"` or `"raw"`), `query`, `status`, `limit` from 1 to 20, and `recordId`. The extension does not add the store to the model prompt.

#### Curate and export

Use the human `/questions` command to browse records and manage curated decisions. The model cannot promote, delete, or export records.

| Command | Behavior |
| --- | --- |
| `/questions` | Open the questions browser on the raw records tab. |
| `/questions status` | Show the setting, store directory, project path, and record counts. |
| `/questions raw` | Open the browser on the raw records tab. |
| `/questions curated` | Open the browser on the curated decisions tab. |
| `/questions export [path]` | Export current curated decisions to a Markdown or JSON file. Without a path, the command asks for one. |
| `/questions user ...` | Run the same action for the user scope. |

The browser shows the question in each row. Open a preview to read the answer. The browser lists answered records only. Cancelled and unavailable results stay in the store. A `◆` icon marks a promoted raw record. Press Right arrow or Enter to open a full preview of the selected record. A preview shows the captured context message above the question when the record has one. Press Tab to switch between raw records and curated decisions. Press F1 to switch between project and user answers. Press `c` to toggle curation. It curates an uncurated raw record. It removes the curation from a curated record and keeps the raw record. Press `d` to delete the selected record. Deletion appends a marker to the store. The browser, the history tool, status counts, and exports hide marked records. Deleting a raw record also hides its curated decisions. Deleting a curated decision keeps its raw record. Press `e` to export curated decisions. Press `/` to search the question, details, options, and answers as you type. Press `?` to show all keys. Press Escape to go back, clear the search, or close the browser. The browser stays open after a curation change or a deletion.

A promotion appends a curated record that points to the raw record. The earlier records stay in the file. Removing a curation appends delete markers for the curated records of the raw record. Readers hide those curated records. The raw record stays. Curated queries and exports return current records by default.

A `.json` export path writes an array of curated entries with resolved raw records. Other paths write Markdown. Each export includes the curated id and source record id. Export is the only extension path from the store to a project document. The extension never writes project documents automatically.

The store is not a security boundary and does not redact free text. Do not enter secrets. A path move creates a new project identity. Old records stay under the earlier hash. Malformed JSONL lines are skipped without stopping the command or tool.

#### Clean up deleted records manually

Deletion appends a marker to the file. The marker line has a `deletedRecordId` field. The file keeps the deleted record and the marker. You can compact a file at a command prompt. Stop Pi first. Make a backup copy first. The command removes the marker lines and the records that the markers name:

```sh
jq -c -s '([.[] | select(.deletedRecordId) | .deletedRecordId]) as $dead | .[] | select(.deletedRecordId | not) | select(.id | IN($dead[]) | not)' answers.jsonl > answers.jsonl.compact
mv answers.jsonl.compact answers.jsonl
chmod 600 answers.jsonl
```

Repeat the command for `answers.jsonl` and for `curated.jsonl`, in the project directory and in the `user` directory, for each store that you want to clean. Do not remove only the marker lines. The deleted records then become visible again. If `jq` reports an error, a line is not JSON. The original file stays unchanged. Remove the malformed lines first, or leave the file unchanged.

### The rule block

The rule limits questions to missing information or unresolved decisions that materially affect the work. It tells the model not to ask for confirmation of a clear read-only request. Separate access and approval requirements still apply.

The extension owns only the text between two markers:

```markdown
<!-- pi-questions:decision-rule:start -->
...
<!-- pi-questions:decision-rule:end -->
```

An update replaces that block and leaves other text intact. The extension treats a file as damaged when a marker has no partner, when the markers are in the wrong order, or when a marker appears more than once. It does not change a damaged file. It reports the damaged markers instead. After a package update, the next session replaces an outdated block and shows a notification.

The block lives in `AGENTS.md` in the working directory. Pi loads a context file from its own directory and from each directory below it. A later session that starts in a subdirectory reads another `AGENTS.md` and does not see the rule. Copy the marked block into the subdirectory file to extend the rule there.

## How it works

The extension registers the `ask_user_question` tool and opens a custom component in interactive terminal sessions. RPC, JSON, and print sessions return `unavailable` without opening a dialog. The extension also registers the human `/questions` command. When the answer store is on, the extension activates the read-only `question_history` tool.

On `session_start`, the extension reads the project configuration. It offers the decision-question rule when the project has no decision yet. It then writes the block, records the decision, and shows a notification. When the decision is `"on"` or `"recover"`, it keeps the owned block current. It writes one project configuration file and one marked block in `AGENTS.md`. It starts no background process. The optional retry can cause one additional model request through Pi.

Results contain model-facing text and structured `details`: `status`, `question`, `context`, `mode`, `answers`, and an optional `message`. Status is `answered`, `cancelled`, or `unavailable`. Answers contain a type, label, and value. Listed options also include a one-based index. Choice answers retain option order, followed by custom text. A single-select answer contains at most one listed option, and it can also include custom text.

Model-facing text separates custom replies from listed selections, including results that mix both. The `answered` status means the user submitted input, not necessarily a decision.

With `decisionRule: "recover"`, the extension observes live assistant turns and attempted question calls. At `agent_before_settle`, a pending announcement permits one extension-authored correction and continuation. The correction is not a human answer or authorization. It does not delete or rewrite the assistant response.

Detection requires the complete context frame at the end of assistant text. It ignores fenced examples, blockquotes, user messages, and thinking. It does not detect every informal promise or decide whether the assistant should ask a question. Both guidance and retry depend on model compliance.

The retry budget resets for new user input. A successful question call clears the pending announcement. Cancellation, unavailable UI, and failed attempted calls suppress retries for the remaining interaction. Aborted or failed boundaries, an inactive tool, and non-interactive or untrusted sessions cannot request recovery. If the corrective response still omits the call, the extension warns and stops retrying. Retry state is not restored from historical session messages after reload or tree navigation. The retry requires Pi's actionable `agent_before_settle` boundary, available in Pi 1.7.0.

A shared process-level lock serializes dialogs with other extensions that use `__piSharedUiLock`. An active abort closes the dialog and releases its listener and lock. An aborted queued call waits for earlier dialogs before it returns cancellation. It does not open a dialog.

The extension returns answers to the model through ordinary tool results, which Pi can store in the session. When the answer store is on, the extension also appends the result to the project or user JSONL log. The store keeps raw records and curated pointers, skips malformed lines, and writes curated exports only when a human runs `/questions export`. Do not enter secrets. Cancellation is not an authorization policy. This extension is not a security boundary.

Choice rendering caches by terminal width. Keys 1–9 reach the first nine rows only. Up and Down stop at the first and last rows. Large choice lists have no explicit scrolling or filtering. The extension collects one question per call. Prompt guidance does not enforce question count, the context message, or recommendation order. The optional retry only detects the specific unmatched-frame case.

### Attribution

This module adapts `extensions/ask-user-question.ts` from [amosblomqvist/pi-config](https://github.com/amosblomqvist/pi-config), by [amosblomqvist](https://github.com/amosblomqvist). The initial local import did not record its upstream commit. The [upstream README](https://github.com/amosblomqvist/pi-config/blob/f82da563ab05d66729492d64c7ed4e96db3663f3/README.md) explicitly invites users to copy individual extensions, including this file.

The upstream repository had no license file or declared SPDX license when checked on 2026-11-06. This module preserves attribution and that copying invitation. It does not claim that upstream code uses MIT. [LICENSE](LICENSE) applies MIT only to original contributions by Philip Hadviger.

This license scope is an explicit exception to the ACP module standard. The initial CI version gate also accepts a missing base manifest because adoption adds the first `package.json`. Later comparisons require a higher version as usual.

## Development

The package needs no runtime dependencies beyond the Pi host. It has no build step. Runtime helpers use `.ts` files so `/reload` can refresh imported logic. Node.js imports these helpers directly in unit tests. Tests and package checks work with npm or pnpm:

```sh
npm test
npm run pack:check
```

Use `pnpm test` and `pnpm run pack:check` with pnpm. The deterministic tests use dependency-free host doubles and Node.js type stripping. Set `PI_CODING_AGENT_ENTRY` to an installed Pi `dist/index.js` to enable tests with real host modules. Without that variable, installed-Pi tests and real-component preview tests report skips. Lightweight unit tests remain dependency-free.

`npm run preview` requires `PI_CODING_AGENT_ENTRY` and renders all six samples with the installed Pi UI components. Each invocation loads current working-tree code, so preview generation needs no `/reload`. Missing Pi setup stops generation. For live terminal checks, run `/reload` after the final extension edits. See [Preview dialogs](CONTRIBUTING.md#preview-dialogs) for commands and PR requirements.

Manual checks remain necessary. Run `/reload`, then test the startup offer, text, both choice modes, custom text, one option with custom text, cancellation, terminal resizing, and focus with your terminal and theme. Check all three startup choices and Escape in a disposable project. Test the optional retry with an unmatched question announcement and verify that a second omission produces a warning, not another retry. Check regular and fullscreen modes. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT for original contributions](LICENSE) © Philip Hadviger. Upstream-derived code retains the attribution and permission scope described above.
