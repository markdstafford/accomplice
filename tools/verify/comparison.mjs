import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const upstream = 'https://github.com/markdstafford/accomplice.git';
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export class Blocked extends Error {}
export class CheckFailed extends Error {
  constructor(check, code, diagnostics) {
    super(check);
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export function gitResult(cwd, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.error)
    throw new Blocked('Git could not run: ' + result.error.message);
  return result;
}

export function git(cwd, args, options) {
  const result = gitResult(cwd, args, options);
  if (result.status !== 0) {
    throw new Blocked(
      'Git ' +
        args[0] +
        ' failed: ' +
        (result.stderr.trim() || result.signal || result.status),
    );
  }
  return result.stdout;
}

export function commit(cwd, ref) {
  if (!ref) throw new Blocked('missing comparison commit');
  return git(cwd, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  ]).trim();
}

export function mergeBase(cwd, base, head) {
  return git(cwd, ['merge-base', base, head]).trim();
}

const paths = (nul) => nul.split('\0').filter(Boolean);

export function dirtyPaths(cwd) {
  const records = paths(
    git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  );
  const dirty = [];
  for (let i = 0; i < records.length; i++) {
    const status = records[i].slice(0, 2);
    const path = records[i].slice(3);
    const from = /[RC]/.test(status) ? records[++i] : undefined;
    dirty.push({ status, path, ...(from === undefined ? {} : { from }) });
  }
  return dirty;
}

// Treat an apparent rename as deletion plus addition so both names participate.
export function changedPaths(cwd, base, head, dirty) {
  const diff = (args) =>
    paths(
      git(cwd, ['diff', '--name-only', '--no-renames', '-z', ...args, '--']),
    );
  return [
    ...new Set([
      ...diff([base, head]),
      ...(dirty
        ? [
            ...diff(['--cached', head]),
            ...diff([]),
            ...dirty.flatMap(({ path, from }) =>
              from === undefined ? [path] : [from, path],
            ),
          ]
        : []),
    ]),
  ];
}

export function reportTree(dirty) {
  console.log('Working tree: ' + (dirty.length ? 'dirty' : 'clean'));
  for (const { status, path, from } of dirty) {
    console.log(
      '  ' +
        status +
        ' ' +
        (from === undefined ? '' : JSON.stringify(from) + ' -> ') +
        JSON.stringify(path),
    );
  }
}

export function localComparison(cwd, full) {
  const head = commit(cwd, 'HEAD');
  const dirty = dirtyPaths(cwd);
  reportTree(dirty);
  if (full) return { source: '--all', head, full };
  const remote = 'refs/remotes/origin/main';
  const exists = gitResult(cwd, ['show-ref', '--verify', '--quiet', remote]);
  if (![0, 1].includes(exists.status))
    throw new Blocked('could not read ' + remote + ': ' + exists.stderr.trim());
  const source = exists.status === 0 ? remote : 'refs/heads/main';
  const tip = commit(cwd, source);
  const base = mergeBase(cwd, tip, head);
  return { source, tip, head, base, packageBase: base, dirty };
}

function cleanHead(cwd, { detached = false } = {}) {
  const dirty = dirtyPaths(cwd);
  reportTree(dirty);
  if (dirty.length) throw new Blocked('a clean checkout is required');
  if (
    detached &&
    gitResult(cwd, ['symbolic-ref', '--quiet', 'HEAD']).status !== 1
  ) {
    throw new Blocked('candidate checkout must have a detached HEAD');
  }
  return commit(cwd, 'HEAD');
}

function explicitCommit(cwd, sha) {
  if (!shaPattern.test(sha ?? '') || commit(cwd, sha) !== sha) {
    throw new Blocked('expected a resolved comparison commit SHA');
  }
  return sha;
}

export function ciComparison(cwd, env) {
  const head = cleanHead(cwd);
  const event = env.GITHUB_EVENT_NAME;
  if (
    !['pull_request', 'push', 'schedule', 'workflow_dispatch'].includes(event)
  ) {
    throw new Blocked('unknown CI event');
  }
  if (explicitCommit(cwd, env.VERIFY_HEAD) !== head) {
    throw new Blocked('CI check commit does not match HEAD');
  }
  const mode = env.VERIFY_MODE;
  if (
    mode !== 'affected' &&
    (mode !== 'bootstrap' || event === 'pull_request')
  ) {
    throw new Blocked('invalid CI comparison mode');
  }
  const base =
    mode === 'affected' ? explicitCommit(cwd, env.VERIFY_NX_BASE) : undefined;
  if (base) mergeBase(cwd, base, head);
  const packageBase =
    event === 'pull_request'
      ? explicitCommit(cwd, env.VERIFY_PACKAGE_BASE)
      : undefined;
  if (packageBase && mergeBase(cwd, packageBase, head) !== packageBase) {
    throw new Blocked('CI PR package base is not an ancestor of HEAD');
  }
  return {
    source: 'CI explicit comparison',
    event,
    head,
    base,
    packageBase,
    full: !base,
  };
}

export function reportComparison({ source, tip, base, head, packageBase }) {
  console.log(
    'Comparison: ' +
      source +
      '; tip=' +
      (tip ?? '-') +
      '; base=' +
      (base ?? '-') +
      '; head=' +
      head +
      '; package-base=' +
      (packageBase ?? '-'),
  );
}

export function fetchPublicMain(cwd, env) {
  // A URL refspec without a destination writes FETCH_HEAD only.
  const fetchEnv = {
    PATH: env.PATH,
    HOME: env.HOME,
    TMPDIR: env.TMPDIR,
    XDG_CONFIG_HOME: env.HOME,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  };
  const config = git(cwd, ['config', '--local', '--name-only', '--list'], {
    env: fetchEnv,
  });
  if (/^(?:url\.|http\.|include(?:if)?\.)/im.test(config)) {
    throw new Blocked(
      'remove local Git URL, HTTP, or include overrides before fetching public main',
    );
  }
  git(
    cwd,
    [
      '-c',
      'credential.helper=',
      '-c',
      'core.askPass=',
      '-c',
      'http.followRedirects=false',
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'fetch.writeCommitGraph=false',
      '-c',
      'maintenance.auto=false',
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-recurse-submodules',
      '--no-auto-maintenance',
      upstream,
      'refs/heads/main',
    ],
    { env: fetchEnv, timeout: 90_000 },
  );
  return commit(cwd, 'FETCH_HEAD');
}

export function candidateComparison(
  cwd,
  group,
  phase,
  state,
  env,
  fetchMain = fetchPublicMain,
) {
  const head = cleanHead(cwd, { detached: true });
  const file = join(state, 'candidate-' + group + '.json');
  let tip;
  let base;
  if (phase === 'setup') {
    try {
      tip = explicitCommit(cwd, fetchMain(cwd, env));
      base = mergeBase(cwd, tip, head);
    } catch (error) {
      throw new Blocked(
        'candidate comparison setup: fix connectivity to public main or checkout history and rerun setup. ' +
          error.message,
      );
    }
  } else {
    try {
      const record = JSON.parse(readFileSync(file, 'utf8'));
      if (
        record.version !== 1 ||
        record.group !== group ||
        record.head !== head
      )
        throw new Error('mismatched record');
      tip = explicitCommit(cwd, record.tip);
      base = explicitCommit(cwd, record.base);
      if (mergeBase(cwd, tip, head) !== base)
        throw new Error('wrong merge base');
    } catch (error) {
      throw new Blocked(
        'candidate comparison record is missing, invalid, or stale; rerun setup for ' +
          group +
          ': ' +
          error.message,
      );
    }
  }
  return { source: upstream, tip, head, base, packageBase: base };
}

export function atomicJSON(file, value) {
  const temporary = file + '-' + randomUUID();
  writeFileSync(temporary, JSON.stringify(value) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  renameSync(temporary, file);
}

export function recordCandidate(state, group, { head, tip, base }) {
  atomicJSON(join(state, 'candidate-' + group + '.json'), {
    version: 1,
    group,
    head,
    tip,
    base,
  });
}
