import { createRequire } from 'node:module';
import { access } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Development-only: load current source with the UI packages owned by installed Pi.
// A fresh command process avoids any dependency on the current session's /reload.
export async function loadPreviewHost(entry = process.env.PI_CODING_AGENT_ENTRY) {
  if (!entry || !isAbsolute(entry)) {
    throw new Error('Set PI_CODING_AGENT_ENTRY to the absolute path of installed Pi dist/index.js. Previews require real Pi components.');
  }
  await access(entry);
  const require = createRequire(pathToFileURL(entry));
  const { createJiti } = await import(require.resolve('jiti'));
  const tuiPath = require.resolve('@earendil-works/pi-tui');
  const tui = await import(pathToFileURL(tuiPath).href);
  const jiti = createJiti(import.meta.url, { alias: {
    '@earendil-works/pi-coding-agent': entry,
    '@earendil-works/pi-tui': tuiPath,
    'typebox': require.resolve('typebox'),
  } });
  const { default: extension } = await jiti.import(fileURLToPath(new URL('../extensions/questions/index.ts', import.meta.url)));
  const { createStartupOffer } = await jiti.import(fileURLToPath(new URL('../src/startup-offer.ts', import.meta.url)));
  let tool;
  extension({ registerTool(value) { tool = value; }, registerCommand() {}, on() {} });
  const theme = { fg: (_color, text) => text, bold: text => text };
  const keybindings = new tui.KeybindingsManager(tui.TUI_KEYBINDINGS);
  const cleanLines = lines => lines.map(line => tui.stripTerminalSequences(line).trimEnd());

  return {
    startup(width) {
      return cleanLines(createStartupOffer({ requestRender() {} }, theme, keybindings, () => {}).render(width));
    },
    async question(params, keys, width) {
      const controller = new AbortController();
      let component;
      let opened;
      const ready = new Promise(resolve => { opened = resolve; });
      const pending = tool.execute('preview', params, controller.signal, undefined, {
        mode: 'tui', hasUI: true,
        ui: { custom(factory) {
          return new Promise(resolve => {
            const done = value => { component?.dispose?.(); resolve(value); };
            component = factory({ requestRender() {}, terminal: { rows: 40, columns: width } }, theme, keybindings, done);
            opened();
          });
        } },
      });
      try {
        // Propagate setup failures instead of waiting forever for a component.
        await Promise.race([ready, pending.then(() => { throw new Error('The preview dialog did not open.'); })]);
        for (const key of keys) component.handleInput(key);
        const lines = component.render(width);
        if (!lines.every(line => tui.visibleWidth(line) <= width)) throw new Error('Preview exceeds terminal width.');
        return cleanLines(lines);
      } finally {
        controller.abort();
        await pending;
      }
    },
  };
}
