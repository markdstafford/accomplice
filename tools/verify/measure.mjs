import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

export function parseEvidence(report, requested, setup = false) {
  const empty = {
    comparisons: [],
    versions: {},
    caches: {},
    commands: [],
    statuses: {},
    selection: {},
    requested,
  };
  const reports = report?.groups;
  if (
    report?.version !== 1 ||
    !reports ||
    Object.keys(reports).length !== requested.length ||
    !requested.every((name) => {
      const { status, selected, reason } = reports[name] ?? {};
      return (
        [
          setup ? 'prepared' : 'passed',
          'failed',
          'could not run',
          'not selected',
        ].includes(status) &&
        (reason === undefined || typeof reason === 'string') &&
        (selected === undefined || typeof selected === 'boolean') &&
        (status === 'not selected'
          ? selected === false
          : status === 'passed'
            ? selected === true
            : selected !== false)
      );
    })
  )
    return empty;
  return {
    comparisons: report.comparisons ?? [],
    versions: report.versions ?? {},
    caches: report.caches ?? {},
    commands: Array.isArray(report.commands) ? report.commands : [],
    statuses: Object.fromEntries(
      requested.map((name) => {
        const { status, reason, durationMs } = reports[name];
        return [
          name,
          {
            status,
            ...(reason ? { reason } : {}),
            ...(Number.isFinite(durationMs) ? { durationMs } : {}),
          },
        ];
      }),
    ),
    requested,
    selection: Object.fromEntries(
      requested.map((name) => [name, reports[name].selected ?? null]),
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
    case 'docs-only':
    case 'client-only':
      return (
        exited &&
        run.code === 0 &&
        status('static-unit') === 'passed' &&
        status('browser') ===
          (scenario === 'client-only' ? 'passed' : 'not selected') &&
        status('integration') === 'not selected' &&
        status('native-mac') === 'not selected'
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
    mode = 'short',
    shortScenario = 'representative',
    path = process.env.PATH,
  },
  { runCommand = launch, clone = checkout, progress = () => {} } = {},
) {
  if (!['short', 'full'].includes(mode))
    throw new Error('unknown measurement mode: ' + mode);
  if (
    !['representative', 'docs-only', 'client-only'].includes(shortScenario) ||
    (mode === 'full' && shortScenario !== 'representative')
  ) {
    throw new Error(
      'expected a representative, docs-only or client-only short scenario',
    );
  }
  source = resolve(source);
  progress(
    mode === 'short'
      ? 'Measuring one ' + shortScenario + ' candidate declaration.'
      : 'Measuring the full matrix (about 1 hour 40 minutes).',
  );
  const inputs = Object.fromEntries(
    Object.entries(
      mode === 'full'
        ? { baseline, broken, packaging, representative }
        : { representative },
    ).map(([name, ref]) => [name, commit(source, ref)]),
  );
  const work = mkdtempSync(resolve(tmpdir(), 'accomplice-verify-measure-'));
  const locations = [
    work,
    source,
    homedir(),
    process.env.HOME,
    process.env.TMPDIR,
  ];
  async function run(
    dir,
    name,
    candidate,
    file,
    args,
    timeoutSeconds,
    requested,
  ) {
    const env = environment(
      join(work, basename(dir) + '-' + name + '-environment'),
      path,
      candidate,
    );
    const summary = join(work, basename(dir) + '-' + name + '-summary.json');
    const raw = await runCommand(file, [...args, '--evidence-out', summary], {
      cwd: dir,
      env,
      timeoutSeconds,
    });
    const stdout = redact(raw.stdout, locations);
    const stderr = redact(raw.stderr, locations);
    let report;
    try {
      report = JSON.parse(readFileSync(summary, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError))
        throw error;
    }
    const evidence = parseEvidence(report, requested, name === 'setup');
    // Redact data values, not serialized JSON (backslashes in a path could
    // invalidate the document). Diagnostics are intentionally separate.
    for (const value of Object.values(evidence.statuses)) {
      if (value.reason) value.reason = redact(value.reason, locations);
    }
    const safeValue = (value) => {
      if (typeof value === 'string') return redact(value, locations);
      if (Array.isArray(value)) return value.map(safeValue);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [key, safeValue(entry)]),
        );
      return value;
    };
    evidence.commands = safeValue(evidence.commands);
    return { ...raw, stdout, stderr, ...evidence };
  }

  function create(dir, head, base) {
    const start = performance.now();
    clone(source, dir, head, base);
    return elapsed(start);
  }

  async function local(scenario, head, { full = false, suffix = '' } = {}) {
    const label = 'local ' + scenario + suffix;
    progress('Starting ' + label + '.');
    const dir = join(work, 'local-' + scenario + suffix);
    const checkoutMs = create(dir, head, full ? undefined : inputs.baseline);
    const check = await run(
      dir,
      'check',
      false,
      'pnpm',
      ['verify', ...(full ? ['--all'] : [])],
      3600,
      names,
    );
    progress('Finished ' + label + ' (exit ' + check.code + ').');
    return {
      scenario,
      mode: 'local',
      head,
      cache:
        'fresh checkout and private empty environment; see phase cache sources',
      checkoutMs,
      check,
      expected: evaluate(scenario, 'local', check),
    };
  }

  async function candidate(scenario, head, entries) {
    progress('Starting candidate ' + scenario + '.');
    const start = performance.now();
    const results = [];
    for (const name of entries) {
      progress('  Candidate ' + scenario + ': ' + name + ' setup.');
      const dir = join(work, 'candidate-' + scenario + '-' + name);
      const checkoutMs = create(dir, head);
      const setup = await run(
        dir,
        'setup',
        true,
        '/bin/bash',
        ['tools/verify/bootstrap.sh', 'setup', name, '--candidate'],
        900,
        [name],
      );
      let check = null;
      if (
        setup.code === 0 &&
        !setup.timedOut &&
        ['prepared', 'not selected'].includes(setup.statuses[name]?.status)
      ) {
        progress('  Candidate ' + scenario + ': ' + name + ' check.');
        check = await run(
          dir,
          'check',
          true,
          '/bin/bash',
          ['tools/verify/bootstrap.sh', 'run', name, '--candidate'],
          3600,
          [name],
        );
      }
      progress(
        '  Finished ' +
          name +
          ' (setup exit ' +
          setup.code +
          '; check ' +
          (check ? 'exit ' + check.code : 'not run') +
          ').',
      );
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
      stdout:
        results.find(({ name }) => name === 'integration')?.check?.stdout ?? '',
      stderr:
        results.find(({ name }) => name === 'integration')?.check?.stderr ?? '',
    };
    return {
      scenario,
      mode: 'candidate',
      head,
      cache: 'fresh checkout per entry; see phase cache sources',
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
    if (mode === 'full') {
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
    }
    runs.push(await candidate(shortScenario, inputs.representative, entries));
    if (mode === 'full')
      runs.push(
        ...(await Promise.all([
          local('overlap', inputs.representative, { suffix: '-1' }),
          local('overlap', inputs.representative, { suffix: '-2' }),
        ])),
      );
    return {
      version: 1,
      mode,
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
    const [flag, ...argv] = process.argv.slice(2);
    const shortScenario = argv[0]?.startsWith('--expect=')
      ? argv.shift().slice('--expect='.length)
      : 'representative';
    const [source, ...args] = argv;
    const mode =
      flag === '--short' ? 'short' : flag === '--full' ? 'full' : undefined;
    if (!mode || !source || args.length !== (mode === 'short' ? 2 : 5)) {
      throw new Error(
        'usage: node tools/verify/measure.mjs --short [--expect=docs-only|client-only] CHECKOUT REF RESULTS.json\n' +
          '   or: node tools/verify/measure.mjs --full CHECKOUT BASELINE BROKEN PACKAGING REPRESENTATIVE RESULTS.json',
      );
    }
    const [representative, output] = args.slice(-2);
    const [baseline, broken, packaging] = mode === 'full' ? args : [];
    const report = await measure(
      {
        source,
        baseline,
        broken,
        packaging,
        representative,
        mode,
        shortScenario,
      },
      { progress: console.error },
    );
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
