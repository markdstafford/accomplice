import { spawn } from 'node:child_process';
import {
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validGeneration } from './keychain-helper.mjs';
import {
  changelog,
  compare,
  section,
  version,
  withHistory,
} from './release-notes.mjs';
import {
  isStagedRelease,
  orderPublicReleases,
  parseTrust,
  published,
  ReleaseMismatch,
  repo,
  requireCI,
  requireImmutableRelease,
  requireNodePin,
  requireProtectedEnvironment,
  requirePublicationHistory,
  requirePublishedAssets,
  tagVersion,
  trustPath,
  verifier,
  verifierArgs,
} from './release-pipeline.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const base = '/repos/' + repo;
const sha = (value) =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const id = (value) => Number.isSafeInteger(value) && value > 0;
const object = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const boolean = (value) => typeof value === 'boolean';
const scope = ['apps/mac/src-tauri', 'tools/mac'];
const target = scope[0] + '/target';
const updateMain =
  'Run this check from up-to-date main with clean Mac release inputs.';
const runCI = 'Run full CI manually on this main commit.';
const pinFix =
  'Owner: review and correct the committed trust pins and helper generation on main.';
const predecessorFix =
  'Owner: review the published predecessor and its signed inputs before releasing.';
const rows = [
  'Main snapshot',
  'Version',
  'Remote tag',
  'Release record',
  'Changelog',
  'Full CI',
  'mac-release environment',
  'mac-publish environment',
  'Signing secret names',
  'Immutable releases',
  'Version tag rules',
  'Release trust pins',
  'Previous release metadata',
  'Previous release verification',
  'Release notes history',
];

class Issue extends Error {
  constructor(group, message) {
    super(message);
    this.group = group;
  }
}
function block(message) {
  throw new Issue(1, message);
}
function unknown(message) {
  throw new Issue(2, message);
}
function readable(condition) {
  if (!condition) unknown('GitHub returned incomplete or unreadable evidence.');
}

export class ProcessFailure extends Error {
  constructor(code, stdout = '', stderr = '') {
    super('Release check subprocess failed.');
    Object.assign(this, { code, stdout, stderr });
  }
}

// Stop the process group, including compiler children, on cancellation.
// Subprocess output is evidence only, never part of the report.
function command(program, args, { cwd, env, signal }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const buffers = [[], []];
    let bytes = 0,
      failure;
    const kill = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    signal.addEventListener('abort', kill, { once: true });
    [child.stdout, child.stderr].forEach((stream, i) =>
      stream.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes <= 16 * 1024 * 1024) buffers[i].push(chunk);
        else if (!failure) {
          failure = new ProcessFailure('output-limit');
          kill();
        }
      }),
    );
    child.on('error', (error) => {
      failure = new ProcessFailure(error.code);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', kill);
      const [stdout, stderr] = buffers.map((chunks) =>
        Buffer.concat(chunks).toString('utf8'),
      );
      if (signal.aborted) reject(signal.reason);
      else if (failure || code !== 0)
        reject(failure ?? new ProcessFailure(code, stdout, stderr));
      else resolve(stdout);
    });
  });
}

class GitHubFailure extends Issue {
  constructor(status, auth = false) {
    super(
      2,
      auth
        ? 'GitHub CLI authentication is unavailable.'
        : status === 404
          ? 'GitHub returned an unconfirmed 404.'
          : status === 403 || status === 429
            ? 'GitHub refused or rate-limited this read.'
            : status
              ? 'GitHub refused this read (HTTP ' + status + ').'
              : 'Could not read a GitHub response.',
    );
    this.status = status;
  }
}

function github(run, needsLogin) {
  async function page(path) {
    let output, failure;
    try {
      output = await run(
        'gh',
        ['api', '--hostname', 'github.com', '--include', path],
        {
          env: {
            ...process.env,
            GH_PROMPT_DISABLED: '1',
            GH_NO_UPDATE_NOTIFIER: '1',
            GH_PAGER: 'cat',
            NO_COLOR: '1',
          },
        },
      );
    } catch (error) {
      if (!(error instanceof ProcessFailure)) throw error;
      output = error.stdout;
      failure = error;
    }
    const status = Number(
      /^HTTP\/\S+\s+(\d{3})\b/.exec(output)?.[1] ??
        /\(HTTP (\d{3})\)/.exec(failure?.stderr ?? '')?.[1],
    );
    const auth =
      status === 401 ||
      failure?.code === 'ENOENT' ||
      /gh auth login|GH_TOKEN environment variable/i.test(
        failure?.stderr ?? '',
      );
    if (auth) needsLogin();
    if (failure || status !== 200) throw new GitHubFailure(status, auth);
    const separator = /\r?\n\r?\n/.exec(output);
    readable(separator);
    const headers = new Map(
      output
        .slice(0, separator.index)
        .split(/\r?\n/)
        .slice(1)
        .map((line) => {
          const i = line.indexOf(':');
          return [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()];
        }),
    );
    try {
      return {
        data: JSON.parse(output.slice(separator.index + separator[0].length)),
        headers,
      };
    } catch {
      throw new GitHubFailure();
    }
  }

  return {
    page,
    read: async (path) => (await page(path)).data,
    async list(path, key) {
      const all = [];
      let total;
      for (let number = 1; ; number++) {
        const { data, headers } = await page(
          path + (number === 1 ? '' : '&page=' + number),
        );
        const items = key ? data?.[key] : data;
        readable(Array.isArray(items));
        if (key) {
          readable(
            Number.isSafeInteger(data.total_count) && data.total_count >= 0,
          );
          total ??= data.total_count;
          readable(total === data.total_count);
        }
        all.push(...items);
        const link = headers.get('link') ?? '';
        const next = /<([^>]+)>;\s*rel="next"/.exec(link);
        if (!next) {
          readable(
            !/rel="?next\b/.test(link) &&
              (total === undefined || total === all.length),
          );
          return all;
        }
        // GitHub may link to /repositories/{id}. Preserve the original filters.
        const url = new URL(next[1]);
        readable(
          url.origin === 'https://api.github.com' &&
            url.searchParams.get('page') === String(number + 1) &&
            items.length > 0,
        );
      }
    },
  };
}

function unique(items, key) {
  readable(
    items.every(object) &&
      new Set(items.map((item) => item[key])).size === items.length,
  );
  return items;
}

async function fullCI(api, commit) {
  const runs = unique(
    await api.list(
      base +
        '/actions/workflows/ci.yml/runs?branch=main&head_sha=' +
        commit +
        '&event=workflow_dispatch&per_page=100',
      'workflow_runs',
    ),
    'id',
  );
  readable(
    runs.every(
      (run) =>
        typeof run.event === 'string' &&
        sha(run.head_sha) &&
        typeof run.head_branch === 'string',
    ),
  );
  const matches = runs.filter(
    (run) =>
      run.event === 'workflow_dispatch' &&
      run.head_sha === commit &&
      run.head_branch === 'main',
  );
  readable(
    matches.every(
      (run) =>
        id(run.id) &&
        id(run.run_number) &&
        id(run.run_attempt) &&
        typeof run.status === 'string',
    ),
  );
  const selected = matches
    .filter((run) => run.status === 'completed')
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (!selected)
    block(
      matches.length
        ? 'A manual CI run is still in progress. Wait for it to finish.'
        : 'No full manual run on this commit. ' + runCI,
    );
  const path = base + '/actions/runs/' + selected.id;
  const detail = await api.read(path);
  const sameAttempt = (run) =>
    run?.id === selected.id &&
    run.run_attempt === selected.run_attempt &&
    run.status === 'completed' &&
    run.conclusion === selected.conclusion;
  if (!sameAttempt(detail))
    unknown('The latest finished manual CI attempt changed. Rerun this check.');
  const jobs = unique(
    await api.list(
      path + '/attempts/' + detail.run_attempt + '/jobs?per_page=100',
      'jobs',
    ),
    'id',
  );
  const final = await api.read(path);
  if (!sameAttempt(final))
    unknown(
      'The manual CI attempt changed during the check. Rerun this check.',
    );
  readable(
    jobs.every(
      (job) =>
        id(job.id) &&
        id(job.run_attempt) &&
        sha(job.head_sha) &&
        typeof job.name === 'string' &&
        typeof job.status === 'string' &&
        (job.steps == null ||
          (Array.isArray(job.steps) && job.steps.every(object))),
    ),
  );
  if (jobs.some((job) => job.run_attempt !== detail.run_attempt))
    unknown(
      'GitHub returned jobs for a different CI attempt. Rerun this check.',
    );
  try {
    requireCI(detail, jobs, selected.id, commit);
    requireCI(final, jobs, selected.id, commit);
  } catch {
    block(
      'The latest finished manual CI did not pass all required work. Fix the failing or skipped jobs and run full CI again.',
    );
  }
  return (
    'Run ' +
    selected.id +
    ', attempt ' +
    detail.run_attempt +
    ', passed all required checks.'
  );
}

async function environment(api, name) {
  const path = base + '/environments';
  try {
    const details = await api.read(path + '/' + name);
    readable(object(details));
    return details;
  } catch (error) {
    if (error.status !== 404) throw error;
    const environments = unique(
      await api.list(path + '?per_page=100', 'environments'),
      'name',
    );
    readable(environments.every((entry) => typeof entry.name === 'string'));
    if (environments.some((entry) => entry.name === name)) throw error;
    return null;
  }
}

async function environmentPolicy(api, name, details) {
  const fix =
    'Owner: configure ' +
    name +
    ' for only the main branch with owner approval and no admin bypass.';
  if (details === null) block('Environment is missing. ' + fix);
  const path = base + '/environments/' + name;
  // An explicit disabled custom policy already proves a mismatch.
  const branch = details.deployment_branch_policy;
  if (branch === null || branch?.custom_branch_policies === false)
    block('Environment policy does not match. ' + fix);
  const policies = unique(
    await api.list(
      path + '/deployment-branch-policies?per_page=100',
      'branch_policies',
    ),
    'id',
  );
  readable(
    object(branch) &&
      boolean(branch.custom_branch_policies) &&
      boolean(branch.protected_branches) &&
      boolean(details.can_admins_bypass) &&
      Array.isArray(details.protection_rules) &&
      details.protection_rules.every(
        (rule) =>
          object(rule) &&
          typeof rule.type === 'string' &&
          (rule.type !== 'required_reviewers' ||
            (Array.isArray(rule.reviewers) &&
              rule.reviewers.every(
                (reviewer) =>
                  object(reviewer) &&
                  typeof reviewer.type === 'string' &&
                  (reviewer.type !== 'User' ||
                    typeof reviewer.reviewer?.login === 'string'),
              ))),
      ) &&
      policies.every(
        (policy) =>
          id(policy.id) &&
          typeof policy.name === 'string' &&
          typeof policy.type === 'string',
      ),
  );
  try {
    requireProtectedEnvironment(name, (url) =>
      url === path
        ? details
        : { total_count: policies.length, branch_policies: policies },
    );
  } catch {
    block('Environment policy does not match. ' + fix);
  }
  return 'Main only, owner approval, no admin bypass.';
}

async function tagRules(api) {
  const listed = unique(
    await api.list(
      base + '/rulesets?targets=tag&includes_parents=true&per_page=100',
    ),
    'id',
  );
  readable(
    listed.every(
      (rule) =>
        id(rule.id) &&
        typeof rule.target === 'string' &&
        typeof rule.enforcement === 'string',
    ),
  );
  const active = listed.filter(
    (rule) => rule.target === 'tag' && rule.enforcement === 'active',
  );
  const details = await Promise.allSettled(
    active.map(({ id }) =>
      api.read(base + '/rulesets/' + id + '?includes_parents=true'),
    ),
  );
  let creation = false,
    retention = false;
  for (const [i, result] of details.entries()) {
    if (result.status === 'rejected') throw result.reason;
    const rule = result.value;
    const ref = rule?.conditions?.ref_name;
    readable(
      rule?.id === active[i].id &&
        rule.target === 'tag' &&
        rule.enforcement === 'active' &&
        Array.isArray(ref?.include) &&
        Array.isArray(ref.exclude) &&
        [...ref.include, ...ref.exclude].every(
          (pattern) => typeof pattern === 'string',
        ) &&
        Array.isArray(rule.rules) &&
        rule.rules.every((r) => typeof r?.type === 'string') &&
        Array.isArray(rule.bypass_actors) &&
        rule.bypass_actors.every(
          (actor) =>
            typeof actor?.actor_type === 'string' &&
            (actor.actor_id === null || id(actor.actor_id)),
        ),
    );
    if (
      ref.include.length !== 1 ||
      ref.include[0] !== 'refs/tags/v*' ||
      ref.exclude.length
    )
      continue;
    const types = rule.rules
      .map((r) => r.type)
      .sort()
      .join(',');
    const [actor] = rule.bypass_actors;
    creation ||=
      types === 'creation' &&
      rule.bypass_actors.length === 1 &&
      actor.actor_type === 'RepositoryRole' &&
      actor.actor_id === 5 &&
      (actor.bypass_mode === undefined || actor.bypass_mode === 'always');
    retention ||=
      types === 'deletion,non_fast_forward,update' &&
      !rule.bypass_actors.length;
  }
  if (!creation || !retention)
    block(
      'Required tag rules are missing or differ. Owner: configure separate active v* rules for admin-only creation and no movement or deletion.',
    );
  return 'Only admins can create version tags; version tags cannot move or be deleted.';
}

async function committed(api, commit, file) {
  const ref = '?ref=' + commit;
  let content;
  try {
    content = await api.read(base + '/contents/' + file + ref);
  } catch (error) {
    if (error.status !== 404) throw error;
    const parent = file.slice(0, file.lastIndexOf('/') + 1);
    const entries = unique(
      await api.list(base + '/contents/' + parent.replace(/\/$/, '') + ref),
      'path',
    );
    readable(
      entries.length < 1000 &&
        entries.every((entry) => typeof entry.path === 'string'),
    );
    if (entries.some((entry) => entry.path === file)) throw error;
    return null;
  }
  readable(
    content?.type === 'file' &&
      content.encoding === 'base64' &&
      typeof content.content === 'string' &&
      Number.isSafeInteger(content.size),
  );
  const encoded = content.content.replace(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  readable(
    bytes.toString('base64') === encoded && bytes.length === content.size,
  );
  return bytes.toString('utf8');
}

function trustPins(source, marker) {
  const trust = parseTrust(source);
  requireNodePin(trust);
  const pins = [
    'helperGeneration',
    'helperSha256',
    'helperUrl',
    'nodeCdhash',
    'signingLeaf',
    'updaterPublicKey',
  ];
  // Validate the minisign public-key encoding even when Cargo cannot run.
  const base64 = (value) => {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value)
      throw new Error('Invalid encoding.');
    return bytes;
  };
  const [comment, key, ...extra] = new TextDecoder('utf-8', { fatal: true })
    .decode(base64(trust.updaterPublicKey.trim()))
    .trimEnd()
    .split(/\r?\n/);
  const decoded = base64(key);
  if (
    Object.keys(trust).some((key) => !pins.includes(key)) ||
    !comment.startsWith('untrusted comment: ') ||
    extra.length ||
    typeof trust.helperUrl !== 'string' ||
    decoded.length !== 42 ||
    !decoded.subarray(0, 2).equals(Buffer.from('Ed')) ||
    !validGeneration(marker.trim()) ||
    trust.helperGeneration !== Number(marker.trim())
  )
    throw new Error('Invalid trust inputs.');
}

async function matchedInputs(run, commit) {
  try {
    const git = (...args) =>
      run('git', [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        ...args,
      ]);
    const trees = (ref) =>
      Promise.all(
        scope.map(async (path) =>
          (await git('rev-parse', '--verify', ref + ':' + path)).trim(),
        ),
      );
    const local = await trees('HEAD');
    if (
      (await trees(commit)).some((tree, i) => tree !== local[i]) ||
      (await git(
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none',
        '--',
        ...scope,
        ':(exclude)' + target,
      )) ||
      (await git('ls-files', '-v', '--', ...scope))
        .split('\n')
        .some((line) => line && !line.startsWith('H '))
    )
      throw new Error('Local inputs differ.');
  } catch {
    unknown(updateMain);
  }
}

function temporaryDirectory(checkout) {
  for (const parent of [tmpdir(), '/tmp']) {
    try {
      const real = realpathSync(parent);
      const below = relative(checkout, real);
      if (below === '..' || below.startsWith('../') || isAbsolute(below))
        return mkdtempSync(join(real, 'accomplice-release-check-'));
    } catch {
      // Try the alternate temp root without using the checkout.
    }
  }
  unknown('No private temporary directory is available outside the checkout.');
}

async function prepareVerifier(run, checkout, commit, scratch, findBinary) {
  await matchedInputs(run, commit);
  const output = join(checkout, target);
  const binary = join(checkout, verifier);
  for (const path of [output, join(output, 'debug')]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory())
      unknown('The verifier target is not a local build directory.');
  }
  let build;
  try {
    build = await run(
      'cargo',
      [
        'build',
        '--locked',
        '-p',
        'accomplice-release-feed',
        '--target-dir',
        output,
        '--message-format=json',
      ],
      {
        cwd: join(checkout, scope[0]),
        env: { ...process.env, TMPDIR: scratch, CARGO_BUILD_BUILD_DIR: output },
      },
    );
  } catch (error) {
    unknown(
      error.code === 'ENOENT'
        ? 'Install Cargo to build the release verifier.'
        : 'The locked Cargo build of the release verifier failed.',
    );
  }
  try {
    if (
      !build.split('\n').some((line) => {
        try {
          const message = JSON.parse(line);
          return (
            message.reason === 'compiler-artifact' &&
            message.executable === binary &&
            message.target?.name === 'accomplice-release-feed' &&
            message.target?.kind?.includes('bin')
          );
        } catch {
          return false;
        }
      }) ||
      !findBinary(binary)
    )
      throw new Error('No matching Cargo output.');
  } catch {
    unknown('Cargo did not produce the expected local verifier.');
  }
  await matchedInputs(run, commit);
  return binary;
}

async function remoteCommit(api, tag, commit) {
  const matches = await remoteTags(api, tag);
  const match = matches.find((entry) => entry.ref === 'refs/tags/' + tag);
  if (!match) throw new ReleaseMismatch('The published tag is missing.');
  let pointer = match.object;
  const seen = new Set();
  while (pointer?.type === 'tag') {
    readable(sha(pointer.sha) && !seen.has(pointer.sha) && seen.size < 32);
    const tagObject = await api.read(base + '/git/tags/' + pointer.sha);
    readable(tagObject?.sha === pointer.sha);
    seen.add(pointer.sha);
    pointer = tagObject.object;
  }
  readable(sha(pointer?.sha) && typeof pointer.type === 'string');
  if (pointer.type !== 'commit' || pointer.sha !== commit)
    throw new ReleaseMismatch(
      'The remote tag does not resolve to the signed commit.',
    );
}

async function remoteTags(api, tag) {
  const matches = unique(
    await api.list(base + '/git/matching-refs/tags/' + tag + '?per_page=100'),
    'ref',
  );
  readable(matches.every((entry) => typeof entry.ref === 'string'));
  return matches;
}

async function verifyFile(run, binary, dir, trust, tag, image) {
  try {
    const result = JSON.parse(
      await run(binary, verifierArgs(dir, trust, tag, image)),
    );
    if (
      !object(result) ||
      !sha(result.commit) ||
      result.tag !== 'v' + result.version ||
      !Array.isArray(result.notes) ||
      !result.notes.length ||
      !result.notes.every(
        (note) =>
          object(note) &&
          typeof note.version === 'string' &&
          typeof note.date === 'string' &&
          Array.isArray(note.bullets) &&
          note.bullets.every((bullet) => typeof bullet === 'string'),
      ) ||
      !(
        result.omittedThrough === null ||
        typeof result.omittedThrough === 'string'
      ) ||
      !id(result.image?.length) ||
      result.image.length > 2 * 1024 * 1024 * 1024
    )
      unknown('The built verifier did not return usable release metadata.');
    return result;
  } catch (error) {
    if (
      error instanceof ProcessFailure &&
      error.code === 1 &&
      error.stderr.trim() ===
        'Release verification refused: check the trust pins, signature, version and image.'
    )
      throw new ReleaseMismatch(
        image
          ? 'The signed DMG failed verification.'
          : 'The signed manifest failed verification.',
      );
    if (error instanceof Issue) throw error;
    unknown(
      'The built release verifier could not run or its output could not be read.',
    );
  }
}

const readChangelog = async (api, commit, candidate) => {
  const source = await committed(api, commit, 'CHANGELOG.md');
  try {
    const entries = changelog(source);
    section(entries, candidate);
    return entries;
  } catch {
    block(
      'No valid approved ' +
        candidate +
        ' entry. Add or correct dated release notes on main.',
    );
  }
};

async function releaseList(api) {
  const all = unique(await api.list(base + '/releases?per_page=100'), 'id');
  readable(
    all.every(
      (r) =>
        id(r.id) &&
        typeof r.tag_name === 'string' &&
        boolean(r.draft) &&
        boolean(r.prerelease),
    ),
  );
  return all;
}

async function latestRelease(api, all) {
  let ordered;
  try {
    ordered = orderPublicReleases(all);
  } catch {
    unknown('The published stable release order could not be determined.');
  }
  if (!ordered.length)
    unknown(
      'No published stable release was found; this check has no seed path.',
    );
  const latest = await api.read(base + '/releases/latest');
  if (
    latest?.id !== ordered[0].id ||
    latest.tag_name !== ordered[0].tag_name ||
    latest.draft !== false ||
    latest.prerelease !== false
  )
    unknown('GitHub’s latest release disagrees with the stable release order.');
  return { latest, ordered, previous: tagVersion(latest.tag_name) };
}

async function releaseRecord(api, tag, all, commit) {
  const records = all.filter((r) => r.tag_name === tag);
  if (records.length > 1 || records.some((r) => !r.draft))
    block(
      'A conflicting release record uses this tag. Choose an unused version.',
    );
  if (records.length) {
    if (!commit)
      unknown('The main SHA is needed to check the existing draft marker.');
    readable(records[0].body === null || typeof records[0].body === 'string');
    if (!isStagedRelease(records[0], tag, commit))
      block(
        'An unrelated draft uses this tag. Owner: review the draft or choose an unused version.',
      );
    return 'The existing draft matches the workflow’s staging marker.';
  }
  const { data, headers } = await api.page(base);
  const oauth = headers.get('x-oauth-scopes');
  if (
    data?.permissions?.push !== true ||
    (oauth !== undefined &&
      !oauth.split(/,\s*/).some((s) => s === 'repo' || s === 'public_repo'))
  )
    unknown('The current GitHub login does not establish draft visibility.');
  return 'No release or draft uses this tag.';
}

function report(candidate, commit, results, login) {
  const ready = results.every(({ group }) => group === 0);
  const lines = [
    (ready ? 'Ready' : 'Not ready') +
      ': v' +
      candidate +
      ' on main' +
      (commit ? ' at ' + commit : ''),
  ];
  for (const [group, title] of [
    'Ready',
    'Blocking',
    "Couldn't check",
  ].entries()) {
    const entries = results.flatMap((result, i) =>
      result.group === group ? ['- ' + rows[i] + ': ' + result.message] : [],
    );
    lines.push('', title, ...(entries.length ? entries : ['None']));
  }
  if (login)
    lines.push(
      '',
      'Install GitHub CLI or sign in using the normal gh auth login setup.',
    );
  return { code: ready ? 0 : 1, output: lines.join('\n') };
}

export async function releaseCheck(
  args,
  {
    execute = command,
    fetchAsset,
    checkout = root,
    findBinary = (path) =>
      realpathSync(path) === path && lstatSync(path).isFile(),
    interrupt,
    timeoutMs = 600_000,
  } = {},
) {
  const [candidate] = args;
  try {
    if (args.length !== 1) throw new Error('Expected one version.');
    version(candidate);
  } catch {
    return { code: 2, output: 'Usage: pnpm release:check MAJOR.MINOR.PATCH' };
  }

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = interrupt
    ? AbortSignal.any([deadline.signal, interrupt])
    : deadline.signal;
  const stopped = () =>
    interrupt?.aborted
      ? 'Interrupted before this check finished.'
      : 'The release check reached its time limit.';
  const run = (program, args, options = {}) => {
    signal.throwIfAborted();
    return execute(program, args, { cwd: checkout, signal, ...options });
  };
  let login = false;
  let scratch;
  const api = github(run, () => {
    login = true;
  });
  // Capture failures on shared reads immediately. Dependent rows use take()
  // to distinguish failed reads from a check that proved a blocker.
  const capture = async (work) => {
    try {
      signal.throwIfAborted();
      return { value: await work() };
    } catch (error) {
      return { error };
    }
  };
  function take(result) {
    if ('error' in result) throw result.error;
    return result.value;
  }
  function need(value, reason) {
    if (value === undefined) unknown(reason);
    return value;
  }
  const results = rows.map(() => ({
    group: 2,
    message: 'No evidence was available.',
  }));
  const check = async (index, work) => {
    try {
      const { message, value } = await work();
      signal.throwIfAborted();
      results[index] = { group: 0, message };
      return value;
    } catch (error) {
      results[index] =
        error instanceof Issue && (error.group === 1 || !signal.aborted)
          ? { group: error.group, message: error.message }
          : {
              group: 2,
              message: signal.aborted
                ? stopped()
                : 'Could not read or validate the required evidence.',
            };
    }
  };
  const ready = (message, value) => ({ message, value });
  const tag = 'v' + candidate;
  const branch = () => api.read(base + '/branches/main');
  const first = capture(branch);
  const commit = first.then(({ value }) =>
    sha(value?.commit?.sha) ? value.commit.sha : undefined,
  );
  const requireCommit = async () =>
    need(await commit, 'Could not determine the main commit.');
  const releases = capture(() => releaseList(api));
  const publication = capture(async () =>
    latestRelease(api, take(await releases)),
  );
  // Do not wait for GitHub's release, CI or policy reads before building.
  const binary = capture(async () => {
    const main = await requireCommit();
    try {
      checkout = realpathSync(checkout);
      scratch = temporaryDirectory(checkout);
    } catch {
      unknown(
        'Could not create a private temporary directory outside the checkout.',
      );
    }
    return prepareVerifier(run, checkout, main, scratch, findBinary);
  });
  const signing = capture(() => environment(api, 'mac-release'));
  try {
    const notes = check(4, async () => {
      const entries = await readChangelog(
        api,
        await requireCommit(),
        candidate,
      );
      return ready('Approved dated release notes are on main.', entries);
    });
    const pins = check(11, async () => {
      const main = await requireCommit();
      // Await both inputs even if one fails.
      const [source, marker] = await Promise.all([
        capture(() => committed(api, main, trustPath)),
        capture(() =>
          committed(api, main, 'tools/mac/keychain-helper-generation.txt'),
        ),
      ]);
      const json = take(source),
        generation = take(marker);
      try {
        trustPins(json, generation);
      } catch {
        block('Invalid committed release trust inputs. ' + pinFix);
      }
      return ready('Committed pins and helper generation validate.', json);
    });
    const metadata = check(12, async () => {
      const basis = take(await publication);
      const { latest } = basis;
      const assetsReadable =
        Array.isArray(latest.assets) &&
        latest.assets.every((asset) => typeof asset?.name === 'string');
      try {
        if (boolean(latest.immutable)) requireImmutableRelease(latest);
        if (assetsReadable) requirePublishedAssets(latest);
      } catch (error) {
        if (!(error instanceof ReleaseMismatch)) throw error;
        block(
          latest.tag_name +
            ' is not immutable or lacks the exact required asset set. ' +
            predecessorFix,
        );
      }
      readable(boolean(latest.immutable) && assetsReadable);
      return ready(
        latest.tag_name +
          ' is immutable and has Accomplice.dmg and update.json.',
        basis,
      );
    });
    const prior = check(13, async () => {
      const [basis, trust, built] = await Promise.all([metadata, pins, binary]);
      const { latest, ordered } = need(
        basis,
        'Needs ready previous release metadata.',
      );
      need(trust, 'Needs valid committed release trust pins.');
      const executable = take(built);
      // Metadata reads may have outlasted Cargo. Recheck before using it.
      await matchedInputs(run, await requireCommit());
      const trustFile = join(scratch, 'trust.json');
      writeFileSync(trustFile, trust, { mode: 0o600, flag: 'wx' });
      try {
        const manifest = await published(latest, trustFile, scratch, true, {
          verify: (...args) => verifyFile(run, executable, ...args),
          checkTag: (tag, commit) => remoteCommit(api, tag, commit),
          fetchAsset,
          signal,
        });
        requirePublicationHistory(manifest, ordered);
        return ready(
          latest.tag_name +
            ' passed signed manifest, tag, notes history and DMG verification.',
          manifest,
        );
      } catch (error) {
        if (error instanceof ReleaseMismatch)
          block(error.message + ' ' + predecessorFix);
        if (error instanceof Issue) throw error;
        unknown(
          'Could not read the bounded predecessor assets or complete verification.',
        );
      }
    });
    await Promise.all([
      check(1, async () => {
        const { previous } = take(await publication);
        if (compare(candidate, previous) <= 0)
          block(
            candidate +
              ' is not newer than ' +
              previous +
              '. Choose a newer stable version.',
          );
        return ready(
          candidate +
            ' is newer than the latest published version, ' +
            previous +
            '.',
        );
      }),
      check(2, async () => {
        const refs = await remoteTags(api, tag);
        if (refs.some(({ ref }) => ref === 'refs/tags/' + tag))
          block('The remote tag is already in use. Choose an unused version.');
        return ready('The exact tag ' + tag + ' is unused.');
      }),
      check(3, async () =>
        ready(
          await releaseRecord(api, tag, take(await releases), await commit),
        ),
      ),
      check(5, async () => ready(await fullCI(api, await requireCommit()))),
      check(6, async () =>
        ready(await environmentPolicy(api, 'mac-release', take(await signing))),
      ),
      check(7, async () =>
        ready(
          await environmentPolicy(
            api,
            'mac-publish',
            await environment(api, 'mac-publish'),
          ),
        ),
      ),
      check(8, async () => {
        if ((await signing).value === null)
          unknown('The mac-release environment is missing.');
        const secrets = unique(
          await api.list(
            base + '/environments/mac-release/secrets?per_page=100',
            'secrets',
          ),
          'name',
        );
        readable(secrets.every(({ name }) => typeof name === 'string'));
        const missing = [
          'MAC_SIGNING_P12',
          'MAC_SIGNING_PASSWORD',
          'TAURI_SIGNING_PRIVATE_KEY',
        ].filter((name) => !secrets.some((secret) => secret.name === name));
        if (missing.length)
          block(
            'Required names are missing. Owner: set ' +
              missing.join(', ') +
              ' in mac-release.',
          );
        return ready('All required signing secret names are present.');
      }),
      check(9, async () => {
        const setting = await api.read(base + '/immutable-releases');
        readable(boolean(setting?.enabled));
        if (!setting.enabled)
          block(
            'Disabled. Owner: enable immutable releases in repository settings.',
          );
        return ready('Enabled.');
      }),
      check(10, async () => ready(await tagRules(api))),
      check(14, async () => {
        const entries = need(await notes, 'Needs approved candidate notes.');
        const manifest = need(
          await prior,
          'Needs verified previous release notes and history.',
        );
        try {
          withHistory({ version: candidate }, entries, manifest);
        } catch {
          block(
            'Candidate notes do not preserve the signed release history. Restore the published entries and use a newer approved version.',
          );
        }
        return ready('Candidate notes preserve the published release history.');
      }),
      prior,
    ]);

    await check(0, async () => {
      const { value: start } = await first;
      const { value: end } = await capture(branch);
      const original = await commit;
      const moved =
        original && sha(end?.commit?.sha) && end.commit.sha !== original;
      if (start?.protected === false || end?.protected === false)
        block(
          'Owner: restore protection on main before releasing.' +
            (moved ? ' Rerun on the new tip.' : ''),
        );
      if (moved) block('Main moved during the check. Rerun on the new tip.');
      if (
        !original ||
        end?.commit?.sha !== original ||
        start?.protected !== true ||
        end.protected !== true
      )
        unknown(
          'Could not confirm the same protected main commit in both reads.',
        );
      return ready('Both reads confirm the same protected main commit.');
    });
  } finally {
    clearTimeout(timer);
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        results[13] = {
          group: 2,
          message: 'Could not remove the private temporary verification files.',
        };
      }
    }
  }
  return report(candidate, await commit, results, login);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const result = await releaseCheck(process.argv.slice(2), {
      interrupt: controller.signal,
    });
    console.log(result.output);
    process.exitCode = result.code;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
