import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ProcessFailure, releaseCheck } from './release-check.mjs';
import { repo, stagedReleaseMarker } from './release-pipeline.mjs';

const sha = 'a'.repeat(40);
const priorSha = 'b'.repeat(40);
const tagObject = 'c'.repeat(40);
const base = '/repos/' + repo;
const candidate = '1.0.2';
const tag = 'v' + candidate;
const predecessor = 'v1.0.1';
const refusal =
  'Release verification refused: check the trust pins, signature, version and image.';
const hidden = 'fixture-private-subprocess-output';
const approved = [
  '# Changelog',
  '',
  '## 1.0.2 — 2027-01-02',
  '- Candidate notes.',
  '',
  '## 1.0.1 — 2027-01-01',
  '- Earlier notes.',
  '',
].join('\n');

const publicKey = Buffer.from(
  'untrusted comment: fixture key\n' +
    Buffer.concat([Buffer.from('Ed'), Buffer.alloc(40, 7)]).toString('base64') +
    '\n',
).toString('base64');
const pins = {
  updaterPublicKey: publicKey,
  signingLeaf: 'd'.repeat(40),
  nodeCdhash: 'e'.repeat(40),
  helperUrl: 'https://example.invalid/helper',
  helperSha256: 'f'.repeat(64),
  helperGeneration: 1,
};
const release = {
  id: 10,
  tag_name: predecessor,
  draft: false,
  prerelease: false,
  immutable: true,
  body: '- Earlier notes\\.',
  assets: [{ name: 'Accomplice.dmg' }, { name: 'update.json' }],
};
const manifest = {
  version: '1.0.1',
  tag: predecessor,
  commit: priorSha,
  image: { length: 3 },
  omittedThrough: null,
  notes: [
    { version: '1.0.1', date: '2027-01-01', bullets: ['Earlier notes.'] },
  ],
};
const ci = {
  id: 200,
  run_attempt: 2,
  run_number: 100,
  path: '.github/workflows/ci.yml',
  repository: { full_name: repo },
  head_repository: { full_name: repo },
  head_sha: sha,
  head_branch: 'main',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
};
const steps = [
  'Run selected macOS service and Rust checks',
  'Check packaged arm64 app and service with disposable signing',
  'Confirm full Mac qualification ran',
].map((name) => ({ name, status: 'completed', conclusion: 'success' }));
const job = {
  id: 8,
  name: 'Common checks',
  run_attempt: 2,
  head_sha: sha,
  status: 'completed',
  conclusion: 'success',
};
const native = { ...job, id: 9, name: 'macOS native checks', steps };
const environment = {
  deployment_branch_policy: {
    custom_branch_policies: true,
    protected_branches: false,
  },
  can_admins_bypass: false,
  protection_rules: [
    {
      type: 'required_reviewers',
      reviewers: [{ type: 'User', reviewer: { login: repo.split('/')[0] } }],
    },
  ],
};
const rule = { id: 21, target: 'tag', enforcement: 'active', name: 'Anything' };
const create = {
  ...rule,
  conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
  rules: [{ type: 'creation' }],
  bypass_actors: [
    { actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'always' },
  ],
};
const retain = {
  ...create,
  id: 22,
  bypass_actors: [],
  rules: ['update', 'non_fast_forward', 'deletion'].map((type) => ({ type })),
};
const branch = { protected: true, commit: { sha } };
const counted = (key, entries) => ({
  total_count: entries.length,
  [key]: entries,
});
const content = (text) => ({
  type: 'file',
  encoding: 'base64',
  size: Buffer.byteLength(text),
  content: Buffer.from(text).toString('base64'),
});
const http = (body, headers = '', status = 200) =>
  'HTTP/2.0 ' +
  status +
  ' fixture\r\n' +
  headers +
  '\r\n\r\n' +
  JSON.stringify(body);
const refused = (status) => () => {
  throw new ProcessFailure(1, '', hidden + ' (HTTP ' + status + ')');
};
const mainPath = '/branches/main';
const notesPath = '/contents/CHANGELOG.md?ref=' + sha;
const pinsPath = '/contents/tools/mac/release-trust.json?ref=' + sha;
const releasesPath = '/releases?per_page=100';
const ciPath =
  '/actions/workflows/ci.yml/runs?branch=main&head_sha=' +
  sha +
  '&event=workflow_dispatch&per_page=100';
const runPath = '/actions/runs/' + ci.id;
const jobsPath = runPath + '/attempts/2/jobs?per_page=100';
const rulesPath = '/rulesets?targets=tag&includes_parents=true&per_page=100';
const createPath = '/rulesets/' + create.id + '?includes_parents=true';
const retainPath = '/rulesets/' + retain.id + '?includes_parents=true';
const namesPath = '/environments/mac-release/secrets?per_page=100';
const names = [
  'MAC_SIGNING_P12',
  'MAC_SIGNING_PASSWORD',
  'TAURI_SIGNING_PRIVATE_KEY',
].map((name) => ({ name }));
const refs = (tag) => '/git/matching-refs/tags/' + tag + '?per_page=100';
const fixtures = {
  [mainPath]: branch,
  [notesPath]: content(approved),
  [pinsPath]: content(JSON.stringify(pins)),
  ['/contents/tools/mac/keychain-helper-generation.txt?ref=' + sha]:
    content('1\n'),
  [releasesPath]: [release],
  '/releases/latest': release,
  '': { permissions: { push: true } },
  [refs(tag)]: [{ ref: 'refs/tags/v1.0.20' }],
  [refs(predecessor)]: [
    {
      ref: 'refs/tags/' + predecessor,
      object: { type: 'tag', sha: tagObject },
    },
  ],
  ['/git/tags/' + tagObject]: {
    sha: tagObject,
    object: { type: 'commit', sha: priorSha },
  },
  [ciPath]: counted('workflow_runs', [ci]),
  [runPath]: ci,
  [jobsPath]: counted('jobs', [job, native]),
  '/environments/mac-release': environment,
  '/environments/mac-publish': environment,
  '/environments/mac-release/deployment-branch-policies?per_page=100': counted(
    'branch_policies',
    [{ id: 30, type: 'branch', name: 'main' }],
  ),
  '/environments/mac-publish/deployment-branch-policies?per_page=100': counted(
    'branch_policies',
    [{ id: 31, type: 'branch', name: 'main' }],
  ),
  [namesPath]: counted('secrets', names),
  '/immutable-releases': { enabled: true },
  [rulesPath]: [rule, { ...rule, id: retain.id }],
  [createPath]: create,
  [retainPath]: retain,
};

function fixture(overrides = {}, options = {}) {
  const requests = [],
    calls = [],
    downloads = [],
    temp = [];
  const responses = { ...fixtures, ...overrides };
  const unexpected = [];
  const execute = async (program, args, settings) => {
    calls.push({ program, args, settings });
    if (program === 'gh') {
      const path = args.at(-1);
      if (!Object.hasOwn(responses, path.slice(base.length))) {
        unexpected.push(path);
        throw new Error('Missing fixture response.');
      }
      requests.push(path.slice(base.length));
      const response = responses[requests.at(-1)];
      return typeof response === 'function'
        ? response(settings)
        : http(response);
    }
    if (program === 'git') {
      if (args.includes('status')) return options.status?.() ?? '';
      if (args.includes('rev-parse'))
        return options.tree?.(args.at(-1)) ?? sha + '\n';
      if (args.includes('ls-files'))
        return options.index ?? 'H tools/mac/example.mjs\n';
    }
    if (program === 'cargo') {
      const directory = settings.env.TMPDIR;
      temp.push(directory);
      assert.equal(statSync(directory).mode & 0o777, 0o700);
      if (options.build) return options.build(args, settings);
      return JSON.stringify({
        reason: 'compiler-artifact',
        target: { name: 'accomplice-release-feed', kind: ['bin'] },
        executable: join(settings.cwd, 'target/debug/accomplice-release-feed'),
      });
    }
    if (program.endsWith('/target/debug/accomplice-release-feed')) {
      assert.equal(statSync(args[0]).mode & 0o777, 0o600);
      assert.equal(readFileSync(args[1], 'utf8'), 'fixture manifest');
      if (args[3]) assert.equal(readFileSync(args[3], 'utf8'), 'dmg');
      return options.verify?.(args) ?? JSON.stringify(manifest);
    }
    unexpected.push(program);
    throw new Error('Unexpected subprocess.');
  };
  const fetchAsset = async (url, settings) => {
    downloads.push(url.href);
    assert.equal(settings.redirect, 'manual');
    assert.equal(url.origin, 'https://github.com');
    assert.equal(url.pathname.split('/').at(-2), predecessor);
    const name = url.pathname.split('/').at(-1);
    return (
      options.fetch?.(name, settings, temp) ??
      new Response(name === 'update.json' ? 'fixture manifest' : 'dmg')
    );
  };
  return {
    requests,
    calls,
    downloads,
    async run(args = [candidate]) {
      const result = await releaseCheck(args, {
        execute,
        fetchAsset,
        findBinary: () => true,
        interrupt: options.interrupt,
        timeoutMs: options.timeoutMs,
      });
      assert.deepEqual(unexpected, []);
      for (const { program, args } of calls) {
        if (program === 'gh') {
          assert.deepEqual(args.slice(0, -1), [
            'api',
            '--hostname',
            'github.com',
            '--include',
          ]);
          assert.ok(args.at(-1).startsWith(base));
          assert.doesNotMatch(args.at(-1), /\/secrets\/|\/user\b/);
        }
      }
      for (const path of temp)
        assert.equal(
          existsSync(path),
          false,
          'private scratch was not removed',
        );
      assert.doesNotMatch(
        result.output,
        new RegExp(hidden + '|' + pins.helperSha256 + '|' + publicKey),
      );
      return result;
    },
  };
}

function inGroup(result, name, group, pattern) {
  const groups = result.output.split('\n\n');
  const row = groups
    .find((entry) => entry.startsWith(group + '\n'))
    ?.split('\n')
    .find((entry) => entry.startsWith('- ' + name + ': '));
  assert.ok(row, result.output);
  if (pattern) assert.match(row, pattern);
}

test('invalid stable versions exit 2 before requests or builds', async () => {
  const f = fixture();
  for (const args of [
    [],
    ['1.0.2', 'extra'],
    ['0.1.2'],
    ['v1.0.2'],
    ['01.0.2'],
    ['1.0.2-rc'],
    ['1.0.2+'],
    ['1.0.2\n'],
  ]) {
    assert.deepEqual(await f.run(args), {
      code: 2,
      output: 'Usage: pnpm release:check MAJOR.MINOR.PATCH',
    });
  }
  assert.deepEqual(f.calls, []);
});

test('all 15 rows are ready in order with exact-attempt CI, public assets and optional password absent', async () => {
  const f = fixture({
    [jobsPath]: () =>
      http(
        { jobs: [job], total_count: 2 },
        'Link: <https://api.github.com/repositories/1/attempts/2/jobs?page=2>; rel="next"',
      ),
    [jobsPath + '&page=2']: { jobs: [native], total_count: 2 },
  });
  const result = await f.run();
  assert.equal(result.code, 0, result.output);
  assert.ok(result.output.startsWith('Ready: v1.0.2 on main at ' + sha));
  assert.deepEqual(
    result.output
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => line.split(': ')[0].slice(2)),
    [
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
    ],
  );
  assert.match(result.output, /Run 200, attempt 2/);
  assert.match(result.output, /\nBlocking\nNone\n\nCouldn't check\nNone$/);
  assert.equal(f.requests.at(-1), mainPath);
  assert.equal(f.downloads.length, 2);
  const build = f.calls.find(({ program }) => program === 'cargo');
  assert.deepEqual(build.args.slice(0, 4), [
    'build',
    '--locked',
    '-p',
    'accomplice-release-feed',
  ]);
  assert.equal(build.args[5], join(build.settings.cwd, 'target'));
});

test('corroborated missing publish environment and automatic-only CI block together', async () => {
  const f = fixture({
    [ciPath]: counted('workflow_runs', [{ ...ci, event: 'push' }]),
    '/environments/mac-publish': refused(404),
    '/environments?per_page=100': counted('environments', [
      { name: 'mac-release' },
    ]),
    [notesPath]: content(
      approved.replace(
        '## 1.0.2 — 2027-01-02\n',
        '## 1.0.2 — 2027-01-02\n<!-- draft: not approved -->\n',
      ),
    ),
  });
  const result = await f.run();
  assert.equal(result.code, 1);
  inGroup(result, 'Full CI', 'Blocking', /Run full CI manually/);
  inGroup(result, 'mac-publish environment', 'Blocking', /missing.*Owner:/);
  inGroup(result, 'Changelog', 'Blocking', /approved/);
  inGroup(result, 'Signing secret names', 'Ready');
  inGroup(result, 'Previous release verification', 'Ready');
  inGroup(
    result,
    'Release notes history',
    "Couldn't check",
    /approved candidate/,
  );
});

test('starts the verifier build without waiting for release metadata', async () => {
  const build = Promise.withResolvers();
  const f = fixture(
    {
      '/releases/latest': async () => {
        await build.promise;
        return http(release);
      },
    },
    {
      build() {
        build.resolve();
        throw new ProcessFailure(1, '', hidden);
      },
      timeoutMs: 1_000,
    },
  );
  const result = await f.run();
  inGroup(result, 'Previous release metadata', 'Ready');
  inGroup(
    result,
    'Previous release verification',
    "Couldn't check",
    /build.*failed/,
  );
});

test('unconfirmed 404s and refused reads do not prove absence', async () => {
  const f = fixture({
    [refs(tag)]: refused(404),
    '/environments/mac-publish': refused(404),
    '/environments?per_page=100': () =>
      http(
        { total_count: 2, environments: [{ name: 'mac-release' }] },
        'Link: <https://api.github.com/repositories/1/environments?page=2>; rel="next"',
      ),
    '/environments?per_page=100&page=2': {
      total_count: 2,
      environments: [{ name: 'mac-publish' }],
    },
    '/immutable-releases': refused(403),
    '': { permissions: { push: false } },
  });
  const result = await f.run();
  inGroup(result, 'Remote tag', "Couldn't check", /404/);
  inGroup(result, 'mac-publish environment', "Couldn't check", /404/);
  inGroup(result, 'Immutable releases', "Couldn't check", /refused/);
  inGroup(result, 'Release record', "Couldn't check", /draft visibility/);
});

test('distinguishes absent committed notes from a refused detail read', async () => {
  const rootPath = '/contents/?ref=' + sha;
  const missing = {
    [notesPath]: refused(404),
    [rootPath]: [{ path: 'tools' }],
  };
  inGroup(await fixture(missing).run(), 'Changelog', 'Blocking', /approved/);
  inGroup(
    await fixture({
      ...missing,
      [rootPath]: [{ path: 'CHANGELOG.md' }],
    }).run(),
    'Changelog',
    "Couldn't check",
    /404/,
  );
});

test('main movement and protection rechecks stay tied to the original SHA', async () => {
  for (const [start, end, group, pattern] of [
    [
      branch,
      { ...branch, protected: false },
      'Blocking',
      /Owner: restore protection/,
    ],
    [
      { ...branch, protected: false },
      null,
      'Blocking',
      /Owner: restore protection/,
    ],
    [
      branch,
      { ...branch, commit: { sha: '9'.repeat(40) } },
      'Blocking',
      /Main moved/,
    ],
    [{ commit: branch.commit }, branch, "Couldn't check", /protected main/],
  ]) {
    let reads = 0;
    const result = await fixture({
      [mainPath]: () => http(reads++ === 0 ? start : end),
    }).run();
    inGroup(result, 'Main snapshot', group, pattern);
    inGroup(result, 'Previous release verification', 'Ready');
    inGroup(result, 'Full CI', 'Ready');
    assert.match(result.output, new RegExp(sha));
    assert.equal(reads, 2);
  }
});

test('missing, signed-out or unauthorized gh explains login once without raw errors', async () => {
  for (const problem of [
    () => {
      throw new ProcessFailure('ENOENT', '', hidden);
    },
    () => {
      throw new ProcessFailure(1, '', hidden + ': run gh auth login');
    },
    refused(401),
  ]) {
    const f = fixture(
      Object.fromEntries(Object.keys(fixtures).map((path) => [path, problem])),
    );
    const result = await f.run();
    assert.equal(result.code, 1);
    assert.equal((result.output.match(/gh auth login/g) ?? []).length, 1);
    assert.match(result.output, /Blocking\nNone/);
    assert.equal(
      f.calls.some(({ program }) => program === 'cargo'),
      false,
    );
  }
});

test('never falls back to older green CI, never accepts a changed attempt', async () => {
  const older = { ...ci, id: 199, run_number: 99 };
  const failing = { ...ci, conclusion: 'failure' };
  const failed = fixture({
    [ciPath]: counted('workflow_runs', [older, failing]),
    [runPath]: failing,
  });
  inGroup(await failed.run(), 'Full CI', 'Blocking', /run full CI again/);
  assert.ok(!failed.requests.includes('/actions/runs/199'));
  let reads = 0;
  inGroup(
    await fixture({
      [runPath]: () => http(++reads === 2 ? { ...ci, run_attempt: 3 } : ci),
    }).run(),
    'Full CI',
    "Couldn't check",
    /attempt changed/,
  );
  inGroup(
    await fixture({
      [jobsPath]: counted('jobs', [job, { ...native, run_attempt: 1 }]),
    }).run(),
    'Full CI',
    "Couldn't check",
    /different CI attempt/,
  );
  inGroup(
    await fixture({
      [ciPath]: counted('workflow_runs', [{ ...ci, status: 'in_progress' }]),
    }).run(),
    'Full CI',
    'Blocking',
    /Wait for it/,
  );
  inGroup(
    await fixture({
      [jobsPath]: counted('jobs', [job, { ...native, steps: [] }]),
    }).run(),
    'Full CI',
    'Blocking',
    /skipped jobs/,
  );
});

test('checks release records, tag occupancy, required secret names and rules independently', async () => {
  const draft = {
    id: 12,
    tag_name: tag,
    draft: true,
    prerelease: false,
    body: stagedReleaseMarker(tag, sha),
  };
  const report = await fixture({
    [releasesPath]: [draft, release],
    [refs(tag)]: [{ ref: 'refs/tags/' + tag }],
    [namesPath]: counted('secrets', names.slice(1)),
    '/environments/mac-release': { ...environment, can_admins_bypass: true },
    '/immutable-releases': { enabled: false },
    [createPath]: {
      ...create,
      bypass_actors: [{ actor_type: 'Team', actor_id: 5 }],
    },
  }).run();
  inGroup(report, 'Release record', 'Ready', /staging marker/);
  inGroup(report, 'Remote tag', 'Blocking', /in use/);
  inGroup(
    report,
    'Signing secret names',
    'Blocking',
    /Owner:.*MAC_SIGNING_P12/,
  );
  inGroup(report, 'mac-release environment', 'Blocking', /Owner:/);
  inGroup(report, 'Immutable releases', 'Blocking', /Owner:/);
  inGroup(report, 'Version tag rules', 'Blocking', /Owner:/);
  inGroup(
    await fixture({
      [releasesPath]: [release, { ...draft, body: hidden }],
    }).run(),
    'Release record',
    'Blocking',
    /unrelated draft/,
  );
  inGroup(
    await fixture({
      [retainPath]: { ...retain, bypass_actors: undefined },
    }).run(),
    'Version tag rules',
    "Couldn't check",
  );
});

test('no release or an inconsistent latest record is not a seed path', async () => {
  for (const overrides of [
    { [releasesPath]: [] },
    { '/releases/latest': { ...release, id: 11 } },
  ]) {
    const f = fixture(overrides);
    const result = await f.run();
    inGroup(result, 'Version', "Couldn't check");
    inGroup(result, 'Previous release metadata', "Couldn't check");
    inGroup(result, 'Remote tag', 'Ready');
    assert.deepEqual(f.downloads, []);
  }
});

test('ignored generated output is allowed but local source and tracked changes still prevent verification', async () => {
  const generated = [
    // Every real build creates this, and Git still lists it.
    '!! apps/mac/src-tauri/target/',
    '!! apps/mac/src-tauri/gen/',
    '!! apps/mac/src-tauri/permissions/autogenerated/',
    '!! tools/mac/dist/',
    '!! tools/mac/.DS_Store',
    '',
  ].join('\0');
  const clean = fixture({}, { status: () => generated });
  const result = await clean.run();
  inGroup(result, 'Previous release verification', 'Ready');
  inGroup(result, 'Release notes history', 'Ready');
  const scans = clean.calls.filter(
    ({ program, args }) => program === 'git' && args.includes('status'),
  );
  assert.ok(scans.length > 1);
  for (const { args } of scans) {
    assert.deepEqual(args.slice(args.indexOf('status')), [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignored=matching',
      '--ignore-submodules=none',
      '--',
      'apps/mac/src-tauri',
      'tools/mac',
      ':(exclude)apps/mac/src-tauri/target',
    ]);
  }

  for (const edit of [
    '?? tools/mac/local.mjs',
    'M  tools/mac/dist/force-tracked.mjs',
    '!! apps/mac/src-tauri/.cargo/config.toml',
  ]) {
    const dirty = fixture({}, { status: () => generated + edit + '\0' });
    inGroup(
      await dirty.run(),
      'Previous release verification',
      "Couldn't check",
      /up-to-date main/,
    );
    assert.ok(!dirty.calls.some(({ program }) => program === 'cargo'));
  }
});

test('cannot use stale binaries after dirty, mismatched, missing or failed builds', async () => {
  let status = 0;
  for (const [options, pattern, build] of [
    [{ status: () => '?? tools/mac/local.mjs\0' }, /up-to-date main/, false],
    [{ status: () => 'M  tools/mac/staged.mjs\0' }, /up-to-date main/, false],
    [
      { tree: (ref) => (ref.startsWith('HEAD:') ? sha : priorSha) },
      /up-to-date main/,
      false,
    ],
    [
      { status: () => (++status > 1 ? ' M tools/mac/edited.mjs\0' : '') },
      /up-to-date main/,
      true,
    ],
    [
      {
        build: () => {
          throw new ProcessFailure('ENOENT');
        },
      },
      /Install Cargo/,
      true,
    ],
    [
      {
        build: () => {
          throw new ProcessFailure(7, '', hidden);
        },
      },
      /build.*failed/,
      true,
    ],
    [{ build: () => '' }, /did not produce/, true],
  ]) {
    const f = fixture({}, options);
    const result = await f.run();
    inGroup(result, 'Previous release metadata', 'Ready');
    inGroup(result, 'Previous release verification', "Couldn't check", pattern);
    assert.equal(
      f.calls.some(({ program }) => program === 'cargo'),
      build,
    );
    assert.deepEqual(f.downloads, []);
  }
});

test('rejects invalid pins and published metadata before downloading', async () => {
  for (const changed of [
    { updaterPublicKey: 'not-a-key' },
    { nodeCdhash: undefined },
    { helperGeneration: 2 },
    { helperSha256: 'not-hex' },
    { helperUrl: 'http://example.invalid' },
    { signingLeaf: 'not-hex' },
  ]) {
    const f = fixture({
      [pinsPath]: content(JSON.stringify({ ...pins, ...changed })),
    });
    const result = await f.run();
    inGroup(result, 'Release trust pins', 'Blocking', /Owner:/);
    inGroup(
      result,
      'Previous release verification',
      "Couldn't check",
      /trust pins/,
    );
    assert.deepEqual(f.downloads, []);
  }
  for (const changed of [
    { immutable: false },
    { assets: [{ name: 'update.json' }] },
  ]) {
    const f = fixture({ '/releases/latest': { ...release, ...changed } });
    inGroup(await f.run(), 'Previous release metadata', 'Blocking', /Owner:/);
    assert.deepEqual(f.downloads, []);
  }
});

test('uses verifier refusals, peeled tags, signed notes and history to distinguish mismatches from inaccessible assets', async () => {
  for (const image of [false, true]) {
    const f = fixture(
      {},
      {
        verify(args) {
          if (Boolean(args[3]) === image)
            throw new ProcessFailure(1, '', refusal);
        },
      },
    );
    inGroup(
      await f.run(),
      'Previous release verification',
      'Blocking',
      image ? /signed DMG/ : /signed manifest/,
    );
  }
  inGroup(
    await fixture({
      ['/git/tags/' + tagObject]: {
        sha: tagObject,
        object: { type: 'commit', sha },
      },
    }).run(),
    'Previous release verification',
    'Blocking',
    /signed commit/,
  );
  inGroup(
    await fixture({
      '/releases/latest': { ...release, body: hidden },
    }).run(),
    'Previous release verification',
    'Blocking',
    /Published notes differ/,
  );
  inGroup(
    await fixture(
      {},
      {
        verify: () => JSON.stringify({ ...manifest, omittedThrough: '1.0.0' }),
      },
    ).run(),
    'Previous release verification',
    'Blocking',
    /omission boundary/,
  );
  inGroup(
    await fixture({
      [notesPath]: content(approved.replace('Earlier notes.', 'Edited notes.')),
    }).run(),
    'Release notes history',
    'Blocking',
    /preserve/,
  );
  inGroup(
    await fixture(
      {},
      {
        fetch: () => new Response(hidden, { status: 404 }),
      },
    ).run(),
    'Previous release verification',
    "Couldn't check",
    /bounded predecessor assets/,
  );
  inGroup(
    await fixture(
      {},
      {
        fetch: () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://example.invalid/asset' },
          }),
      },
    ).run(),
    'Previous release verification',
    "Couldn't check",
    /bounded predecessor assets/,
  );
  inGroup(
    await fixture(
      {},
      {
        fetch: (name) =>
          name === 'Accomplice.dmg'
            ? new Response('four', { headers: { 'content-length': '4' } })
            : undefined,
      },
    ).run(),
    'Previous release verification',
    'Blocking',
    /size limit/,
  );
});

test('deadline and handled interruption abort downloads, clean scratch and report unfinished rows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const timeout of [false, true]) {
    const abort = new AbortController();
    const f = fixture(
      {},
      {
        interrupt: abort.signal,
        timeoutMs: 60_000,
        async fetch(name, { signal }, temp) {
          if (name === 'update.json') return new Response('fixture manifest');
          const file = join(temp[0], 'update.json');
          assert.ok(existsSync(file));
          assert.equal(dirname(file), temp[0]);
          if (timeout) t.mock.timers.tick(60_000);
          else abort.abort();
          signal.throwIfAborted();
        },
      },
    );
    const result = await f.run();
    assert.equal(result.code, 1);
    inGroup(
      result,
      'Previous release verification',
      "Couldn't check",
      timeout ? /time limit/ : /Interrupted/,
    );
    inGroup(result, 'Previous release metadata', 'Ready');
    inGroup(result, 'Main snapshot', "Couldn't check");
    assert.equal(f.requests.filter((path) => path === mainPath).length, 1);
  }
});
