import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { asset as fixtureAsset } from './release-fixture.mjs';
import { verifyMacQualification } from '../verify/mac-qualification.mjs';
import {
  changelog,
  compare,
  notesMarkdown,
  section,
  withHistory,
} from './release-notes.mjs';
import {
  artifactDigests,
  execute,
  gate,
  requireArtifact,
  requireCI,
  requireImmutableSetup,
  requireProtectedEnvironment,
  tagVersion,
  verifiedPublication,
} from './release-pipeline.mjs';

const first = '## 1.0.0 — 2000-01-01\n\n- Initial release <b>not markup</b>.\n';
const second = '## 1.0.1 — 2000-01-02\n\n- The published improvement.\n';
const failed = '## 1.0.2 — 2000-01-03\n\n- A failed tag is not a release.\n';
const latest = '## 1.0.3 — 2000-01-04\n\n- The latest improvement.\n';
const log = (...sections) => changelog('# Changelog\n\n' + sections.join('\n'));

describe('signed notes input', () => {
  test('accepts only stable numeric tag order and the first public 1.0.0', () => {
    assert.equal(tagVersion('v1.0.0'), '1.0.0');
    assert.equal(compare('1.10.0', '1.2.0'), 1);
    for (const tag of [
      '1.0.0',
      'v01.0.0',
      'v1.0.0-rc.1',
      'v1.0.0+1',
      'v1.0.0\n',
    ])
      assert.throws(() => tagVersion(tag));
    assert.throws(() => withHistory({ version: '1.0.1' }, log(second)));
  });

  test('rejects missing, duplicate, invalid, empty, oversized and unapproved notes', () => {
    assert.throws(() => section(log(first), '1.0.1'));
    assert.throws(() => log(first, first));
    assert.throws(() => log(first.replace('01-01', '02-30')));
    assert.throws(() => log(first.split('- Initial')[0]));
    assert.throws(() => log(first.replace('Initial', 'A'.repeat(4096))));
    assert.throws(() =>
      section(
        log(
          first.replace('- Initial', '<!-- draft: not approved -->\n- Initial'),
        ),
        '1.0.0',
      ),
    );
  });

  test('uses only published history and does not rewrite published text', () => {
    const a = withHistory({ version: '1.0.0' }, log(first));
    const b = withHistory({ version: '1.0.1' }, log(second, first), a);
    const c = withHistory(
      { version: '1.0.3' },
      log(latest, failed, second, first),
      b,
    );
    assert.deepEqual(
      c.notes.map((notes) => notes.version),
      ['1.0.3', '1.0.1', '1.0.0'],
    );
    assert.throws(() =>
      withHistory(
        { version: '1.0.3' },
        log(latest, second.replace('published', 'edited'), first),
        b,
      ),
    );
    assert.match(notesMarkdown(a.notes[0]), /\\<b\\>/);
    assert.equal(a.notes[0].bullets[0], 'Initial release <b>not markup</b>.');
  });

  test('drops whole oldest sections and carries the signed omission boundary forward', () => {
    const source = (n) =>
      log(
        ...Array.from(
          { length: n + 1 },
          (_, i) =>
            '## 1.0.' +
            (n - i) +
            ' — 2000-01-01\n\n- ' +
            'abc'.repeat(1200) +
            '\n',
        ),
      );
    let prior;
    for (let n = 0; n <= 24; n++)
      prior = withHistory({ version: '1.0.' + n }, source(n), prior);
    assert.ok(prior.notes.length < 20);
    const last = Number(prior.notes.at(-1).version.split('.').at(-1));
    assert.equal(prior.omittedThrough, '1.0.' + (last - 1));
    assert.ok(prior.notes.every((entry) => entry.bullets[0].length === 3600));
  });
});

describe('release workflow gates', () => {
  test('commands may capture their output or pass it to the log', () => {
    const print = ['-e', "console.log(' said ')"];
    assert.equal(execute(process.execPath, print), 'said');
    const stdio = ['ignore', 'ignore', 'inherit'];
    assert.equal(execute(process.execPath, print, { stdio }), '');
    assert.throws(() =>
      execute(process.execPath, ['-e', 'process.exit(1)'], { stdio }),
    );
  });
  test('requires nonzero suites and disposable packaging in the exact full Mac run', () => {
    const sha = '1'.repeat(40);
    const scripts = {
      name: 'Installed-app script, on a made-up Mac',
      testCounts: { node: 30, nodeSkipped: 0 },
    };
    const rust = {
      name: 'Build web assets and run locked Rust checks',
      testCounts: { rustSuites: 3, rustIgnored: 0 },
    };
    const service = {
      name: 'Full native service integration',
      testCounts: { vitest: 35 },
    };
    const packaging = {
      name: 'Signed arm64 disk image and packaged service smoke',
    };
    const evidence = (fixture) => (group) => ({
      comparisons: [{ head: sha }],
      groups: { [group]: { status: 'passed' } },
      commands: group === 'native-mac' ? fixture : [packaging],
    });
    verifyMacQualification(sha, evidence([scripts, rust, service]));
    assert.throws(
      () =>
        verifyMacQualification(
          sha,
          evidence([scripts, rust, { ...service, testCounts: { vitest: 0 } }]),
        ),
      /zero cases/,
    );
    assert.throws(
      () =>
        verifyMacQualification(
          sha,
          evidence([
            { ...scripts, testCounts: { node: 0, nodeSkipped: 30 } },
            rust,
            service,
          ]),
        ),
      /fake-Mac/,
    );
    assert.throws(
      () =>
        verifyMacQualification(
          '2'.repeat(40),
          evidence([scripts, rust, service]),
        ),
      /wrong SHA/,
    );
  });
  test('a partial draft stays private and a complete same-tag retry can publish', async () => {
    const calls = [];
    const tryPublish = (broken) =>
      verifiedPublication({
        stage: () => {
          calls.push('draft');
        },
        readback: () => {
          if (broken) throw new Error('Missing asset');
          calls.push('verified');
        },
        promote: () => {
          calls.push('public');
        },
        readPublished: () => {
          calls.push('checked immutability');
          return { immutable: true };
        },
      });
    await assert.rejects(tryPublish(true), /Missing asset/);
    assert.deepEqual(calls, ['draft']);
    await tryPublish(false);
    assert.deepEqual(calls, [
      'draft',
      'draft',
      'verified',
      'public',
      'checked immutability',
    ]);
  });
  test('requires owner confirmation and fails clearly for mutable or unreadable releases', async () => {
    for (const input of [undefined, 'false'])
      assert.throws(
        () => requireImmutableSetup(input),
        /Enable immutable releases in repository settings/,
      );
    requireImmutableSetup('true');
    const check = (readPublished) =>
      verifiedPublication({
        stage() {},
        readback() {},
        promote() {},
        readPublished,
      });
    await assert.rejects(
      check(() => ({ immutable: false })),
      /not immutable.*Stop rollout.*will not rewrite/,
    );
    await assert.rejects(
      check(() => {
        throw new Error('HTTP 403: Resource not accessible by integration');
      }),
      /immutability could not be verified.*workflow token can read releases/,
    );
  });
  const repo = { full_name: 'markdstafford/accomplice' };
  const digest = 'a'.repeat(40);
  const run = {
    id: 7,
    path: '.github/workflows/ci.yml',
    repository: repo,
    head_repository: repo,
    head_branch: 'main',
    head_sha: digest,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 2,
  };
  const base = {
    run_attempt: 2,
    head_sha: digest,
    status: 'completed',
    conclusion: 'success',
  };
  const jobs = [
    { ...base, name: 'Common checks' },
    {
      ...base,
      name: 'macOS native checks',
      steps: [
        'Run selected macOS service and Rust checks',
        'Check packaged arm64 app and service with disposable signing',
        'Confirm full Mac qualification ran',
      ].map((name) => ({ name, status: 'completed', conclusion: 'success' })),
    },
  ];
  test('blocks incorrect or incomplete CI attempts', () => {
    requireCI(run, jobs, '7', digest);
    for (const patch of [
      { head_branch: 'topic' },
      { head_sha: 'b'.repeat(40) },
      { repository: {} },
      { head_repository: {} },
      { event: 'pull_request' },
      { path: '.github/workflows/other.yml' },
      { run_attempt: 3 },
      { status: 'queued' },
      { conclusion: 'cancelled' },
    ])
      assert.throws(() => requireCI({ ...run, ...patch }, jobs, '7', digest));
    assert.throws(() => requireCI(run, jobs.slice(0, 1), '7', digest));
    assert.throws(() =>
      requireCI(run, [jobs[0], { ...jobs[1], steps: [] }], '7', digest),
    );
  });

  test('old or missing evidence cannot reach a protected job or publish', () => {
    gate('7:2:v1.0.0:' + digest, '7:2', 'v1.0.0', digest);
    for (const stale of [
      undefined,
      '',
      '7:1:v1.0.0:' + digest,
      '7:2:v1.0.1:' + digest,
    ])
      assert.throws(() => gate(stale, '7:2', 'v1.0.0', digest));
    const yaml = readFileSync(
      new URL('../../.github/workflows/release-mac.yml', import.meta.url),
      'utf8',
    );
    assert.match(yaml, /\non:\n  workflow_dispatch:/);
    assert.doesNotMatch(yaml, /pull_request|workflow_run:|push:|MACOS_RUNNER/);
    const [, rehearse, sign, publish] = yaml.split(
      /\n  (?:rehearse|sign|publish):\n/,
    );
    assert.doesNotMatch(
      rehearse,
      /environment: mac-release|contents: write|secrets\./,
    );
    assert.match(sign, /environment: mac-release/);
    assert.doesNotMatch(sign, /contents: write/);
    assert.match(publish, /contents: write/);
    assert.match(publish, /environment: mac-publish/);
    assert.match(sign, /retention-days: 7/);
  });
});

test('qualification requires a readable main-only owner review with explicit no bypass', () => {
  const environment = {
    deployment_branch_policy: {
      custom_branch_policies: true,
      protected_branches: false,
    },
    can_admins_bypass: false,
    protection_rules: [
      {
        type: 'required_reviewers',
        reviewers: [{ type: 'User', reviewer: { login: 'markdstafford' } }],
      },
    ],
  };
  const policies = {
    total_count: 1,
    branch_policies: [{ name: 'main', type: 'branch' }],
  };
  const verify = (name, env = environment, policy = policies) =>
    requireProtectedEnvironment(name, (path) =>
      path.endsWith('/deployment-branch-policies') ? policy : env,
    );
  for (const name of ['mac-release', 'mac-publish']) {
    verify(name);
    for (const bypass of [undefined, true])
      assert.throws(() =>
        verify(name, { ...environment, can_admins_bypass: bypass }),
      );
    assert.throws(() => verify(name, { ...environment, protection_rules: [] }));
    assert.throws(() =>
      verify(name, environment, { ...policies, total_count: 2 }),
    );
    assert.throws(() =>
      requireProtectedEnvironment(name, () => {
        throw new Error('not readable');
      }),
    );
  }
});

test('the signed artifact needs exact bytes and exact attempt before publication', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'signed-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['Accomplice.dmg', 'update.json', 'notes.md'];
  for (const file of files) writeFileSync(join(root, file), file);
  const binding = '44:2:v1.0.1:' + 'a'.repeat(40);
  const hashes = await artifactDigests(root);
  const evidence = [binding, ...hashes].join(':');
  assert.deepEqual(await requireArtifact(root, evidence, binding), hashes);
  await assert.rejects(
    requireArtifact(root, evidence, binding.replace(':2:', ':1:')),
  );
  for (const file of files) {
    writeFileSync(join(root, file), 'different bytes');
    await assert.rejects(
      requireArtifact(root, evidence, binding),
      /bytes changed/,
    );
    writeFileSync(join(root, file), file);
  }
  rmSync(join(root, 'update.json'));
  await assert.rejects(requireArtifact(root, evidence, binding), {
    code: 'ENOENT',
  });
});

test('VM fixture serves only the fixed manifest and exact versioned image', () => {
  const base = '/markdstafford/accomplice/releases';
  assert.equal(
    fixtureAsset(base + '/latest/download/update.json', '1.0.1'),
    'update.json',
  );
  assert.equal(
    fixtureAsset(base + '/download/v1.0.1/Accomplice.dmg', '1.0.1'),
    'Accomplice.dmg',
  );
  assert.equal(
    fixtureAsset(base + '/download/v1.0.0/Accomplice.dmg', '1.0.1'),
    undefined,
  );
  assert.equal(
    fixtureAsset(base + '/latest/download/../update.json', '1.0.1'),
    undefined,
  );
  assert.throws(() =>
    fixtureAsset(base + '/latest/download/update.json', '../1.0.1'),
  );
});
