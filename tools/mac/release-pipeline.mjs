import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  helperCode,
  helperDigest,
  pinnedHelper,
} from './helper-continuity.mjs';
import { helperGeneration } from './keychain-helper.mjs';
import {
  changelog,
  compare,
  notesMarkdown,
  section,
  version,
  withHistory,
} from './release-notes.mjs';
import {
  mountedImage,
  packageMac,
  signingIdentity,
  verifyApp,
  verifyNodeDirectory,
} from './package.mjs';

export const repo = 'markdstafford/accomplice';
const releases = 'https://github.com/' + repo + '/releases';
export const trustPath = 'tools/mac/release-trust.json';
const imageName = 'Accomplice.dmg';
const manifestName = 'update.json';
const notesName = 'notes.md';
export const verifier =
  'apps/mac/src-tauri/target/debug/accomplice-release-feed';
const output = 'tools/mac/dist/package/' + imageName;
const sha = /^[a-f0-9]{40}$/;
const text = (file) => readFileSync(file, 'utf8');
// With inherited output there is nothing to capture, and Node returns null.
export const execute = (program, args, options) =>
  (
    execFileSync(program, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      ...options,
    }) ?? ''
  ).trim();
const gh = (...args) => execute('gh', args);
const api = (path) => JSON.parse(gh('api', path));
const git = (...args) => execute('git', args);
const peel = (tag) =>
  git('rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}');
const fromCommit = (commit, file) => git('show', commit + ':' + file);
const scratch = () =>
  mkdtempSync(
    join(process.env.RELEASE_SCRATCH ?? process.env.RUNNER_TEMP, 'release-'),
  );

function requireTag(tag, commit) {
  tagVersion(tag);
  const ref = 'refs/tags/' + tag;
  const rows = new Map(
    git('ls-remote', 'https://github.com/' + repo + '.git', ref, ref + '^{}')
      .split('\n')
      .map((line) => line.split('\t').reverse()),
  );
  if (
    !sha.test(commit) ||
    (rows.get(ref + '^{}') ?? rows.get(ref)) !== commit ||
    peel(tag) !== commit
  )
    throw new Error(
      'The protected tag does not resolve to the qualified commit.',
    );
}

export function tagVersion(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v'))
    throw new Error('Expected a vMAJOR.MINOR.PATCH tag.');
  const value = tag.slice(1);
  version(value);
  return value;
}

export function requireCI(run, jobs, id, commit) {
  if (
    run.id !== Number(id) ||
    run.path !== '.github/workflows/ci.yml' ||
    run.repository?.full_name !== repo ||
    run.head_repository?.full_name !== repo ||
    run.head_branch !== 'main' ||
    run.head_sha !== commit ||
    run.event !== 'workflow_dispatch' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    !Number.isInteger(run.run_attempt) ||
    run.run_attempt < 1
  )
    throw new Error(
      'Use the latest successful manual CI attempt on main for the exact tagged commit.',
    );
  for (const name of ['Common checks', 'macOS native checks']) {
    const job = jobs.find((job) => job.name === name);
    if (
      !job ||
      job.run_attempt !== run.run_attempt ||
      job.head_sha !== commit ||
      job.status !== 'completed' ||
      job.conclusion !== 'success'
    )
      throw new Error('Required CI job did not execute successfully: ' + name);
    if (name === 'macOS native checks') {
      for (const step of [
        'Run selected macOS service and Rust checks',
        'Check packaged arm64 app and service with disposable signing',
        'Confirm full Mac qualification ran',
      ]) {
        if (
          !job.steps?.some(
            (s) =>
              s.name === step &&
              s.status === 'completed' &&
              s.conclusion === 'success',
          )
        )
          throw new Error('Required CI step did not run: ' + step);
      }
    }
  }
}

export function parseTrust(source) {
  const trust = JSON.parse(source);
  for (const key of [
    'updaterPublicKey',
    'signingLeaf',
    'helperUrl',
    'helperSha256',
    'helperGeneration',
  ])
    if (!trust[key])
      throw new Error('Missing reviewed release trust value: ' + key);
  if (
    !sha.test(trust.signingLeaf) ||
    (trust.nodeCdhash !== undefined && !sha.test(trust.nodeCdhash)) ||
    !/^[a-f0-9]{64}$/.test(trust.helperSha256) ||
    !Number.isSafeInteger(trust.helperGeneration) ||
    trust.helperGeneration < 1 ||
    !https(new URL(trust.helperUrl))
  )
    throw new Error('Invalid reviewed release trust.');
  return trust;
}

export function requireNodePin(trust) {
  if (!sha.test(trust.nodeCdhash))
    throw new Error('Missing reviewed bundled Node CDHash pin.');
}

const https = (url) =>
  url.protocol === 'https:' &&
  !url.username &&
  !url.password &&
  !url.port &&
  !url.hash;
const releaseUrl = (url) =>
  https(url) &&
  (url.href.startsWith(releases + '/') ||
    [
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
    ].includes(url.hostname));

export class ReleaseMismatch extends Error {}

async function download(
  url,
  file,
  limit,
  allowed = releaseUrl,
  { signal: parent, fetchAsset = fetch } = {},
) {
  const timeout = AbortSignal.timeout(240_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  for (let i = 0; i < 5; i++) {
    if (!allowed(url)) throw new Error('Unexpected release asset host.');
    const response = await fetchAsset(url, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw new Error('Missing release asset redirect.');
      url = new URL(next, url);
      continue;
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error('Could not fetch bounded release asset.');
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel();
      throw new ReleaseMismatch('Release asset exceeded its size limit.');
    }
    let total = 0;
    await pipeline(
      Readable.fromWeb(response.body),
      new Transform({
        transform(chunk, _encoding, callback) {
          total += chunk.length;
          callback(
            total > limit
              ? new ReleaseMismatch('Release asset exceeded its size limit.')
              : null,
            chunk,
          );
        },
      }),
      createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    return;
  }
  throw new Error('Too many release asset redirects.');
}

export function verifierArgs(dir, trust, tag, image = true) {
  const args = [trust, join(dir, manifestName), tag];
  if (image) args.push(join(dir, imageName));
  return args;
}

function verified(...args) {
  return JSON.parse(execute(verifier, verifierArgs(...args)));
}

export function requirePublishedAssets(release) {
  const names = release.assets.map((asset) => asset.name).sort();
  if (names.length !== 2 || names[0] !== imageName || names[1] !== manifestName)
    throw new ReleaseMismatch(
      'Published release must have exactly Accomplice.dmg and update.json.',
    );
}

export async function published(
  release,
  trust,
  dir,
  image,
  { verify = verified, checkTag = requireTag, signal, fetchAsset } = {},
) {
  requireImmutableRelease(release);
  requirePublishedAssets(release);
  const base = releases + '/download/' + release.tag_name + '/';
  await download(
    new URL(base + manifestName),
    join(dir, manifestName),
    96 * 1024,
    releaseUrl,
    { signal, fetchAsset },
  );
  const meta = await verify(dir, trust, release.tag_name, false);
  if (release.tag_name !== meta.tag)
    throw new ReleaseMismatch('Signed manifest names a different tag.');
  await checkTag(meta.tag, meta.commit);
  if (release.body !== notesMarkdown(meta.notes[0]))
    throw new ReleaseMismatch('Published notes differ from the signed notes.');
  if (image) {
    await download(
      new URL(base + imageName),
      join(dir, imageName),
      meta.image.length,
      releaseUrl,
      { signal, fetchAsset },
    );
    await verify(dir, trust, release.tag_name, true);
  }
  return meta;
}

export function orderPublicReleases(all) {
  const stable = all.filter((r) => !r.draft && !r.prerelease);
  for (const r of stable) tagVersion(r.tag_name);
  const ordered = stable.sort((a, b) =>
    compare(tagVersion(b.tag_name), tagVersion(a.tag_name)),
  );
  if (new Set(ordered.map((r) => r.tag_name)).size !== ordered.length)
    throw new Error('Duplicate public version.');
  return ordered;
}

export function requirePublicationHistory(prior, ordered) {
  const versions = ordered
    .slice(0, prior.notes.length)
    .map((r) => tagVersion(r.tag_name));
  if (
    prior.notes.length !== versions.length ||
    prior.notes.some((note, i) => note.version !== versions[i])
  )
    throw new ReleaseMismatch('Published history has a gap.');
  if (
    prior.omittedThrough !==
    (ordered[versions.length]
      ? tagVersion(ordered[versions.length].tag_name)
      : null)
  )
    throw new ReleaseMismatch(
      'Signed omission boundary does not match publication history.',
    );
}

function publicReleases() {
  // Including drafts in the API query is intentional; filter before sorting.
  const all = JSON.parse(
    gh(
      'api',
      '--paginate',
      '--slurp',
      '/repos/' + repo + '/releases?per_page=100',
    ),
  ).flat();
  return { ordered: orderPublicReleases(all), all };
}

async function basis(tag, commit, dir, image = false) {
  const file = join(dir, 'trust.json');
  writeFileSync(file, fromCommit(commit, trustPath), { mode: 0o600 });
  const trust = parseTrust(text(file));
  const entries = changelog(fromCommit(commit, 'CHANGELOG.md'));
  const candidate = tagVersion(tag);
  section(entries, candidate);
  const { ordered, all } = publicReleases();
  const existing = ordered.find((r) => r.tag_name === tag);
  if (existing) {
    if (existing.id !== ordered[0].id)
      throw new Error('Already published; no longer the latest release.');
    const meta = await published(existing, file, dir, true);
    assert.equal(meta.commit, commit);
    assert.deepEqual(meta.notes[0], section(entries, candidate));
    return { existing, trust, file, entries, all };
  }
  requireNodePin(trust);
  let prior;
  if (ordered.length) {
    const latest = api('/repos/' + repo + '/releases/latest');
    if (latest.id !== ordered[0].id)
      throw new Error(
        'Latest release disagrees with stable publication order.',
      );
    const predecessor = join(dir, 'predecessor');
    mkdirSync(predecessor, { mode: 0o700 });
    prior = await published(latest, file, predecessor, image);
    requirePublicationHistory(prior, ordered);
  }
  withHistory({ version: candidate }, entries, prior);
  return { trust, file, entries, prior, all };
}

function workflow() {
  const e = process.env;
  if (
    e.GITHUB_ACTIONS !== 'true' ||
    e.GITHUB_REPOSITORY !== repo ||
    e.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    e.GITHUB_REF !== 'refs/heads/main' ||
    e.GITHUB_WORKFLOW_REF !==
      repo + '/.github/workflows/release-mac.yml@refs/heads/main' ||
    !/^\d+$/.test(e.GITHUB_RUN_ATTEMPT ?? '') ||
    !/^\d+$/.test(e.GITHUB_RUN_ID ?? '')
  )
    throw new Error(
      'Only the reviewed main-branch release workflow can run this command.',
    );
  return e.GITHUB_RUN_ID + ':' + e.GITHUB_RUN_ATTEMPT;
}

export function gate(evidence, run, tag, commit) {
  if (evidence !== [run, tag, commit].join(':'))
    throw new Error('Missing same-attempt release evidence.');
}

function stepOutput(line) {
  writeFileSync(process.env.GITHUB_OUTPUT, line + '\n', { flag: 'a' });
}

export function requireProtectedEnvironment(name, read = api) {
  const path = '/repos/' + repo + '/environments/' + name;
  let environment, policies;
  try {
    environment = read(path);
    policies = read(path + '/deployment-branch-policies');
  } catch {
    throw new Error('Cannot verify the protected ' + name + ' environment.');
  }
  const reviewers = environment.protection_rules?.filter(
    (rule) => rule.type === 'required_reviewers',
  );
  if (
    environment.deployment_branch_policy?.custom_branch_policies !== true ||
    environment.deployment_branch_policy.protected_branches !== false ||
    environment.can_admins_bypass !== false ||
    reviewers?.length !== 1 ||
    reviewers[0].reviewers?.length !== 1 ||
    reviewers[0].reviewers[0].type !== 'User' ||
    reviewers[0].reviewers[0].reviewer?.login !== 'markdstafford' ||
    policies.total_count !== 1 ||
    policies.branch_policies?.length !== 1 ||
    policies.branch_policies[0].name !== 'main' ||
    policies.branch_policies[0].type !== 'branch'
  ) {
    throw new Error(
      name + ' must allow only main and require owner approval with no bypass.',
    );
  }
}

export function requireImmutableSetup(confirmed) {
  // The repository settings endpoint requires Administration: read, which
  // GITHUB_TOKEN cannot receive. The owner verifies the setting before dispatch.
  if (confirmed !== 'true')
    throw new Error(
      'Enable immutable releases in repository settings and confirm the setting when dispatching this workflow.',
    );
}

export function requireImmutableRelease(release) {
  if (release.immutable !== true)
    throw new ReleaseMismatch(
      'The published release is not immutable. Stop rollout and have the repository owner review the release and settings. The workflow will not rewrite it.',
    );
}

export const stagedReleaseMarker = (tag, commit) =>
  'Accomplice staged release ' + tag + ' ' + commit;
export const isStagedRelease = (release, tag, commit) =>
  release.draft && release.body === stagedReleaseMarker(tag, commit);

async function qualify(tag, ci) {
  const run = workflow();
  tagVersion(tag);
  if (!/^[1-9]\d*$/.test(ci ?? '')) throw new Error('Expected a CI run ID.');
  const commit = peel(tag);
  requireTag(tag, commit);
  git('merge-base', '--is-ancestor', commit, process.env.GITHUB_SHA);
  const b = await basis(tag, commit, scratch(), true);
  if (!b.existing) {
    requireImmutableSetup(process.env.IMMUTABLE_RELEASES_ENABLED);
    for (const name of ['mac-release', 'mac-publish'])
      requireProtectedEnvironment(name);
  }
  const path = '/repos/' + repo + '/actions/runs/' + ci;
  const meta = api(path);
  const jobs = JSON.parse(
    gh(
      'api',
      '--paginate',
      '--slurp',
      path + '/attempts/' + meta.run_attempt + '/jobs?per_page=100',
    ),
  ).flatMap((page) => page.jobs);
  requireCI(meta, jobs, ci, commit);
  const latest = api(path);
  requireCI(latest, jobs, ci, commit);
  stepOutput('commit=' + commit);
  stepOutput('evidence=' + [run, tag, commit].join(':'));
  stepOutput('published=' + Boolean(b.existing));
}

function signingEnv() {
  const { TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '' } =
    process.env;
  delete process.env.TAURI_SIGNING_PRIVATE_KEY;
  delete process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  if (!TAURI_SIGNING_PRIVATE_KEY)
    throw new Error('Missing Tauri release signing key.');
  return { TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD };
}
function sign(file, version, secret) {
  execute('cargo-tauri', ['signer', 'sign', '--app-version', version, file], {
    env: { ...process.env, ...secret },
  });
  return text(file + '.sig').trim();
}

async function hash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function verifyMounted(image, trust, dir, expected, candidatePages) {
  return mountedImage(image, (app) => {
    verifyApp(app);
    const cdhash =
      candidatePages === undefined
        ? undefined
        : verifyNodeDirectory(app, trust.nodeCdhash, candidatePages);
    const helper = helperCode(app);
    pinnedHelper(
      helper,
      trust,
      { name: trust.signingLeaf },
      helperGeneration(),
    );
    const leaf =
      '=identifier "com.accomplice.mac" and certificate leaf = H"' +
      trust.signingLeaf +
      '"';
    execute('/usr/bin/codesign', ['--verify', '--strict', '-R', leaf, app]);
    if (expected) copyFileSync(helper, join(dir, expected));
    return cdhash;
  });
}

function buildImage(release, helper, trust, trialPages) {
  process.env.ACCOMPLICE_RELEASE_VERSION = release;
  execute('pnpm', ['nx', 'run', 'service:bundle', '--skip-nx-cache'], {
    stdio: 'inherit',
  });
  packageMac({ helper, trust, trialPages });
}

async function buildFeed(dir, tag, commit, b, secret, pages = 4096) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const image = join(dir, imageName);
  copyFileSync(output, image);
  const release = tagVersion(tag);
  const meta = withHistory(
    {
      format: 1,
      tag,
      version: release,
      commit,
      target: 'darwin-arm64',
      minimumOs: '14.0',
      helperSha256: b.trust.helperSha256,
      image: {
        name: imageName,
        length: statSync(image).size,
        sha256: await hash(image),
        signature: sign(image, release, secret),
      },
    },
    b.entries,
    b.prior,
  );
  const payload = Buffer.from(JSON.stringify(meta));
  const file = join(dir, 'payload');
  writeFileSync(file, payload, { mode: 0o600 });
  writeFileSync(
    join(dir, manifestName),
    JSON.stringify({
      payload: payload.toString('base64'),
      signature: sign(file, release, secret),
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, notesName), notesMarkdown(meta.notes[0]), {
    mode: 0o600,
  });
  assert.deepEqual(verified(dir, b.file, tag), meta);
  return verifyMounted(image, b.trust, dir, undefined, pages);
}

const artifactFiles = [imageName, manifestName, notesName];

export async function artifactDigests(dir, names = artifactFiles) {
  return Promise.all(names.map((name) => hash(join(dir, name))));
}

export async function requireArtifact(dir, evidence, binding) {
  const prefix = binding + ':';
  if (!evidence?.startsWith(prefix))
    throw new Error('Missing signed artifact identity.');
  const expected = evidence.slice(prefix.length).split(':');
  if (
    expected.length !== artifactFiles.length ||
    expected.some((digest) => !/^[a-f0-9]{64}$/.test(digest))
  )
    throw new Error('Invalid signed artifact digests.');
  assert.deepEqual(
    await artifactDigests(dir),
    expected,
    'Signed artifact bytes changed.',
  );
  return expected;
}

async function build(tag, commit, destination) {
  const run = workflow();
  gate(process.env.QUALIFIED, run, tag, commit);
  gate(process.env.REHEARSED, run, tag, commit);
  const secret = signingEnv();
  if (git('rev-parse', 'HEAD') !== commit || peel(tag) !== commit)
    throw new Error('Build checkout differs from qualification.');
  const dir = scratch();
  const b = await basis(tag, commit, dir, true);
  if (b.existing)
    throw new Error(
      'Tag was already published; rerun qualification to verify it.',
    );
  const helper = join(dir, 'helper');
  if (b.prior) {
    process.env.ACCOMPLICE_RELEASE_VERSION = b.prior.version;
    verifyMounted(join(dir, 'predecessor', imageName), b.trust, dir, 'helper');
  } else {
    const seed = new URL(b.trust.helperUrl);
    await download(
      seed,
      helper,
      16 * 1024 * 1024,
      (url) => https(url) && url.origin === seed.origin,
    );
  }
  buildImage(tagVersion(tag), helper, b.trust);
  await buildFeed(destination, tag, commit, b, secret);
  const binding = [run, tag, commit].join(':');
  const digests = await artifactDigests(destination);
  stepOutput('evidence=' + binding);
  stepOutput('artifact=' + [binding, ...digests].join(':'));
  writeFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    'Signing attempt: ' +
      binding +
      '\n\n' +
      artifactFiles
        .map((name, index) => '- ' + name + ': ' + digests[index])
        .join('\n') +
      '\n',
    { flag: 'a' },
  );
}

function disposableTrust(dir, seedImage) {
  const helper = join(dir, 'helper');
  const trust = {
    updaterPublicKey: text(process.env.PREFLIGHT_UPDATER_PUBLIC_KEY).trim(),
    signingLeaf: signingIdentity().name.toLowerCase(),
    helperUrl: 'https://example.invalid/disposable-helper',
    helperSha256: mountedImage(seedImage, (app) => {
      // A real release downloads this file, so it has no permission to run.
      writeFileSync(helper, readFileSync(helperCode(app)), { mode: 0o600 });
      return helperDigest(helper);
    }),
    helperGeneration: helperGeneration(),
  };
  const file = join(dir, 'trust.json');
  writeFileSync(file, JSON.stringify(trust), { mode: 0o600 });
  return { helper, trust, file };
}

async function rehearse(tag, commit, seedImage) {
  const run = workflow();
  gate(process.env.QUALIFIED, run, tag, commit);
  if (git('rev-parse', 'HEAD') !== commit || peel(tag) !== commit)
    throw new Error('Rehearsal checkout differs from qualification.');
  const secret = signingEnv();
  const dir = scratch();
  const { helper, trust, file } = disposableTrust(dir, seedImage);
  const entries = changelog(
    '# Changelog\n\n## 1.0.2 — 2000-12-31\n- A second disposable release.\n\n## 1.0.0 — 2000-11-30\n- A first disposable release.\n',
  );
  const b = { entries, trust, file };
  buildImage('1.0.0', helper, trust);
  const first = join(dir, 'first');
  await buildFeed(first, 'v1.0.0', commit, b, secret);
  b.prior = verified(first, file, 'v1.0.0');
  verifyMounted(join(first, imageName), trust, dir, 'prior-helper');
  buildImage('1.0.2', join(dir, 'prior-helper'), trust);
  await buildFeed(join(dir, 'second'), 'v1.0.2', commit, b, secret);
  stepOutput('evidence=' + [run, tag, commit].join(':'));
}

async function trial(commit, seedImage, destination) {
  const e = process.env;
  if (
    e.GITHUB_ACTIONS !== 'true' ||
    e.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    e.GITHUB_REF !== 'refs/heads/main' ||
    e.GITHUB_WORKFLOW_REF !==
      repo + '/.github/workflows/rehearse-mac-update.yml@refs/heads/main' ||
    e.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    e.GITHUB_ACTOR !== 'markdstafford' ||
    e.AUTHORIZED_DISPOSABLE_TRUST !== 'true' ||
    !sha.test(commit) ||
    git('rev-parse', 'HEAD') !== commit
  )
    throw new Error(
      'Only the authorized disposable hosted trial may build this pair.',
    );
  const dir = scratch();
  const { helper, trust, file } = disposableTrust(dir, seedImage);
  const secret = signingEnv();
  const entries = changelog(
    '# Changelog\n\n## 1.0.4 — 2000-12-31\n- Fixed disposable recovery build.\n\n' +
      '## 1.0.3 — 2000-12-30\n- Disposable destination.\n\n' +
      '## 1.0.2 — 2000-12-29\n- Disposable source.\n\n' +
      '## 1.0.0 — 2000-12-28\n- Disposable history seed.\n',
  );
  const b = {
    entries,
    trust,
    file,
    prior: withHistory({ version: '1.0.0' }, entries),
  };
  process.env.ACCOMPLICE_TRIAL_TRUST = file;
  let old;
  for (const [release, pages] of [
    ['1.0.2', 4096],
    ['1.0.3', 16384],
    ['1.0.4', 16384],
  ]) {
    const out = join(dir, release);
    buildImage(release, helper, trust, pages);
    const cdhash = await buildFeed(
      out,
      'v' + release,
      commit,
      b,
      secret,
      pages,
    );
    b.prior = verified(out, file, 'v' + release);
    if (
      (release === '1.0.3' && cdhash === old) ||
      (release === '1.0.4' && cdhash !== old)
    )
      throw new Error(
        'Disposable Node fingerprint relationship does not match the trial.',
      );
    old = cdhash;
    const staged = join(destination, release);
    mkdirSync(staged, { recursive: true, mode: 0o700 });
    for (const name of artifactFiles)
      copyFileSync(join(out, name), join(staged, name));
    console.log(release + ' pages=' + pages + ' cdhash=' + cdhash);
    console.log((await artifactDigests(staged)).join(' '));
  }
}

async function publish(tag, commit, artifact) {
  const run = workflow();
  for (const evidence of ['QUALIFIED', 'REHEARSED', 'SIGNED'])
    gate(process.env[evidence], run, tag, commit);
  requireTag(tag, commit);
  const digests = await requireArtifact(
    artifact,
    process.env.SIGNED_ARTIFACT,
    [run, tag, commit].join(':'),
  );
  const dir = scratch();
  const b = await basis(tag, commit, dir);
  if (b.existing) return;
  requireImmutableSetup(process.env.IMMUTABLE_RELEASES_ENABLED);
  const signed = verified(artifact, b.file, tag);
  const { notes, omittedThrough, ...fields } = signed;
  const expected = withHistory(fields, b.entries, b.prior);
  assert.equal(signed.commit, commit);
  assert.deepEqual(
    { notes, omittedThrough },
    { notes: expected.notes, omittedThrough: expected.omittedThrough },
  );
  const body = notesMarkdown(signed.notes[0]);
  assert.equal(text(join(artifact, notesName)), body);
  const marker = stagedReleaseMarker(tag, commit);
  const previous = b.all.find((r) => r.tag_name === tag);
  if (previous) {
    if (!isStagedRelease(previous, tag, commit))
      throw new Error('Refusing to replace an unrelated release.');
    gh(
      'api',
      '--method',
      'DELETE',
      '/repos/' + repo + '/releases/' + previous.id,
    );
  }
  await verifiedPublication({
    stage() {
      gh(
        'release',
        'create',
        tag,
        '--repo',
        repo,
        '--verify-tag',
        '--draft',
        '--title',
        tag,
        '--notes',
        marker,
        join(artifact, imageName),
        join(artifact, manifestName),
      );
    },
    async readback() {
      const check = join(dir, 'draft');
      mkdirSync(check, { mode: 0o700 });
      gh(
        'release',
        'download',
        tag,
        '--repo',
        repo,
        '--dir',
        check,
        '--pattern',
        imageName,
        '--pattern',
        manifestName,
      );
      assert.deepEqual(
        await artifactDigests(check, [imageName, manifestName]),
        digests.slice(0, 2),
      );
      assert.deepEqual(verified(check, b.file, tag), signed);
      const draft = JSON.parse(
        gh(
          'release',
          'view',
          tag,
          '--repo',
          repo,
          '--json',
          'isDraft,body,assets',
        ),
      );
      assert.equal(draft.isDraft, true);
      assert.equal(draft.body, marker);
      assert.deepEqual(
        draft.assets.map((a) => a.name).sort(),
        [imageName, manifestName].sort(),
      );
      const final = await basis(tag, commit, scratch());
      requireTag(tag, commit);
      if (final.existing || final.prior?.commit !== b.prior?.commit)
        throw new Error('Publication inputs changed while staging the draft.');
    },
    promote() {
      gh(
        'release',
        'edit',
        tag,
        '--repo',
        repo,
        '--draft=false',
        '--latest',
        '--notes-file',
        join(artifact, notesName),
      );
    },
    readPublished: () => api('/repos/' + repo + '/releases/tags/' + tag),
  });
}

export async function verifiedPublication({
  stage,
  readback,
  promote,
  readPublished,
}) {
  await stage();
  await readback();
  await promote();
  let release;
  try {
    release = await readPublished();
  } catch (cause) {
    throw new Error(
      'The release was promoted, but its immutability could not be verified. Check that the workflow token can read releases and have the owner verify the release before rollout.',
      { cause },
    );
  }
  requireImmutableRelease(release);
}

async function draft(ref = 'HEAD') {
  const commit = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  );
  const { ordered } = publicReleases();
  const range = ordered.length
    ? peel(ordered[0].tag_name) + '..' + commit
    : commit;
  const seen = new Set();
  for (const sha of git('rev-list', '--first-parent', range)
    .split('\n')
    .filter(Boolean)) {
    const pulls = api('/repos/' + repo + '/commits/' + sha + '/pulls');
    for (const pr of pulls) {
      if (
        !pr.merged_at ||
        pr.base.ref !== 'main' ||
        seen.has(pr.number) ||
        pr.labels.some((label) =>
          ['internal', 'dependencies'].includes(label.name),
        )
      )
        continue;
      seen.add(pr.number);
      console.log(
        '#' + pr.number + ' ' + pr.title + '\n' + (pr.body ?? '') + '\n',
      );
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [action, ...args] = process.argv.slice(2);
  await (
    { qualify, build, rehearse, trial, publish, draft }[action] ??
    (() => {
      throw new Error('Unknown release phase.');
    })
  )(...args);
}
