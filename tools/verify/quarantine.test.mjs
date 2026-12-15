import assert from 'node:assert/strict';
import { globSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { registry } from '../quarantine/registry.mjs';

test('quarantine registries are well formed', () => {
  for (const file of globSync('{apps,packages,tools}/*/quarantine.json'))
    registry(dirname(file));
});

test('quarantine needs one exact case, an issue and a real UTC deadline', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'registry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = {
    name: 'suite > one case',
    file: 'src/a.test.ts',
    issue: 1,
    until: '2026-12-22',
  };
  const set = (items) =>
    writeFileSync(join(root, 'quarantine.json'), JSON.stringify(items));
  set([entry]);
  assert.deepEqual(registry(root, '2026-12-21'), [entry]);
  const expired = [];
  assert.deepEqual(
    registry(root, entry.until, (row) => expired.push(row)),
    [],
  );
  assert.deepEqual(expired, [entry]);
  for (const change of [
    { file: 'src/*.test.ts' },
    { issue: 0 },
    { until: '2026-02-30' },
    { name: '' },
  ]) {
    set([{ ...entry, ...change }]);
    assert.throws(() => registry(root));
  }
  set([entry, entry]);
  assert.throws(() => registry(root));
});
