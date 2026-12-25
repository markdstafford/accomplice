import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  database,
  notes,
  practice,
} from './reingestion-installed.test-support.mjs';

const options = {
  skip: process.platform !== 'darwin' && 'uses macOS file tools',
};

function setUp(t) {
  const root = mkdtempSync(join(tmpdir(), 'installed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mac = practice(root);
  const run = (file, args) =>
    new Promise((resolve) => {
      execFile(file, args, { env: mac.env }, (error, stdout, stderr) =>
        resolve({ ok: !error, text: stdout + stderr }),
      );
    });
  const pass = async (...args) => {
    const result = await run('/bin/bash', [mac.script, ...args]);
    assert.ok(result.ok, args.join(' ') + ': ' + result.text);
    return result.text;
  };
  const refuse = async (pattern, ...args) => {
    const result = await run('/bin/bash', [mac.script, ...args]);
    assert.ok(!result.ok, args.join(' ') + ' should refuse');
    assert.match(result.text, pattern);
  };
  const restart = () => run(join(mac.root, 'bin/restart-mac'), []);
  const version = () => readFileSync(join(mac.app, 'version'), 'utf8');
  const kept = (start) =>
    readdirSync(mac.profiles).filter((name) => name.startsWith(start));
  const install = async () => {
    await pass('install', mac.image('first'));
    await restart();
    await pass('check');
    database(mac.data, 'imported');
  };
  return { ...mac, pass, refuse, restart, version, kept, install };
}

// Each has its own made-up Mac, and most of the time goes to starting commands.
describe('installed.sh', { ...options, concurrency: 4 }, () => {
  test('installs beside the old data, and goes all the way back', async (t) => {
    const mac = setUp(t);
    const devPlist = join(
      mac.home,
      'Library/LaunchAgents/com.accomplice.service.dev.plist',
    );
    const before = readFileSync(devPlist, 'utf8');
    await mac.refuse(/install' first/, 'depth', '60');
    mac.put('state/open');
    await mac.refuse(/Quit it/, 'install', mac.image('first'));
    rmSync(join(mac.root, 'state/open'));
    assert.deepEqual(notes(mac.data), ['original']);
    assert.equal(mac.version(), 'december');

    assert.match(
      await mac.pass('install', mac.image('first')),
      /restart the Mac/,
    );
    assert.equal(mac.version(), 'first');
    assert.ok(!existsSync(devPlist));
    const [original] = mac.kept('Accomplice-original-');
    assert.deepEqual(notes(join(mac.profiles, original)), ['original']);
    assert.deepEqual(readdirSync(mac.data), ['models']);
    assert.equal(statSync(mac.data).mode & 0o777, 0o700);
    await mac.refuse(/old app's launch settings/, 'check');
    await mac.refuse(/already installed/, 'install');

    await mac.restart();
    assert.match(await mac.pass('check'), /PASS/);
    await mac.refuse(/at least 30/, 'depth', '29');
    await mac.pass('depth', '60');
    assert.match(
      readFileSync(join(mac.root, 'state/calls'), 'utf8'),
      /set-depth\.mjs --installed 60/,
    );
    database(mac.data, 'imported');
    await mac.pass('report');

    assert.match(await mac.pass('go-back'), /as it was before/);
    assert.equal(mac.version(), 'december');
    assert.deepEqual(notes(mac.data), ['original']);
    assert.equal(readFileSync(devPlist, 'utf8'), before);
    const [installed] = mac.kept('Accomplice-installed-');
    assert.deepEqual(notes(join(mac.profiles, installed)), ['imported']);
  });

  test('updates twice, and undoes the last one', async (t) => {
    const mac = setUp(t);
    await mac.install();
    assert.match(
      await mac.pass('update', mac.image('second')),
      /PASS: updated/,
    );
    database(mac.data, 'after second');
    await mac.pass('update', mac.image('third'));
    assert.equal(mac.version(), 'third');
    database(mac.data, 'after third');
    assert.match(await mac.pass('undo-update'), /back to the version/);
    assert.equal(mac.version(), 'second');
    assert.deepEqual(notes(mac.data), ['imported', 'after second']);
    await mac.refuse(/no update to undo/, 'undo-update');
    await mac.pass('check');
    await mac.pass('update', mac.image('third'));
    assert.equal(mac.version(), 'third');
  });

  test('refuses an update that would lose the passwords or change nothing', async (t) => {
    const mac = setUp(t);
    await mac.install();
    await mac.refuse(
      /can't read the passwords/,
      'update',
      mac.image('bad', 'other'),
    );
    await mac.refuse(/already installed/, 'update', mac.image('first'));
    mac.put('state/free', '5');
    await mac.refuse(/Only 5 GB/, 'update', mac.image('second'));
    await mac.pass('check');
    assert.equal(mac.version(), 'first');
  });

  for (const step of ['stop-for-replacement', 'prepare-browse-routing'])
    test('an update that fails at ' + step + ' can be retried', async (t) => {
      const mac = setUp(t);
      await mac.install();
      const fail = mac.put('state/fail-' + step);
      await mac.refuse(/STOPPED/, 'update', mac.image('second'));
      rmSync(fail);
      await mac.pass('update', mac.image('second'));
      assert.equal(mac.version(), 'second');
      assert.deepEqual(notes(mac.data), ['imported']);
    });

  test('an update that cannot start is undone, or finished by a restart', async (t) => {
    const mac = setUp(t);
    await mac.install();
    const fail = mac.put('state/fail-start-after-replacement');
    await mac.refuse(/Restart the Mac/, 'update', mac.image('second'));
    rmSync(fail);
    assert.match(await mac.pass('undo-update'), /back to the version/);
    assert.equal(mac.version(), 'first');
    assert.deepEqual(notes(mac.data), ['imported']);

    mac.put('state/fail-start-after-replacement');
    await mac.refuse(/Restart the Mac/, 'update', mac.image('second'));
    // The real command lets go of the hold before a start can fail.
    mac.put(
      'home/Library/Application Support/Accomplice/background-service.json',
      '{"intent":"enabled"}',
    );
    await mac.restart();
    await mac.pass('check');
    rmSync(fail);
    assert.match((await mac.pass('undo-update')) + mac.version(), /first$/);
  });

  test('build keeps the installed app’s password program', async (t) => {
    const mac = setUp(t);
    await mac.pass('build');
    await mac.install();
    await mac.pass('build');
    const calls = readFileSync(join(mac.root, 'state/calls'), 'utf8');
    assert.match(calls, /--args=--no-earlier-install as A{40}/);
    assert.match(calls, /--args=--installed-app .*Accomplice\.app as A{40}/);
  });

  test('the spare-account check runs across a new login, and cleans up', async (t) => {
    const mac = setUp(t);
    const spare = (command, answers = '') =>
      new Promise((resolve) => {
        const child = execFile(
          '/bin/bash',
          [mac.spare, command],
          { env: mac.env },
          (error, stdout, stderr) =>
            resolve({ ok: !error, text: stdout + stderr }),
        );
        child.stdin.on('error', () => {});
        child.stdin.end(answers);
      });
    await mac.pass('build');
    assert.match((await spare('prepare')).text, /service is running/);
    mac.put('state/dev', '');
    const made = await spare('prepare');
    assert.ok(made.ok, made.text);
    assert.ok(!existsSync(mac.app));

    mac.spareAccount();
    const wrong = await spare('run', '\nn\n');
    assert.ok(!wrong.ok);
    assert.match(wrong.text, /First install: the window did not connect/);
    const early = await spare('stop-early');
    assert.ok(early.ok, early.text);
    assert.ok(!existsSync(mac.app));
    const first = await spare('run', '\ny\nn\n');
    assert.ok(first.ok, first.text);
    assert.match(first.text, /log in again/);
    assert.match((await spare('run')).text, /same service as before/);
    await mac.restart();
    const second = await spare('run', '\ny\nn\n\n');
    assert.ok(second.ok, second.text);
    assert.match(second.text, /All done/);
    assert.ok(!existsSync(mac.app));

    rmSync(mac.home, { recursive: true });
    renameSync(join(mac.root, 'home-of-owner'), mac.home);
    const end = await spare('finish');
    assert.ok(end.ok, end.text);
    assert.equal(end.text.match(/PASS/g).length, 7);
    assert.equal(mac.version(), 'december');
  });
});
