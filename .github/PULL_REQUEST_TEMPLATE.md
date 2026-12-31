## Summary

Describe the problem and solution.

## Testing

- [ ] Tests pass (`npm test` or `pnpm test`)
- [ ] Package contents validate (`npm run pack:check` or `pnpm run pack:check`)
- [ ] Manually tested in Pi, or the change has no user-visible behavior

## Checklist

- [ ] Tests cover new or changed behavior, or none changed.
- [ ] User-facing documentation is updated, or none is needed.
- [ ] `CHANGELOG.md` is updated for user-visible changes, or there are none.
- [ ] `version` in `package.json` is bumped with a matching dated `CHANGELOG.md` section, or the change touches only passive Markdown outside `extensions/`.
- [ ] No secrets or private data are included.
- [ ] The change complies with the Code of Conduct and MIT License.

## Latest dialog previews

<!-- Set PI_CODING_AGENT_ENTRY to the absolute path of installed Pi dist/index.js. Run `npm run preview` from this repository's current working tree after the final edits when creating or updating this PR description. The command loads current source in a fresh process with real Pi UI components. No /reload is needed to generate previews. If Pi is unavailable, report the blocker instead of using substitutes. Replace each placeholder below with fresh generated output. Keep all six samples at the bottom of the description. The output omits colors and terminal control markers. Report live checks separately under Testing and run /reload after the final extension edits before those checks. -->

### Startup offer

```text
Paste the latest STARTUP-OFFER sample here.
```

### Answer-store offer

```text
Paste the latest STORE-OFFER sample here.
```

### Text input

```text
Paste the latest TEXT sample here.
```

### Single-select

```text
Paste the latest SINGLE-SELECT sample here.
```

### Multi-select

```text
Paste the latest MULTI-SELECT sample here.
```

### Questions browser

```text
Paste the latest BROWSER sample here.
```
