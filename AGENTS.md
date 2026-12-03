# pi-questions development

These instructions apply to this repository. Run commands from the repository root. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and contribution requirements.

## Visual changes

After changing dialog layout, labels, selectors, or other visible output:

1. Run `npm run preview` to render startup-offer, text, single-select, and multi-select samples from the current UI code.
2. Show all four samples in your response as fenced text blocks. Do not replace generated output with handwritten layouts.
3. Run `npm run preview -- --width 40` to check a narrow layout. Report wrapping or truncation problems.
4. Run `npm test` and `npm run pack:check`.
5. Report any interactive terminal checks that remain unrun.

The preview uses a development host without colors. It does not prove terminal font appearance, focus behavior, or keyboard integration. Use an interactive Pi session for those checks.

Keep preview tooling development-only. Do not add a runtime command, setting, startup action, or published preview resource.
