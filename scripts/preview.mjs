import { loadTool, loadRuntime, ui, tick } from '../test/helpers/extension.js';

const args = process.argv.slice(2);
const width = args.length === 0 ? 88 : Number(args[1]);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--width' || !Number.isInteger(width) || width < 20 || width > 240)) {
  console.error('Usage: npm run preview -- [--width 20..240]');
  process.exitCode = 1;
} else {
  const tool = await loadTool();
  const { createStartupOffer } = await loadRuntime('../src/startup-offer.ts');
  const startup = createStartupOffer({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text }, {}, () => {});
  console.log(`STARTUP-OFFER\n${startup.render(width).join('\n')}\n`);
  const options = [
    { label: 'Development', description: 'A workspace for early changes and experiments.' },
    { label: 'Staging', description: 'A production-like environment for checks before release.' },
    { label: 'Production', description: 'The live environment used by customers.' },
  ];
  const samples = [
    ['TEXT', {
      question: 'What should this environment be called?',
      details: 'Name a temporary environment for reviewing a feature. This sample creates nothing.',
    }, ['Preview environment']],
    ['SINGLE-SELECT', {
      question: 'Which environment should receive the change?',
      details: 'Choose one environment for the sample release. Feedback is optional. No changes will be applied.',
      options,
    }, ['2']],
    ['MULTI-SELECT', {
      question: 'Which environments should receive the change?',
      details: 'Choose environments independently for the sample release. No changes will be applied.',
      options, multiSelect: true,
    }, ['1', '2']],
  ];
  for (const [label, params, keys] of samples) {
    const ctx = ui();
    const controller = new AbortController();
    const pending = tool.execute('preview', params, controller.signal, undefined, ctx);
    try {
      await tick();
      for (const key of keys) ctx.component.handleInput(key);
      console.log(`${label}\n${ctx.component.render(width).join('\n')}\n`);
    } finally {
      controller.abort();
      await pending;
    }
  }
}
