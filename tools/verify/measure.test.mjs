import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { git } from './comparison.mjs';
import { fixture } from './fixtures.mjs';
import { groups, hostPackagingBlocker } from './groups.mjs';
import { evaluate, measure, parseEvidence } from './measure.mjs';

test('docs-only and client-only evidence requires the expected skips', () => {
  const outcome = (browser, integration) => ({
    code: 0,
    timedOut: false,
    statuses: {
      'static-unit': { status: 'passed' },
      browser: { status: browser },
      integration: { status: integration },
      'native-mac': { status: 'not selected' },
    },
  });
  assert.equal(
    evaluate('docs-only', 'candidate', outcome('not selected', 'not selected')),
    true,
  );
  assert.equal(
    evaluate('client-only', 'candidate', outcome('passed', 'not selected')),
    true,
  );
  assert.equal(
    evaluate(
      'client-only',
      'candidate',
      outcome('not selected', 'not selected'),
    ),
    false,
  );
  assert.equal(
    evaluate('docs-only', 'candidate', outcome('not selected', 'passed')),
    false,
  );
});

test('fresh checkouts, minimal environments, independent setup and check, and overlap are measured', async (t) => {
  const f = fixture(t);
  f.write('broken');
  const broken = f.snapshot('broken', f.head);
  f.write('tools/mac/fixture.mjs');
  const packaging = f.snapshot('package', broken);
  f.write('representative');
  const representative = f.snapshot('representative', packaging);
  const homes = new Set();
  const dirs = new Set();
  const counts = {};
  let overlap = 0;
  let concurrent = 0;
  let both;
  const barrier = new Promise((resolve) => {
    both = resolve;
  });
  const evidence = await measure(
    {
      source: f.cwd,
      baseline: f.head,
      broken,
      packaging,
      representative,
      mode: 'full',
      path: process.env.PATH,
    },
    {
      async runCommand(file, args, { cwd, env, timeoutSeconds }) {
        const candidate = file === '/bin/bash';
        const phase = candidate && args[1] === 'setup' ? 'setup' : 'check';
        const label = basename(cwd);
        assert.deepEqual(readdirSync(env.HOME), []);
        assert.deepEqual(readdirSync(env.TMPDIR), []);
        assert.ok(!homes.has(env.HOME));
        homes.add(env.HOME);
        dirs.add(cwd);
        counts[label] = (counts[label] ?? 0) + 1;
        assert.deepEqual(
          Object.keys(env).sort(),
          (candidate
            ? [
                'PATH',
                'HOME',
                'TMPDIR',
                'GIT_TERMINAL_PROMPT',
                'XDG_CACHE_HOME',
              ]
            : ['PATH', 'HOME', 'TMPDIR']
          ).sort(),
        );
        assert.equal(timeoutSeconds, phase === 'setup' ? 900 : 3600);
        assert.equal(git(cwd, ['status', '--porcelain']).trim(), '');
        const refs = git(cwd, ['for-each-ref']).trim();
        if (candidate || label === 'local-full') assert.equal(refs, '');
        else assert.match(refs, /refs\/remotes\/origin\/main/);
        if (label.startsWith('local-overlap')) {
          ++overlap;
          concurrent = Math.max(concurrent, overlap);
          if (overlap === 2) both();
          await barrier;
          --overlap;
        }
        const statuses = candidate ? [args[2]] : [...groups.keys()];
        let code = 0;
        const reports = Object.fromEntries(
          statuses.map((name) => {
            if (
              label.includes('broken-integration') &&
              name === 'integration' &&
              phase === 'check'
            ) {
              code = 1;
              return [
                name,
                {
                  status: 'failed',
                  selected: true,
                  reason: 'fixture integration command',
                },
              ];
            }
            if (name === 'packaging') {
              if (label.includes('packaging-only') || label.includes('full')) {
                code = 1;
                return [
                  name,
                  {
                    status: 'could not run',
                    selected: true,
                    reason: hostPackagingBlocker,
                  },
                ];
              }
              return [name, { status: 'not selected', selected: false }];
            }
            return [
              name,
              {
                status: phase === 'setup' ? 'prepared' : 'passed',
                ...(phase === 'setup' ? {} : { selected: true }),
              },
            ];
          }),
        );
        assert.equal(args.at(-2), '--evidence-out');
        assert.ok(!args.at(-1).startsWith(cwd + '/'));
        writeFileSync(
          args.at(-1),
          JSON.stringify({ version: 1, groups: reports }),
        );
        return {
          code,
          signal: null,
          timedOut: false,
          durationMs: 1,
          stdout:
            'integration: passed\nbrowser: could not run\nnative-mac: could not run\npackaging: could not run',
          stderr:
            code && label.includes('broken')
              ? 'VERIFY_MEASURE_INTEGRATION_FAILURE token=private-value'
              : '',
        };
      },
    },
  );
  assert.equal(evidence.inputs.representative, representative);
  assert.equal(evidence.runs.length, 10);
  assert.deepEqual(
    evidence.runs.filter((run) => !run.expected),
    [],
  );
  assert.equal(concurrent, 2);
  assert.equal(counts['candidate-baseline-integration'], 2);
  assert.equal(counts['candidate-packaging-only-packaging'], 1);
  assert.ok([...dirs].every((dir) => !existsSync(dir)));
  const serialized = JSON.stringify(evidence);
  assert.doesNotMatch(serialized, /private-value|accomplice-verify-measure-/);
  assert.match(serialized, /VERIFY_MEASURE_INTEGRATION_FAILURE/);
});

test('evidence does not infer a pass, and enabled or blocked packaging have distinct proofs', () => {
  const pack = (status, reason) =>
    parseEvidence(
      {
        version: 1,
        groups: { packaging: { status, selected: true, reason } },
      },
      ['packaging'],
    );
  const parsed = pack('could not run', hostPackagingBlocker);
  assert.equal(parsed.selection.packaging, true);
  assert.equal(
    evaluate('packaging-only', 'local', { ...parsed, code: 1 }),
    true,
  );
  assert.equal(
    evaluate('packaging-only', 'local', { ...parsed, code: 1 }, true),
    false,
  );
  const madeIt = pack('passed');
  assert.equal(
    evaluate('packaging-only', 'local', { ...madeIt, code: 0 }, true),
    true,
  );
  assert.equal(
    evaluate(
      'packaging-only',
      'local',
      { ...parseEvidence('packaging: passed', ['packaging']), code: 0 },
      true,
    ),
    false,
  );
  assert.equal(
    evaluate('baseline', 'local', {
      ...parseEvidence(
        {
          version: 1,
          groups: { 'static-unit': { status: 'prepared', selected: true } },
        },
        ['static-unit'],
        true,
      ),
      code: 0,
    }),
    false,
  );
});

test('short mode runs only one declaration, shows progress, and does not trust text without a summary', async (t) => {
  const f = fixture(t);
  const events = [];
  let launches = 0;
  const report = await measure(
    { source: f.cwd, representative: f.head },
    {
      progress: (message) => events.push(message),
      async runCommand(file, args) {
        assert.equal(file, '/bin/bash');
        const [, phase, name] = args;
        launches++;
        if (name !== 'native-mac' || phase === 'setup') {
          writeFileSync(
            args.at(-1),
            JSON.stringify({
              version: 1,
              groups: {
                [name]: {
                  status: phase === 'setup' ? 'prepared' : 'passed',
                  ...(phase === 'setup' ? {} : { selected: true }),
                },
              },
            }),
          );
        }
        return {
          code: 0,
          signal: null,
          timedOut: false,
          durationMs: 1,
          stdout: name + ': passed',
          stderr: '',
        };
      },
    },
  );
  assert.equal(launches, 8);
  assert.equal(report.mode, 'short');
  assert.equal(report.runs.length, 1);
  const [run] = report.runs;
  assert.equal(run.expected, false);
  assert.equal(run.entries[0].setup.selection['static-unit'], null);
  assert.deepEqual(run.entries.at(-1).check.statuses, {});
  assert.match(events[0], /representative candidate declaration/);
  assert.ok(events.some((message) => message.includes('native-mac check')));
});
