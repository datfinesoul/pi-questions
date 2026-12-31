# pi-questions development

These instructions apply to this repository. Run commands from the repository root. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and contribution requirements.

## Visual changes

After changing dialog layout, labels, selectors, or other visible output:

1. Set `PI_CODING_AGENT_ENTRY` to the absolute path of installed Pi `dist/index.js`. Run `npm run preview` to render startup-offer, answer-store-offer, text, single-select, multi-select, and questions-browser samples from the current UI code.
2. Show all six samples in your response as fenced text blocks. Do not replace generated output with handwritten layouts.
3. Run `npm run preview -- --width 40` to check a narrow layout. Report wrapping or truncation problems.
4. Run `npm test` and `npm run pack:check`.
5. Report any interactive terminal checks that remain unrun.

The preview loads current working-tree code in a fresh process with real installed-Pi UI components. It omits colors and terminal control markers. Do not substitute test doubles when Pi is unavailable. Preview generation needs no `/reload`.

Generated previews do not prove terminal font appearance, focus behavior, or keyboard integration. Run `/reload` after the final extension edits before these live checks. Report generated previews and interactive checks separately.

Keep preview tooling development-only. Do not add a runtime command, setting, startup action, or published preview resource.
