import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, release, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commit, git } from './comparison.mjs';
import { groups, hostPackagingBlocker } from './groups.mjs';

const names = [...groups.keys()];
const elapsed = (start) => Math.round(performance.now() - start);

export function environment(dir, path, candidate) {
  mkdirSync(dir, { mode: 0o700 });
  const env = { PATH: path, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp') };
  if (candidate)
    Object.assign(env, {
      XDG_CACHE_HOME: join(dir, 'cache'),
      GIT_TERMINAL_PROMPT: '0',
    });
  for (const key of [
    'HOME',
    'TMPDIR',
    ...(candidate ? ['XDG_CACHE_HOME'] : []),
  ]) {
    mkdirSync(env[key], { mode: 0o700 });
  }
  return env;
}

function redact(text, locations) {
  for (const path of locations
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(path, '[private path]');
  }
  return text
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[credentials]@')
    .replace(/(authorization:\s*(?:bearer|basic)\s+)[^\s'"]+/gi, '$1[redacted]')
    .replace(
      /(\b(?:token|password|api[-_]?key|secret)\s*[=:]\s*)[^\s'"]+/gi,
      '$1[redacted]',
    )
    .replace(
      /\b(?:gh[pousr]_[\w]+|github_pat_[\w]+|xox[a-z]-[\w-]+)\b/g,
      '[redacted]',
    );
}

export function parseEvidence(output) {
  const clean = output.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
  const comparisons = [
    ...clean.matchAll(
      /^Comparison: ([^;]+); tip=([\w-]+); base=([\w-]+); head=([\w-]+); package-base=([\w-]+)$/gm,
    ),
  ].map(([, source, tip, base, head, packageBase]) => ({
    source,
    tip,
    base,
    head,
    packageBase,
  }));
  const versions = Object.fromEntries(
    [...clean.matchAll(/^Tools: (.*)$/gm)].flatMap(([, info]) =>
      info.split('; ').map((entry) => entry.split('=')),
    ),
  );
  const statuses = Object.fromEntries(
    [
      ...clean.matchAll(
        /^(static-unit|browser|integration|native-mac|packaging): (passed|failed|could not run|not selected|prepared)(?: — (.*))?$/gm,
      ),
    ].map(([, name, status, reason]) => [
      name,
      { status, ...(reason ? { reason } : {}) },
    ]),
  );
  const selection = Object.fromEntries(
    [...clean.matchAll(/^Selection: ([\w-]+)=(selected|not selected)$/gm)].map(
      ([, name, decision]) => [name, decision === 'selected'],
    ),
  );
  // A prereq can block selection itself, so selected vs requested is not
  // necessarily known for each group when a setup or comparison fails.
  return {
    comparisons,
    versions,
    statuses,
    requested: Object.keys(statuses),
    selection: Object.fromEntries(
      Object.keys(statuses).map((name) => [name, selection[name] ?? null]),
    ),
  };
}

async function launch(file, args, { cwd, env, timeoutSeconds }) {
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let terminated = Promise.resolve();
    child.stdout.setEncoding('utf8').on('data', (part) => (stdout += part));
    child.stderr.setEncoding('utf8').on('data', (part) => (stderr += part));
    function stop(signal) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') stderr += '\n' + error.message;
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      stop('SIGTERM');
      terminated = new Promise((resolve) =>
        setTimeout(() => {
          stop('SIGKILL');
          resolve();
        }, 1_000),
      );
    }, timeoutSeconds * 1000);
    child.on('error', (error) => (stderr += error.message + '\n'));
    child.on('close', async (code, signal) => {
      clearTimeout(timer);
      await terminated;
      resolve({
        code,
        signal,
        timedOut,
        durationMs: elapsed(start),
        stdout,
        stderr,
      });
    });
  });
}

function checkout(source, directory, head, base) {
  mkdirSync(directory, { mode: 0o700 });
  const options = {
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
  };
  const runGit = (...args) => git(directory, args, options);
  runGit('init', '-q', '--template=');
  runGit(
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-auto-maintenance',
    source,
    ...new Set([head, ...(base ? [base] : [])]),
  );
  runGit('checkout', '--quiet', '--detach', head);
  if (base) runGit('update-ref', 'refs/remotes/origin/main', base);
  else if (runGit('for-each-ref').trim())
    throw new Error('expected a ref-free checkout');
}

export function evaluate(scenario, mode, run, hostPackaging = false) {
  const status = (group) => run.statuses[group]?.status;
  const exited = !run.timedOut && run.code !== null;
  switch (scenario) {
    case 'baseline':
      return (
        exited &&
        run.code === 0 &&
        status('static-unit') === 'passed' &&
        (mode !== 'local' ||
          names.every((name) =>
            ['passed', 'not selected'].includes(status(name)),
          ))
      );
    case 'broken-integration':
      return (
        exited &&
        run.code !== 0 &&
        status('integration') === 'failed' &&
        (run.stdout + run.stderr).includes('VERIFY_MEASURE_INTEGRATION_FAILURE')
      );
    case 'packaging-only':
    case 'full':
      if (
        scenario === 'full' &&
        mode === 'local' &&
        names.slice(0, -1).some((name) => status(name) !== 'passed')
      )
        return false;
      return (
        exited &&
        (hostPackaging
          ? run.code === 0 && status('packaging') === 'passed'
          : run.code !== 0 &&
            status('packaging') === 'could not run' &&
            run.statuses.packaging.reason === hostPackagingBlocker)
      );
    case 'representative':
    case 'overlap':
      return (
        exited &&
        run.code === 0 &&
        names.slice(0, -1).every((name) => status(name) === 'passed')
      );
    default:
      return false;
  }
}

export async function measure(
  {
    source,
    baseline,
    broken,
    packaging,
    representative,
    path = process.env.PATH,
  },
  { runCommand = launch, clone = checkout } = {},
) {
  source = resolve(source);
  const inputs = Object.fromEntries(
    Object.entries({ baseline, broken, packaging, representative }).map(
      ([name, ref]) => [name, commit(source, ref)],
    ),
  );
  const work = mkdtempSync(join(tmpdir(), 'accomplice-verify-measure-'));
  const locations = [
    work,
    source,
    homedir(),
    process.env.HOME,
    process.env.TMPDIR,
  ];
  async function run(dir, name, candidate, file, args, timeoutSeconds) {
    const env = environment(
      join(work, basename(dir) + '-' + name + '-environment'),
      path,
      candidate,
    );
    const raw = await runCommand(file, args, { cwd: dir, env, timeoutSeconds });
    const stdout = redact(raw.stdout, locations);
    const stderr = redact(raw.stderr, locations);
    return { ...raw, stdout, stderr, ...parseEvidence(stdout + '\n' + stderr) };
  }

  function create(dir, head, base) {
    const start = performance.now();
    clone(source, dir, head, base);
    return elapsed(start);
  }

  async function local(scenario, head, { full = false, suffix = '' } = {}) {
    const dir = join(work, 'local-' + scenario + suffix);
    const checkoutMs = create(dir, head, full ? undefined : inputs.baseline);
    const check = await run(
      dir,
      'check',
      false,
      'pnpm',
      ['verify', ...(full ? ['--all'] : [])],
      3600,
    );
    return {
      scenario,
      mode: 'local',
      head,
      cache: 'fresh checkout and private empty environment',
      checkoutMs,
      check,
      expected: evaluate(scenario, 'local', check),
    };
  }

  async function candidate(scenario, head, entries) {
    const start = performance.now();
    const results = [];
    for (const name of entries) {
      const dir = join(work, 'candidate-' + scenario + '-' + name);
      const checkoutMs = create(dir, head);
      const setup = await run(
        dir,
        'setup',
        true,
        '/bin/bash',
        ['tools/verify/bootstrap.sh', 'setup', name, '--candidate'],
        900,
      );
      const check =
        setup.code === 0 && !setup.timedOut
          ? await run(
              dir,
              'check',
              true,
              '/bin/bash',
              ['tools/verify/bootstrap.sh', 'run', name, '--candidate'],
              3600,
            )
          : null;
      results.push({ name, checkoutMs, setup, check });
    }

    const checks = results.map(({ setup, check }) => check ?? setup);
    const statuses = Object.assign(
      {},
      ...checks.map((check) => check.statuses),
    );
    const summary = {
      statuses,
      code: checks.some((check) => check.code !== 0) ? 1 : 0,
      timedOut: checks.some((check) => check.timedOut),
      stdout: checks.map((check) => check.stdout).join('\n'),
      stderr: checks.map((check) => check.stderr).join('\n'),
    };
    return {
      scenario,
      mode: 'candidate',
      head,
      cache: 'cold per entry; check reuses checkout-local setup only',
      declarationMs: elapsed(start),
      entries: results,
      expected:
        evaluate(scenario, 'candidate', summary) &&
        (scenario !== 'baseline' ||
          checks.every(
            (check) =>
              check.code === 0 &&
              Object.values(check.statuses).every(({ status }) =>
                ['passed', 'not selected'].includes(status),
              ) &&
              Object.keys(check.statuses).length === 1,
          )),
    };
  }

  const entries = names.slice(0, -1);
  try {
    const runs = [];
    for (const [scenario, head] of [
      ['baseline', inputs.baseline],
      ['broken-integration', inputs.broken],
      ['packaging-only', inputs.packaging],
    ]) {
      runs.push(await local(scenario, head));
      runs.push(
        await candidate(
          scenario,
          head,
          scenario === 'packaging-only' ? ['packaging'] : entries,
        ),
      );
    }
    runs.push(await local('full', inputs.baseline, { full: true }));
    runs.push(
      await candidate('representative', inputs.representative, entries),
    );
    runs.push(
      ...(await Promise.all([
        local('overlap', inputs.representative, { suffix: '-1' }),
        local('overlap', inputs.representative, { suffix: '-2' }),
      ])),
    );
    return {
      version: 1,
      platform: process.platform,
      architecture: process.arch,
      osRelease: release(),
      tools: {
        harnessNode: process.versions.node,
        git: git(source, ['--version']).trim(),
      },
      inputs,
      runs,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [
      source,
      baseline,
      broken,
      packaging,
      representative,
      output,
      ...extra
    ] = process.argv.slice(2);
    if (!output || extra.length) {
      throw new Error(
        'usage: node tools/verify/measure.mjs CHECKOUT BASELINE BROKEN PACKAGING REPRESENTATIVE RESULTS.json',
      );
    }
    const report = await measure({
      source,
      baseline,
      broken,
      packaging,
      representative,
    });
    writeFileSync(resolve(output), JSON.stringify(report, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    if (report.runs.some((run) => !run.expected)) process.exitCode = 1;
  } catch (error) {
    console.error('Verification measurement: ' + error.message);
    process.exitCode = 1;
  }
}
