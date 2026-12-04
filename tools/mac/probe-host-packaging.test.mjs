import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { temporary, write } from '../verify/fixtures.mjs';
import { passed } from './probe-host-packaging.mjs';

function simulate(t, change, failure = false, foreign = false) {
  const dir = temporary(t);
  const toolsDir = join(dir, 'tools');
  const owner = join(dir, 'owner.keychain-db');
  write(dir, 'owner.keychain-db', 'do not touch');
  const log = join(dir, 'invocations');
  const images = join(dir, 'images');
  const tools = {};
  for (const name of ['security', 'openssl', 'codesign', 'hdiutil', 'plutil']) {
    tools[name] = join(toolsDir, name);
    write(
      toolsDir,
      name,
      [
        '#!/usr/bin/env node',
        'import * as fs from "node:fs";',
        'const args = process.argv.slice(2), first = args[0], end = args.at(-1);',
        'const log = ' +
          JSON.stringify(log) +
          ', images = ' +
          JSON.stringify(images) +
          ';',
        'fs.appendFileSync(log, JSON.stringify([' +
          JSON.stringify(name) +
          ', ...args]) + "\\n");',
        'const info = () => fs.existsSync(images) ? JSON.parse(fs.readFileSync(images)) : [];',
        ...(name === 'security'
          ? [
              'if (first === "create-keychain") fs.writeFileSync(end, "owned");',
              'if (first === "delete-keychain") fs.unlinkSync(end);',
              'if (first === "list-keychains") console.log(' +
                JSON.stringify(owner) +
                (change
                  ? ' + (info().length ? " PROTECTED_STATE_CHANGED" : "")'
                  : '') +
                ');',
            ]
          : []),
        ...(name === 'hdiutil'
          ? [
              'if (first === "info") console.log(JSON.stringify(info()));',
              'if (first === "create") fs.writeFileSync(end, "image");',
              'if (first === "attach") fs.writeFileSync(images, JSON.stringify([{"image-path": ' +
                (foreign ? JSON.stringify(join(dir, 'foreign.dmg')) : 'end') +
                ', "system-entities": [{"mount-point": args[args.indexOf("-mountpoint")+1]}]}]));',
              'if (first === "detach") fs.unlinkSync(images);',
            ]
          : []),
        ...(name === 'plutil'
          ? ['process.stdout.write(fs.readFileSync(0));']
          : []),
        ...(name === 'codesign' && failure
          ? [
              'if (first === "--verify") { console.error("fixture signature verification stderr"); process.exitCode = 42; }',
            ]
          : []),
      ].join('\n'),
    );
    chmodSync(tools[name], 0o700);
  }
  const script = new URL('./probe-host-packaging.mjs', import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import { probe } from ' +
        JSON.stringify(script) +
        '; console.log(JSON.stringify(await probe(' +
        JSON.stringify(dir) +
        ', ' +
        JSON.stringify(tools) +
        ')));',
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(result.stdout.trim().split('\n').at(-1));
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(readFileSync(owner, 'utf8'), 'do not touch');
  assert.ok(
    !calls.some(
      ([name, first, ...args]) =>
        name === 'security' &&
        (/^add-trusted|^remove-trusted/.test(first) ||
          (['list-keychains', 'login-keychain', 'default-keychain'].includes(
            first,
          ) &&
            args.includes('-s'))),
    ),
  );
  const sign = calls.find(
    ([name, first]) => name === 'codesign' && first === '--sign',
  );
  assert.equal(sign[sign.indexOf('--keychain') + 1], evidence.paths.keychain);
  assert.equal(sign.at(-1), evidence.paths.image);
  return { evidence, calls, images, stderr: result.stderr };
}

test('probe records actual hard-kill leftovers before any teardown', (t) => {
  const { evidence, calls, images } = simulate(t, false);
  assert.equal(evidence.sent, 'SIGKILL');
  assert.equal(evidence.worker.signal, 'SIGKILL');
  assert.equal(evidence.after.keychain, true);
  assert.equal(evidence.after.mountedImage, true);
  assert.equal(passed(evidence), false);
  assert.ok(
    !calls.some(([, action]) => ['detach', 'delete-keychain'].includes(action)),
  );
  // Deliberate fixture teardown after reporting is not a passing assessment.
  rmSync(evidence.paths.keychain);
  rmSync(images);
  assert.equal(passed(evidence), false);
});

test('protected-state change stops the experiment with catchable owned cleanup', (t) => {
  const { evidence, calls } = simulate(t, true);
  assert.equal(evidence.sent, 'SIGTERM');
  assert.deepEqual(evidence.live.stateChanges, ['list-keychains -d user']);
  assert.equal(evidence.after.keychain, false);
  assert.equal(evidence.after.mountedImage, false);
  assert.deepEqual(
    calls.find(([, action]) => action === 'detach'),
    ['hdiutil', 'detach', evidence.paths.mount],
  );
  assert.deepEqual(
    calls.find(([, action]) => action === 'delete-keychain'),
    ['security', 'delete-keychain', evidence.paths.keychain],
  );
  assert.equal(passed(evidence), false);
});

test('failed signing preserves stderr and the worker cleans the owned keychain', (t) => {
  const { evidence, stderr } = simulate(t, false, true);
  assert.match(stderr, /fixture signature verification stderr/);
  assert.equal(evidence.worker.code, 1);
  assert.equal(existsSync(evidence.paths.keychain), false);
  assert.equal(passed(evidence), false);
});

test('a foreign image at the fixture mount path is never detached', (t) => {
  const { evidence, calls } = simulate(t, false, false, true);
  assert.equal(evidence.after.foreignMount, true);
  assert.equal(passed(evidence), false);
  assert.ok(!calls.some(([, action]) => action === 'detach'));
});
