import { fileURLToPath } from 'node:url';
import { unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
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
  // Internal to the measurement harness. Keep the destination out of the
  // environment and the checked-out tree; subchecks get neither it nor args.
  if (args.at(-2) === '--evidence-out' && isAbsolute(args.at(-1))) {
    const options = parseArgs(args.slice(0, -2));
    if (!options.list && !options.evidenceOut)
      return { ...options, evidenceOut: args.at(-1) };
  }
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
  let comparison;
  const summary = {};
  function finish(name, status, reason, start) {
    const durationMs =
      start === undefined ? 0 : Math.round(performance.now() - start);
    summary[name] = {
      ...summary[name],
      status,
      durationMs,
      ...(reason ? { reason } : {}),
    };
    console.log('Duration: ' + name + '=' + durationMs + ' ms');
    result(name, status, reason);
  }
  let failing;
  let exit = 0;
  let completed = 0;
  let started;
  try {
    rt = makeRuntime(cwd, { ci: Boolean(options.ci) });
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
    const setup = options.phase === 'setup';
    const select = selection(cwd, comparison, rt);
    for (const name of requested) {
      started = performance.now();
      if (failing) {
        finish(
          name,
          'could not run',
          'verification stopped after ' + failing.group + ' failed',
        );
        continue;
      }
      try {
        console.log('Group: ' + name);
        if (options.candidate && setup && name !== 'packaging') {
          // Nx selection needs installed dependencies. Keep the potentially
          // slow private-store install (and selection-dependent work) in check.
          rt.tools();
          recordCandidate(rt.state, name, comparison);
          finish(
            name,
            'prepared',
            'dependency preparation and selection deferred to check',
            started,
          );
          completed++;
          continue;
        }
        const plan = {
          ...select.group(name),
          ...(name === 'integration' && options.shard
            ? { shard: options.shard }
            : {}),
        };
        summary[name] = { selected: plan.selected };
        console.log(
          'Selection: ' +
            name +
            '=' +
            (plan.selected ? 'selected' : 'not selected'),
        );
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
        finish(
          name,
          !plan.selected ? 'not selected' : setup ? 'prepared' : 'passed',
          undefined,
          started,
        );
      } catch (error) {
        if (error instanceof CheckFailed) {
          finish(name, 'failed', error.message, started);
          failing = { group: name, error };
          exit = error.code;
        } else if (error instanceof Blocked) {
          if (error.message === hostPackagingBlocker)
            console.log(name + ': ' + error.message);
          finish(name, 'could not run', error.message, started);
          exit = 1;
        } else throw error;
      }
      completed++;
    }
  } catch (error) {
    for (const [index, name] of requested.slice(completed).entries()) {
      finish(
        name,
        'could not run',
        error.message,
        index === 0 ? started : undefined,
      );
    }
    exit = 1;
  } finally {
    try {
      if (options.evidenceOut) {
        const { source, tip, base, head, packageBase } = comparison ?? {};
        const evidence = {
          version: 1,
          ...(options.shard && { shard: options.shard }),
          comparisons: comparison
            ? [{ source, tip, base, head, packageBase }]
            : [],
          versions: rt?.evidence?.versions ?? {},
          caches: rt?.evidence?.caches ?? {},
          commands: rt?.evidence?.commands ?? [],
          groups: summary,
        };
        // The harness waits for process exit before reading. A partial write
        // cannot parse, and an existing file must never be overwritten.
        writeFileSync(options.evidenceOut, JSON.stringify(evidence) + '\n', {
          flag: 'wx',
          mode: 0o600,
        });
      }
    } finally {
      try {
        if (failing) replay(failing.error.diagnostics);
      } finally {
        rt?.close();
      }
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
