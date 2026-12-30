import { loadPreviewHost } from './preview-host.mjs';

const args = process.argv.slice(2);
const width = args.length === 0 ? 88 : Number(args[1]);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--width' || !Number.isInteger(width) || width < 20 || width > 240)) {
  console.error('Usage: npm run preview -- [--width 20..240]');
  process.exitCode = 1;
} else {
  try {
    const host = await loadPreviewHost();
    const output = [`STARTUP-OFFER\n${host.startup(width).join('\n')}\n`, `STORE-OFFER\n${host.storeOffer(width).join('\n')}\n`];
    const options = [
      { label: 'Development', description: 'A workspace for early changes and experiments.' },
      { label: 'Staging', description: 'A production-like environment for checks before release.' },
      { label: 'Production', description: 'The live environment used by customers.' },
    ];
    const samples = [
      ['TEXT', {
        question: 'What should this environment be called?',
        details: 'Name a temporary environment for reviewing a feature. This sample creates nothing.',
        scope: 'project',
      }, ['Preview environment']],
      ['SINGLE-SELECT', {
        question: 'Which environment should receive the change?',
        details: 'Choose one environment for the sample release. Feedback is optional. No changes will be applied.',
        options,
        scope: 'project',
      }, ['2']],
      ['MULTI-SELECT', {
        question: 'Which environments should receive the change?',
        details: 'Choose environments independently for the sample release. No changes will be applied.',
        options, multiSelect: true, scope: 'user',
      }, ['1', '2']],
    ];
    for (const [label, params, keys] of samples) {
      const lines = await host.question(params, keys, width);
      output.push(`${label}\n${lines.join('\n')}\n`);
    }
    const browserLines = await host.browser(width);
    output.push(`BROWSER\n${browserLines.join('\n')}\n`);
    console.log(output.join('\n'));
  } catch (error) {
    console.error(`Cannot generate previews: ${error.message}`);
    process.exitCode = 1;
  }
}
