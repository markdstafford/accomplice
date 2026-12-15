import { globSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { registry } from './registry.mjs';

for (const manifest of globSync('{apps,packages,tools}/*/quarantine.json')) {
  const cwd = dirname(manifest);
  const entries = registry(cwd, undefined, (entry) => {
    console.error(
      manifest,
      'expired #' + entry.issue + ' on ' + entry.until,
      entry.name,
    );
    process.exitCode = 1;
  });
  if (!entries.length) continue;
  const project = JSON.parse(readFileSync(join(cwd, 'project.json'), 'utf8'));
  if (
    project.targets.build ||
    entries.some((e) => e.file.includes('.int.test.'))
  )
    execFileSync('pnpm', ['nx', 'run', project.name + ':build'], {
      stdio: 'inherit',
    });
  for (const { file, name, issue, until } of entries) {
    console.log('Quarantine #' + issue + ' until ' + until, cwd, file, name);
    const temp = mkdtempSync(join(tmpdir(), 'quarantine-'));
    const output = join(temp, 'result.json');
    const result = spawnSync(
      process.execPath,
      [
        resolve('node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        resolve('vitest.config.ts'),
        '--mode=quarantine',
        '--reporter=json',
        '--outputFile=' + output,
        file,
        '-t',
        '^' + RegExp.escape(name) + '$',
      ],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let status;
    try {
      const tests = JSON.parse(readFileSync(output, 'utf8'))
        .testResults.flatMap((r) => r.assertionResults)
        .filter((t) => ['passed', 'failed'].includes(t.status));
      if (tests.length === 1) status = tests[0].status;
      for (const test of tests)
        if (test.status === 'failed')
          console.error(test.failureMessages.join('\n'));
    } catch (error) {
      console.error(error);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    if (result.status !== 0 || status !== 'passed') {
      console.error(result.error ?? result.stdout);
      process.exitCode = 1;
    }
    console.log('#' + issue, status ?? 'missing or ambiguous test');
  }
}
