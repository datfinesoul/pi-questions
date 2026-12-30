# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0] - 2026-12-29

### Added

- Add an opt-in answer store under the user data directory. It records answered, cancelled, and unavailable question results in append-only JSONL logs for project and user scopes.
- Add the read-only `question_history` model tool for compact summaries, filtered queries, and full record lookup.
- Add the human `/questions` command for status, raw and curated browsing, promotion, deletion, and Markdown or JSON export.
- Add the optional `scope` argument to `ask_user_question` to record a result in the project or user store. Show a project or user store icon and an F1 hint in the dialog footer while the store is on. Press F1 in the dialog to switch scope before submitting.

### Changed

- Replace the nested `/questions` menus with one browser. Tab switches between raw records and curated decisions. Right arrow and Enter open a preview with the full question and answer. The key `c` toggles curation. The keys `d` and `e` delete and export. Deletion appends a marker that hides the record in the browser, history, status counts, and exports. The `/` key searches records as you type. The browser lists answered records only. A `◆` icon marks an already promoted raw record. F1 switches between project and user answers. New records capture the framed context message text plainly. Previews show it above the question when present. Startup offers ask about each unset config field only. The answer-store offer can turn the store on in the startup session.

### Fixed

- Keep `/questions` browser lines within the terminal width. Long answers, search text, and narrow layouts no longer overflow the TUI.
- Return to the curated list after removing curation from a curated preview. The browser no longer keeps a removed decision in the preview.
- Treat reversed or duplicated decision-rule markers as damaged. The extension now leaves such a file unchanged and reports the damaged markers.
- Refuse to overwrite a configuration file that is not a valid JSON object. The extension keeps the file unchanged so the user can fix or delete it.
- Do not offer startup setup or install the rule block while the configuration file is not a valid JSON object. Startup setup now writes nothing in that state.
- Switch the answer store scope with F1 while editing custom answer text in a choice dialog. The footer hint now works in the editor as well.

## [0.9.0] - 2026-12-03

### Added

- Offer one optional retry when the assistant announces a question but does not call the question tool. Existing accepted and declined decisions keep their behavior.
- Include the startup offer in generated previews and require all four current samples in pull request descriptions.
- Render development previews with real installed-Pi components, including text-editor borders. Require `PI_CODING_AGENT_ENTRY` and report missing setup instead of using substitutes. Load current source in a fresh process and distinguish previews from live checks after `/reload`.

### Changed

- Present one startup offer with Yes, Yes with one retry, and No choices. Escape leaves the decision pending.

## [0.8.2] - 2026-12-02

### Added

- Agent guidance directs configuration changes to the installed README and preserves existing approval requirements.

## [0.8.1] - 2026-12-01

### Changed

- Add a required-check CI gate that permits documentation-only pull requests without tests or version bumps.

## [0.8.0] - 2026-12-01

### Changed

- Instruct the assistant to frame context before a question with labeled opening and closing lines. Keep the frame outside the question dialog.
- Start question dialog separators with `╭` at the top and `╰` at the bottom in all three modes.

## [0.7.3] - 2026-12-01

### Fixed

- Include context and option descriptions in development dialog previews, with regression tests for these details.

## [0.7.2] - 2026-12-01

### Fixed

- Identify the selection mode below each choice question and in the tool-call summary. Use circles for single-select answers and squares for multi-select answers.

## [0.7.1] - 2026-11-26

### Fixed

- Tell the model not to ask for confirmation of clear read-only requests or decisions the user already made. Keep separate access and approval requirements in effect.

## [0.7.0] - 2026-11-23

### Changed

- Tell the model to write one short context message before the question and refer to it by a named subject. The message carries the facts, the trade-off, and the constraint. The dialog keeps the question and choices short.
- Limit `details` to the context the user must see while the dialog is open. Longer context belongs in the message before the call.
- Add the context-message instruction to the decision-rule block. The block still forbids listing open decisions as prose.

## [0.6.0] - 2026-11-22

### Added

- Return custom text together with one listed option in a single-select question. The user can select one option, add feedback, or combine both.
- Number the custom row after the last option and show it in square brackets. Its number or SPACE opens the text editor, because custom text has no value until the user types one. Clear the text and press Enter to remove it.

### Changed

- Put the option number before the selection circle in choice rows. Show the Submit row in bold, with no selection marker or count, because it acts on the selection and is not one.
- Label the custom row `[Feedback]` in single-select and `[Other]` in multi-select. Single-select custom text can add to one option or stand alone, so the word Other reads wrong there.
- Fill the custom row circle when its editor opens. Enter with empty text clears the saved text. Esc returns to the choices and keeps the saved text.
- Draw the accent rule above and below a text question, so every dialog has the same frame.
- Use one choice dialog for both choice modes. Up and Down move the cursor. SPACE selects or toggles the option under the cursor, keys 1–9 select or toggle their numbered option, and a second press clears the selection. A single-select question allows one listed option, and a new option replaces the previous one.
- Show the Submit row and the empty-selection warning in both choice modes. Enter opens the text editor on the custom row and submits on the Submit row. On an option row with a selection it moves the cursor to Submit, so the answer can be checked before it is sent.
- Report custom text with the answer type `custom` instead of `other`, so the type does not reuse a row label. A single-select result shows that answer as Feedback.
- Save the custom text with Enter and return to the choice list in both modes. A saved custom answer moves the cursor to Submit. Pressing Enter on the custom row no longer submits the answer.

## [0.5.1] - 2026-11-19

### Fixed

- Add clarification and cancellation exceptions to the decision rule and tool guidance. Tell the model to answer clarification in prose and end its turn without repeating or rephrasing the pending decision.
- Report Other text as a custom reply, separate from listed selections. Preserve valid custom answers, mixed selections, and structured result details. Quote non-empty text replies and add conditional clarification guidance to them.
- Tell the model not to repeat or rephrase a cancelled question unless the user requests it.
- Save the decision-rule answer only when the user selects Yes or No. When the user presses Escape, the extension does not create `.pi/questions.json` and asks again at the next session start.

## [0.5.0] - 2026-11-18

### Changed

- Use the text-only editor's full width and Your answer label for Other answers in single-select and multi-select questions. Keep choices visible and preserve keyboard behavior.
- Remove the shortcut placeholder dot before Other in multi-select questions. Keep the selection circle.

### Fixed

- Keep answer editors within the terminal width after text entry, including at a one-column width.

## [0.4.0] - 2026-11-16

### Added

- Use keys 1–9 to highlight a single answer, then press Enter to confirm. In multi-select, number keys toggle answers. Number keys still enter text in custom answers and text questions.
- Submit multi-select answers with Enter from any regular option or Submit. Enter on Other still opens custom text entry. Show SPACE in bold in the toggle instructions.
- Match the shared multi-select row style: dim ○ for unselected answers, green ● for selected answers, and an accented focus arrow. Show plain shortcut numbers 1–9 and a dot for rows without a number shortcut.

## [0.3.0] - 2026-11-14

### Added

- Offer a decision-question rule on the first interactive session in a project. The offer needs no model turn and states that it is one-time and how to change the answer later.
- Write and update the rule block in `AGENTS.md` between two markers. An update replaces only the block and leaves other text intact.
- Record the decision in `.pi/questions.json`. The file is the only record, so a decline stops later offers in that project and deleting the file brings the offer back.
- Show a notification and a footer hint after the extension writes the block, so the user can run `/reload`. The footer hint lasts until the next session start, because Pi overwrites the chat status line during a reload.

### Changed

- Read a project configuration layer. Installation scope and the configuration layer are independent.
## [0.2.0] - 2026-11-14

### Changed

- Remove recommendation guidance from `ask_user_question`. Options are now neutral: the tool guidance tells the model not to mark or order options by preference and to state only facts in details, such as project rules, constraints, and what each option changes.
- Rework multi-select guidance. Use multi-select when options are independent and any combination can be valid. Express related decisions as separate options or separate questions instead of pre-combining decision dimensions into options.

## [0.1.2] - 2026-11-12

### Changed

- Add spacing and a “Your answer” heading to separate text questions from the normal editor.

## [0.1.1] - 2026-11-10

### Changed

- Guide the model to ask self-contained questions with clear references to earlier proposals.
- Clarify that approach selection alone does not authorize execution. Cancellation, unavailable UI, and empty text do not imply approval.

### Fixed

- Use TypeScript runtime helpers so `/reload` refreshes imported logic instead of retaining cached JavaScript helpers.

## [0.1.0] - 2026-11-06

### Added

- Add a Pi package manifest, shared repository files, CI, and package checks.
- Add portable tests for answers, cancellation, serialization, and optional installed-Pi integration.
- Document installation, interaction, upstream attribution, and license scope.

### Changed

- Move the entry point to `extensions/questions/index.ts` and pure logic to `src/questions.js`.
- Use current Pi host package names and declare peer dependencies.
- Identify `ask_user_question` in each prompt guideline and expose it only to the model.

### Fixed

- Return `unavailable` for RPC sessions instead of attempting unsupported custom UI.
