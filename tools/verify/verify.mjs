import { fileURLToPath } from 'node:url';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  Blocked,
  CheckFailed,
  candidateComparison,
  ciComparison,
  localComparison,
  recordCandidate,
  reportComparison,
} from './comparison.mjs';
import { groups, hostPackagingBlocker, selection } from './groups.mjs';
import { replay, runtime } from './runtime.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));

export function parseArgs(args) {
  if (args.length === 1 && args[0] === '--list') return { list: true };
  if (
    args.length === 3 &&
    ['setup', 'run'].includes(args[0]) &&
    groups.has(args[1]) &&
    args[2] === '--candidate'
  ) {
    return { phase: args[0], only: args[1], candidate: true };
  }
  let full = false;
  let only;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--all' && !full) full = true;
    else if (arg === '--only' && !only && groups.has(args[i + 1]))
      only = args[++i];
    else
      throw new Blocked(
        'usage: pnpm verify [--all] [--only <group>] | pnpm verify --list',
      );
  }
  return { full, only };
}

export function result(name, status, reason) {
  // Also consumed by the measurement harness, which never infers a pass
  // from the process exit code or from successful setup.
  console.log(name + ': ' + status + (reason ? ' — ' + reason : ''));
}

export async function verify(
  options,
  { cwd = root, makeRuntime = runtime, fetchMain } = {},
) {
  if (options.list) {
    console.log([...groups.keys()].join('\n'));
    return 0;
  }
  const requested = options.only ? [options.only] : [...groups.keys()];
  let rt;
  let failing;
  let exit = 0;
  let completed = 0;
  try {
    rt = makeRuntime(cwd, { ci: Boolean(options.ci) });
    let comparison;
    if (options.candidate) {
      if (options.phase === 'setup') {
        try {
          unlinkSync(join(rt.state, 'candidate-' + options.only + '.json'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      comparison = candidateComparison(
        cwd,
        options.only,
        options.phase,
        rt.state,
        rt.env,
        fetchMain,
      );
    } else if (options.explicit) {
      comparison = ciComparison(cwd, process.env);
    } else {
      comparison = localComparison(cwd, options.full);
    }
    reportComparison(comparison);
    const select = selection(cwd, comparison, rt);
    for (const name of requested) {
      if (failing) {
        result(
          name,
          'could not run',
          'verification stopped after ' + failing.group + ' failed',
        );
        continue;
      }
      try {
        console.log('Group: ' + name);
        const plan = select.group(name);
        console.log(
          'Selection: ' +
            name +
            '=' +
            (plan.selected ? 'selected' : 'not selected'),
        );
        const setup = options.phase === 'setup';
        if (plan.selected) {
          if (name === 'packaging' && !options.ci)
            throw new Blocked(hostPackagingBlocker);
          await groups.get(name).run({
            root: cwd,
            rt,
            select,
            plan,
            comparison,
            setup,
            ci: options.ci,
          });
        }
        if (options.candidate && setup)
          recordCandidate(rt.state, name, comparison);
        result(
          name,
          !plan.selected ? 'not selected' : setup ? 'prepared' : 'passed',
        );
      } catch (error) {
        if (error instanceof CheckFailed) {
          result(name, 'failed', error.message);
          failing = { group: name, error };
          exit = error.code;
        } else if (error instanceof Blocked) {
          if (error.message === hostPackagingBlocker)
            console.log(name + ': ' + error.message);
          result(name, 'could not run', error.message);
          exit = 1;
        } else throw error;
      }
      completed++;
    }
  } catch (error) {
    for (const name of requested.slice(completed)) {
      result(name, 'could not run', error.message);
    }
    exit = 1;
  } finally {
    try {
      if (failing) replay(failing.error.diagnostics);
    } finally {
      rt?.close();
    }
  }
  return exit;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await verify(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
