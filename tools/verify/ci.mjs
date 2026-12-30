import { reportMacShadow } from './mac-shadow.mjs';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CheckFailed, ciComparison, reportComparison } from './comparison.mjs';
import { groups, selection, tauriVersion } from './groups.mjs';
import { replay, runtime } from './runtime.mjs';
import { result, root, verify } from './verify.mjs';

const integrationShard = (name, env) => {
  const shard = env.VERIFY_INTEGRATION_SHARD;
  if (shard && (name !== 'integration' || !/^[1-8]\/8$/.test(shard)))
    throw new Error('expected integration shard 1/8 through 8/8');
  return shard || undefined;
};

function ciContext(env) {
  const {
    GITHUB_ACTIONS,
    GITHUB_EVENT_PATH,
    GITHUB_REPOSITORY,
    GITHUB_RUN_ID,
    GITHUB_WORKFLOW_REF,
    GITHUB_WORKSPACE,
    RUNNER_TEMP,
  } = env;
  if (
    GITHUB_ACTIONS !== 'true' ||
    !GITHUB_REPOSITORY ||
    !/^\d+$/.test(GITHUB_RUN_ID ?? '') ||
    !GITHUB_WORKFLOW_REF?.startsWith(
      GITHUB_REPOSITORY + '/.github/workflows/ci.yml@',
    ) ||
    !GITHUB_WORKSPACE ||
    realpathSync(GITHUB_WORKSPACE) !== realpathSync(root) ||
    !GITHUB_EVENT_PATH ||
    !isAbsolute(GITHUB_EVENT_PATH) ||
    !existsSync(GITHUB_EVENT_PATH) ||
    !RUNNER_TEMP ||
    !isAbsolute(RUNNER_TEMP)
  ) {
    throw new Error(
      'the CI-only route requires the Accomplice GitHub Actions CI workflow context',
    );
  }
  return { runnerTemp: RUNNER_TEMP };
}

// A readable copy of the timing record on the job's summary page.
function summarize(evidenceOut, title) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary || !existsSync(evidenceOut)) return;
  const { commands } = JSON.parse(readFileSync(evidenceOut, 'utf8'));
  const seconds = (ms) => (ms / 1000).toFixed(1) + ' s';
  const lines = ['### ' + title, '', '| Command | Time |', '| --- | --- |'];
  for (const { name, durationMs } of commands)
    lines.push('| ' + name + ' | ' + seconds(durationMs) + ' |');
  for (const { name, slowestFiles } of commands) {
    if (!slowestFiles) continue;
    lines.push('', 'Slowest files in ' + name + ':', '');
    for (const { file, durationMs } of slowestFiles)
      lines.push('- `' + file + '` ' + seconds(durationMs));
  }
  appendFileSync(summary, lines.join('\n') + '\n\n');
}

async function main([action, name, ...rest]) {
  if (
    rest.length ||
    !['run', 'prepare', 'native-plan', 'replay'].includes(action) ||
    (action === 'native-plan' ? name !== undefined : !groups.has(name)) ||
    (action === 'prepare' && name !== 'packaging')
  ) {
    throw new Error(
      'expected CI run <group>, prepare packaging, native-plan, or replay <group>',
    );
  }
  const shard = integrationShard(name, process.env);
  if (action === 'replay') return verify({ only: name, explicit: true, shard });
  const ci = ciContext(process.env);
  if (action !== 'native-plan') {
    const phase = action === 'prepare' ? 'setup' : 'run';
    // The workflow uploads these records; the nightly full run's set is the
    // timing baseline (context-agent/wiki/ci-timings.md).
    const evidenceOut = join(
      ci.runnerTemp,
      'verify-' + phase + '-' + name + '.json',
    );
    const code = await verify({
      only: name,
      explicit: true,
      ci,
      shard,
      phase,
      evidenceOut,
    });
    summarize(evidenceOut, name + (shard ? ' (shard ' + shard + ')' : ''));
    return code;
  }

  const comparison = ciComparison(root, process.env);
  reportComparison(comparison);
  const rt = runtime(root, { ci: true });
  try {
    const select = selection(root, comparison, rt);
    const native = select.group('native-mac');
    const packaging = select.group('packaging');
    reportMacShadow(root, comparison, packaging.selected, native);
    const cli = packaging.selected ? tauriVersion(rt) : '';
    console.log(
      'Native service: ' +
        native.service +
        '; Rust: ' +
        native.rust +
        '; installed-app script: ' +
        native.installed +
        '; packaging: ' +
        packaging.selected,
    );
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        // A hosted job decides this so a change that selects nothing native
        // never waits for the macOS runner (#181).
        'selected=' + (native.selected || packaging.selected),
        'rust=' + native.rust,
        'packaging=' + packaging.selected,
        'tauri=' + cli,
        '',
      ].join('\n'),
    );
  } catch (error) {
    if (!(error instanceof CheckFailed)) throw error;
    result('native-mac', 'failed', error.message);
    replay(error.diagnostics);
    return error.code;
  } finally {
    rt.close();
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error('CI verification: ' + error.message);
  process.exitCode = 1;
}
