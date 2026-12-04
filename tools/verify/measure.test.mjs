import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { git } from './comparison.mjs';
import { fixture } from './fixtures.mjs';
import { groups, hostPackagingBlocker } from './groups.mjs';
import { evaluate, measure, parseEvidence } from './measure.mjs';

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
        const lines = statuses.map((name) => {
          if (
            label.includes('broken-integration') &&
            name === 'integration' &&
            phase === 'check'
          ) {
            code = 1;
            return 'integration: failed — fixture integration command';
          }
          if (name === 'packaging') {
            if (label.includes('packaging-only') || label.includes('full')) {
              code = 1;
              return 'packaging: could not run — ' + hostPackagingBlocker;
            }
            return 'packaging: not selected';
          }
          return name + ': ' + (phase === 'setup' ? 'prepared' : 'passed');
        });
        return {
          code,
          signal: null,
          timedOut: false,
          durationMs: 1,
          stdout: lines.join('\n'),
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
  const parsed = parseEvidence(
    'Selection: packaging=selected\npackaging: could not run — ' +
      hostPackagingBlocker,
  );
  assert.equal(parsed.selection.packaging, true);
  assert.equal(
    evaluate('packaging-only', 'local', { ...parsed, code: 1 }),
    true,
  );
  assert.equal(
    evaluate('packaging-only', 'local', { ...parsed, code: 1 }, true),
    false,
  );
  const madeIt = parseEvidence('packaging: passed\n');
  assert.equal(
    evaluate('packaging-only', 'local', { ...madeIt, code: 0 }, true),
    true,
  );
  assert.equal(
    evaluate(
      'packaging-only',
      'local',
      { ...parseEvidence('some output'), code: 0 },
      true,
    ),
    false,
  );
  assert.equal(
    evaluate('baseline', 'local', {
      ...parseEvidence('static-unit: prepared\n'),
      code: 0,
    }),
    false,
  );
});
