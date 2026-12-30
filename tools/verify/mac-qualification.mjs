import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function verifyMacQualification(sha, read) {
  function record(group) {
    const data = read(group);
    assert.equal(
      data.comparisons[0]?.head,
      sha,
      'Verification checked the wrong SHA.',
    );
    assert.ok(
      data.groups[group]?.status === 'passed',
      'Required verification group did not pass: ' + group,
    );
    return (name) => data.commands.find((c) => c.name === name);
  }
  const native = record('native-mac');
  const install = native('Installed-app script, on a made-up Mac')?.testCounts;
  assert.ok(
    install?.node > 0 && install.nodeSkipped === 0,
    'Required fake-Mac cases did not run.',
  );
  const rust = native(
    'Build web assets and run locked Rust checks',
  )?.testCounts;
  assert.ok(
    rust?.rustSuites >= 3 && rust.rustIgnored === 0,
    'Required Rust suites did not run.',
  );
  const service = native('Full native service integration');
  assert.ok(
    service?.testCounts?.vitest > 0,
    'Full native service integration ran zero cases.',
  );
  assert.ok(
    record('packaging')('Signed arm64 disk image and packaged service smoke'),
    'Required disposable packaging did not run.',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  verifyMacQualification(process.env.GITHUB_SHA, (group) => {
    const file = join(process.env.RUNNER_TEMP, 'verify-run-' + group + '.json');
    return JSON.parse(readFileSync(file, 'utf8'));
  });
}
