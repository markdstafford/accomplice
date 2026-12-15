import { appendFileSync } from 'node:fs';
import { changedPaths } from './comparison.mjs';

// Trial only (#115). Never export a workflow output or control a job here.
const portable =
  /^(?:(?:(?:context-agent|context-human)\/.+|AGENTS|CLAUDE|README)\.md|packages\/ui\/src\/(?:lab|tokens)\/.+\.(?:tsx?|css))$/;

export function predictMac(
  root,
  { base, packageBase, head },
  packaging,
  diff = changedPaths,
) {
  if (!base || !packageBase || !head || typeof packaging !== 'boolean')
    return 'inconclusive';
  if (packaging) return 'run (packaging)';
  for (const from of new Set([base, packageBase])) {
    const paths = diff(root, from, head);
    if (!paths.length) return 'inconclusive';
    if (!paths.every((path) => portable.test(path))) return 'run (other paths)';
  }
  return 'skip';
}

export function reportMacShadow(root, comparison, packaging, native) {
  if (comparison.event !== 'pull_request') return;
  try {
    const prediction = predictMac(root, comparison, packaging);
    const lines = [
      '### Mac CI trial (advisory)',
      'Nx base ' +
        comparison.base +
        ' · package base ' +
        comparison.packageBase,
      'Commit ' + comparison.head + ' · predicted **' + prediction + '**',
    ];
    if (native) {
      lines.push(
        'Selected service ' +
          native.service +
          ', Rust ' +
          native.rust +
          ', packaging ' +
          packaging,
      );
      if (prediction === 'skip' && (native.service || native.rust || packaging))
        lines.push(
          '**Review required. The proposed skip would omit selected checks.**',
        );
    }
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        lines.join('\n\n') + '\n',
      );
  } catch {
    console.warn(
      'Mac CI trial inconclusive. Could not collect or write evidence.',
    );
  }
}
