import process from 'node:process';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import {
  confined,
  database,
  notes,
  practice,
  realHome,
} from './reingestion-installed.test-support.mjs';

const options = {
  skip: process.platform !== 'darwin' && 'uses macOS file tools',
};

test('installed.sh loads both update and undo before dispatch', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'installed-load-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = fileURLToPath(
    new URL('../reingestion/installed.sh', import.meta.url),
  );
  const script = join(root, 'tools', 'reingestion', 'installed.sh');
  mkdirSync(join(root, 'tools', 'reingestion'), { recursive: true });
  const env = { HOME: root, PATH: '/usr/bin:/bin' };
  const syntax = spawnSync('/bin/bash', ['-n', source], { env });
  assert.equal(syntax.status, 0, String(syntax.stderr));
  // Load the definitions in a fake home, but do not source helpers or dispatch.
  const text = readFileSync(source, 'utf8');
  const dispatch = text.indexOf('\nsource ');
  assert.ok(dispatch > 0);
  writeFileSync(
    script,
    text
      .slice(0, dispatch)
      .replace('\nAPPS=/Applications\n', '\nAPPS="$HOME/Applications"\n') +
      '\ndeclare -F update undo_update\n',
  );
  const loaded = spawnSync('/bin/bash', [script], { cwd: root, env });
  assert.equal(loaded.status, 0, String(loaded.stderr));
  assert.equal(String(loaded.stdout), 'update\nundo_update\n');
});

function setUp(t) {
  const root = mkdtempSync(join(tmpdir(), 'installed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mac = practice(root);
  const run = (file, args, extra = {}) =>
    new Promise((resolve) => {
      const child = execFile(
        ...confined(root, file, args),
        { env: { ...mac.env, ...extra }, cwd: root },
        (error, stdout, stderr) =>
          resolve({ ok: !error, text: stdout + stderr }),
      );
      child.stdin.on('error', () => {});
      child.stdin.end('y\n');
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
  const open = () => run(join(mac.root, 'bin/open'), []);
  /** From now on macOS stays with this copy, even when it is moved, until the app is opened. */
  const follow = () => mac.put('state/follows', String(statSync(mac.app).ino));
  const running = () =>
    existsSync(join(mac.root, 'state/job')) &&
    readFileSync(join(mac.root, 'state/job'), 'utf8') !== '';
  const ran = () => readFileSync(join(mac.data, 'ran-version'), 'utf8');
  return {
    ...mac,
    run,
    pass,
    refuse,
    restart,
    version,
    kept,
    install,
    open,
    follow,
    running,
    ran,
  };
}

// Each has its own made-up Mac, and most of the time goes to starting commands.
describe('installed.sh', { ...options, concurrency: 4 }, () => {
  test('nothing here can reach the real app, its service or the Keychain', async (t) => {
    const mac = setUp(t);
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, 'kept'), 'kept');
    const server = createServer((socket) => socket.end());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const { port } = server.address();
    const shell = (command) =>
      new Promise((resolve) => {
        execFile(
          ...confined(mac.root, '/bin/bash', ['-c', command]),
          { env: mac.env, cwd: mac.root },
          (error) => resolve(!error),
        );
      });
    assert.ok(await shell('echo works >tmp/inside && cat tmp/inside'));
    // Harmless even if the sandbox let them through.
    for (const command of [
      '/bin/launchctl version',
      '/usr/bin/security help',
      '/usr/bin/open -h; [[ $? != 126 ]]',
      '/usr/bin/osascript -e 1',
      `echo changed >'${outside}/kept'`,
      `rm '${outside}/kept'`,
      `kill -0 ${process.pid}`,
      `: </dev/tcp/127.0.0.1/${port}`,
      `ls '${realHome}'`,
      // Finding the account's name takes a system service; without one it's a number.
      '[[ "$(id -un)" == *[!0-9]* ]]',
      'ls /Applications',
    ])
      assert.ok(!(await shell(command)), command + ' should be refused');
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept');
  });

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

  for (const setting of ['enabled', 'unreadable'])
    test(`legacy update resumes the old app when AI is ${setting}`, async (t) => {
      const mac = setUp(t);
      await mac.install();
      const db = new DatabaseSync(join(mac.data, 'accomplice.sqlite'));
      try {
        db.exec(
          setting === 'enabled'
            ? 'UPDATE ai_language_settings SET enabled = 1'
            : 'ALTER TABLE ai_language_settings RENAME TO disabled_fixture',
        );
      } finally {
        db.close();
      }
      const image = mac.image('second');
      await mac.refuse(
        /Accomplice is available again.*Turn AI off/,
        'update',
        image,
      );
      assert.equal(mac.version(), 'first');
      assert.ok(mac.running());
      assert.deepEqual(notes(mac.data), ['imported']);
      assert.deepEqual(
        readdirSync(join(mac.home, 'accomplice-installed')).filter(
          (name) => name === 'updating' || name.startsWith('update-'),
        ),
        [],
      );
      const retry = new DatabaseSync(join(mac.data, 'accomplice.sqlite'));
      try {
        retry.exec(
          setting === 'enabled'
            ? 'UPDATE ai_language_settings SET enabled = 0'
            : 'ALTER TABLE disabled_fixture RENAME TO ai_language_settings',
        );
      } finally {
        retry.close();
      }
      assert.match(await mac.pass('update', image), /PASS: updated/);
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

  const otherCopy = (place) =>
    new RegExp(`runs the copy of Accomplice in \\S*${place}, not the one in`);

  test('a first install is not ready while macOS runs the app it moved', async (t) => {
    const mac = setUp(t);
    mac.follow();
    await mac.pass('install', mac.image('first'));
    await mac.restart();
    assert.equal(mac.ran(), 'december');
    await mac.refuse(otherCopy('first/old-app'), 'check');
    await mac.open();
    await mac.restart();
    assert.match(await mac.pass('check'), /PASS/);
    assert.equal(mac.ran(), 'first');
  });

  test('a first install recovers when the old app made its own database', async (t) => {
    const mac = setUp(t);
    writeFileSync(join(mac.app, 'schema'), 'zero');
    mac.follow();
    await mac.pass('install', mac.image('first'));
    await mac.restart();
    await mac.refuse(otherCopy('first/old-app'), 'check');
    await mac.open();
    await mac.restart();
    // Now the right app runs, and refuses what the old one made.
    await mac.refuse(/Run '\S+ prepare'/, 'check');
    assert.match(await mac.pass('prepare'), /PASS/);
    assert.match(await mac.pass('check'), /PASS/);
    assert.equal(mac.ran(), 'first');
  });

  const refusedData = /would not open this data/;

  // The steps that the script prints, up to the command.
  const followSteps = async (mac) => {
    await mac.open();
    await mac.restart();
  };

  for (const [schema, stopped] of [
    ['one', otherCopy('update-[^/]*/old-app')],
    ['two', refusedData],
  ])
    test(`an update to database version ${schema} stops while macOS runs the app it moved`, async (t) => {
      const mac = setUp(t);
      await mac.install();
      mac.follow();
      const second = mac.image('second', undefined, schema);
      await mac.refuse(stopped, 'update', second);
      await mac.refuse(/Run '\S+ update'/, 'update', second);
      assert.equal(mac.version(), 'second');
      // The old version must not go on writing to the updated data.
      assert.ok(!mac.running());
      // A restart alone does not help.
      await mac.restart();
      await mac.refuse(stopped, 'check');
      await followSteps(mac);
      assert.match(await mac.pass('update'), /PASS: updated/);
      assert.equal(mac.ran(), 'second');
      await mac.pass('check');
      assert.match(await mac.pass('undo-update'), /back to the version/);
      assert.equal(mac.ran(), 'first');
      assert.deepEqual(notes(mac.data), ['imported']);
    });

  test('a check can finish an update whose data the old app could open', async (t) => {
    const mac = setUp(t);
    await mac.install();
    mac.follow();
    await mac.refuse(/not the one in/, 'update', mac.image('second'));
    await followSteps(mac);
    await mac.pass('check');
    assert.equal(mac.ran(), 'second');
    await mac.refuse(/already installed/, 'update', mac.image('second'));
  });

  for (const [schema, stopped] of [
    ['one', otherCopy('update-[^/]*/newer-app')],
    ['two', refusedData],
  ])
    test(`undoing an update from database version ${schema} ends with clean data`, async (t) => {
      const mac = setUp(t);
      await mac.install();
      await mac.pass('update', mac.image('second', undefined, schema));
      database(mac.data, 'after second');
      mac.follow();
      await mac.refuse(stopped, 'undo-update');
      if (schema === 'one')
        assert.deepEqual(notes(mac.data), ['imported', 'from another copy']);
      assert.ok(!mac.running());
      await mac.restart();
      await mac.refuse(/Run '\S+ undo-update'/, 'undo-update');
      await followSteps(mac);
      // It may run by now, but on data that the newer app could have changed.
      await mac.refuse(/undo-update/, 'check');
      await mac.refuse(/undo-update' instead/, 'prepare');
      const said = await mac.pass('undo-update');
      assert.match(said, /back to the version/);
      const [, earlier] = /since then is kept in (.*)/.exec(said);
      assert.ok(existsSync(earlier));
      assert.equal(mac.ran(), 'first');
      assert.deepEqual(notes(mac.data), ['imported']);
      const folder = join(mac.home, 'accomplice-installed');
      const [kept] = readdirSync(folder).filter((f) => f.startsWith('update-'));
      assert.deepEqual(notes(join(folder, kept, 'data-after-update')), [
        'imported',
        'after second',
      ]);
    });

  test('an update that cannot start names the other copy', async (t) => {
    const mac = setUp(t);
    await mac.install();
    mac.follow();
    // It keeps failing, so the app gives up while macOS starts it again.
    mac.put('state/fail-after-start');
    await mac.refuse(
      otherCopy('update-[^/]*/old-app'),
      'update',
      mac.image('second'),
    );
  });

  test('an update replaces nothing while another copy runs, or when it can’t tell', async (t) => {
    const mac = setUp(t);
    await mac.install();
    mac.follow();
    renameSync(mac.app, join(mac.home, 'accomplice-installed/first/moved'));
    cpSync(join(mac.home, 'accomplice-installed/first/moved'), mac.app, {
      recursive: true,
    });
    await mac.refuse(otherCopy('first/moved'), 'update', mac.image('second'));
    await mac.open();
    await mac.restart();
    const hidden = mac.put('state/hidden');
    await mac.refuse(/Could not tell/, 'update', mac.image('second'));
    await mac.refuse(/Could not tell/, 'check');
    rmSync(hidden);
    assert.equal(mac.version(), 'first');
    await mac.pass('update', mac.image('second'));
  });

  test('build gives its tools no terminal to ask in', async (t) => {
    const mac = setUp(t);
    await mac.pass('build');
    const calls = readFileSync(join(mac.root, 'state/calls'), 'utf8');
    assert.match(calls, /nx run mac:package .* stdin \/dev\/null$/m);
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

  const numberedImage = (mac, version) =>
    mac.image('release-' + version, 'helper one', 'one', version);
  const statePath = (mac, name) => join(mac.root, 'state', name);
  const remove = (mac, name) => rmSync(statePath(mac, name), { force: true });
  const starts = (mac) =>
    readFileSync(statePath(mac, 'calls'), 'utf8')
      .split('\n')
      .filter((call) => call === 'dispatched').length;
  const recovery = (mac) =>
    readFileSync(
      join(mac.profiles, 'Accomplice-maintenance/latest-update'),
      'utf8',
    ).trim();
  const addA = async (mac, version = '1.0.0') => {
    await mac.install();
    await mac.pass('update', numberedImage(mac, version));
  };
  const loginPath = 'claude-sign-ins/fixture-login';
  const pipePath = join(loginPath, 'running');
  function signIn(mac) {
    mac.put(
      join(
        'home/Library/Application Support/Accomplice',
        loginPath,
        'settings.json',
      ),
      '{}',
    );
    const pipe = join(mac.data, pipePath);
    const result = spawnSync('/usr/bin/mkfifo', [pipe]);
    assert.equal(result.status, 0, result.stderr.toString());
  }
  const assertAI = (path, expected) => {
    const db = new DatabaseSync(join(path, 'accomplice.sqlite'), {
      readOnly: true,
    });
    try {
      assert.equal(
        db.prepare('SELECT enabled FROM ai_language_settings WHERE id=1').get()
          .enabled,
        expected,
      );
    } finally {
      db.close();
    }
  };

  test('numbered A to B exchanges a checked pair; undo returns A without reactivating legacy undo', async (t) => {
    const mac = setUp(t);
    await mac.install();
    signIn(mac);
    await mac.pass('update', numberedImage(mac, '1.0.1'));
    const legacy = readFileSync(
      join(mac.home, 'accomplice-installed/last-update'),
      'utf8',
    ).trim();
    assert.ok(lstatSync(join(legacy, 'data', pipePath)).isFIFO());
    assert.ok(lstatSync(join(mac.data, pipePath)).isFIFO());
    const links = [
      ['latest', 'missing.log'],
      ['external', mac.put('outside.log', 'outside the data folder')],
    ];
    for (const [name, target] of links)
      symlinkSync(target, join(mac.data, loginPath, name));
    database(mac.data, 'made with A');
    await mac.refuse(
      /strictly newer/,
      'update',
      numberedImage(mac, '1.0.1+other'),
    );
    await mac.pass('update', numberedImage(mac, '1.1.0'));
    const saved = join(
      mac.profiles,
      'Accomplice-maintenance/transactions',
      recovery(mac),
      'data',
    );
    assert.ok(!existsSync(join(saved, pipePath)));
    assert.ok(lstatSync(join(mac.data, pipePath)).isFIFO());
    for (const [name, target] of links)
      assert.equal(readlinkSync(join(saved, loginPath, name)), target);
    database(mac.data, 'made with B');
    assert.match(
      await mac.pass('undo-update'),
      /Saved data:.*\nDisplaced app:.*\nDisplaced data:/,
    );
    assert.equal(mac.version(), 'release-1.0.1');
    assert.deepEqual(notes(mac.data), ['imported', 'made with A']);
    assertAI(mac.data, 0);
    assert.ok(!existsSync(join(mac.data, pipePath)));
    assert.ok(existsSync(join(mac.data, loginPath, 'settings.json')));
    for (const [name, target] of links)
      assert.equal(readlinkSync(join(mac.data, loginPath, name)), target);
    const [displaced] = mac.kept('Accomplice-displaced-');
    assert.ok(lstatSync(join(mac.profiles, displaced, pipePath)).isFIFO());
    assert.deepEqual(notes(join(mac.profiles, displaced)), [
      'imported',
      'made with A',
      'made with B',
    ]);
    await mac.refuse(/no update to undo/i, 'undo-update');
  });

  test('a legacy sync failure resumes the old job without publishing an update', async (t) => {
    const mac = setUp(t);
    await mac.install();
    signIn(mac);
    const image = numberedImage(mac, '1.0.0');
    mac.put('state/fail-legacy-copy-sync');
    await mac.refuse(
      /available again.*copy could not be saved/,
      'update',
      image,
    );
    assert.equal(mac.version(), 'first');
    assert.ok(mac.running());
    assert.equal(mac.ran(), 'first');
    assert.ok(!existsSync(join(mac.home, 'accomplice-installed/updating')));
    assert.deepEqual(notes(mac.data), ['imported']);
    assert.ok(lstatSync(join(mac.data, pipePath)).isFIFO());
    await mac.pass('check');
    remove(mac, 'fail-legacy-copy-sync');
    await mac.pass('update', image);
    assert.equal(mac.version(), 'release-1.0.0');
  });

  test('a backup abort preserves the first update pointer', async (t) => {
    const mac = setUp(t);
    await addA(mac);
    mac.put('state/fail-backup');
    await mac.refuse(
      /backup_failed.*\n.*old app and data are unchanged/s,
      'update',
      numberedImage(mac, '1.1.0'),
    );
    assert.equal(mac.version(), 'release-1.0.0');
    assert.equal(mac.running(), true);
    await mac.pass('undo-update');
    assert.equal(mac.version(), 'first');
  });

  for (const from of ['legacy', 'numbered']) {
    for (const cut of [
      'fail-request-start-after-replacement',
      'fail-after-release',
      'exit-after-request',
    ]) {
      test(
        from + ' start replay after ' + cut + ' issues exactly one request',
        async (t) => {
          const mac = setUp(t);
          if (from === 'legacy') await mac.install();
          else await addA(mac);
          mac.put('state/clock');
          mac.put('state/' + cut);
          await mac.refuse(
            /start request|Startup could not be confirmed/,
            'update',
            numberedImage(mac, '2.0.0'),
          );
          const before = starts(mac);
          await mac.refuse(/stopped.*update/, 'check');
          await mac.refuse(/unfinished/, 'go-back');
          await mac.open();
          assert.equal(starts(mac), before);
          remove(mac, cut);
          await mac.pass('update');
          assert.equal(starts(mac) - before, 1);
          await mac.pass('check');
          assert.equal(starts(mac) - before, 1);
        },
      );
    }
  }

  for (const source of ['legacy', 'numbered']) {
    test(
      source + ' slow startup is not retried and check completes on ready',
      async (t) => {
        const mac = setUp(t);
        if (source === 'legacy') await mac.install();
        else await addA(mac);
        mac.put('state/clock');
        mac.put('state/health', 'updating');
        await mac.refuse(
          /still getting your data ready/,
          'update',
          numberedImage(mac, '2.0.0'),
        );
        const before = starts(mac);
        await mac.refuse(/still getting your data ready/, 'update');
        await mac.refuse(/still getting your data ready/, 'check');
        assert.equal(starts(mac), before);
        remove(mac, 'health');
        await mac.pass('check');
      },
    );
  }

  test('exchange replay distinguishes the old canonical app from an already swapped target', async (t) => {
    const mac = setUp(t);
    await addA(mac, '1.0.1');
    const image = numberedImage(mac, '1.1.0');
    mac.put('state/fail-exchange-app');
    await mac.refuse(/exchange_failed/, 'update', image);
    assert.equal(mac.version(), 'release-1.0.1');
    await mac.refuse(/handoff is unfinished/, 'check');
    await mac.refuse(/old app and data are unchanged/, 'update');
    remove(mac, 'fail-exchange-app');
    mac.put('state/interrupt-exchange-app');
    await mac.refuse(/exchange_failed/, 'update', image);
    remove(mac, 'interrupt-exchange-app');
    assert.equal(mac.version(), 'release-1.1.0');
    await mac.refuse(/unfinished/, 'undo-update');
    await mac.pass('update');
    await mac.pass('undo-update');
    assert.equal(mac.version(), 'release-1.0.1');
  });

  const addInApp = async (mac) => {
    await addA(mac);
    const old = '1'.repeat(40);
    const target = '2'.repeat(40);
    mac.put('state/hash-release-1.0.0', old);
    mac.put('state/hash-release-1.1.0', target);
    const maintenance = join(mac.profiles, 'Accomplice-maintenance');
    const dir = join(maintenance, 'in-app-update');
    mkdirSync(dir, { mode: 0o700 });
    const lease = join(dir, 'lease');
    writeFileSync(lease, '', { mode: 0o600 });
    const image = join(dir, 'Accomplice.dmg');
    const source = numberedImage(mac, '1.1.0');
    const run = (expected, end, command) => {
      return mac.run(
        '/bin/bash',
        [
          '-c',
          'exec 8<>"$1"; shift; exec /bin/bash "$@"',
          'leased-update',
          lease,
          mac.script,
          command,
          ...(command === 'update' ? [image] : []),
        ],
        {
          ACCOMPLICE_UPDATE_ATTEMPT:
            '00000000-0000-4000-8000-00000000000' + end,
          ACCOMPLICE_UPDATE_VERSION: '1.1.0',
          ACCOMPLICE_UPDATE_OLD: old,
          ACCOMPLICE_UPDATE_TARGET: expected,
        },
      );
    };
    return {
      launch: (expected = target, end = '1') => {
        cpSync(source, image);
        return run(expected, end, 'update');
      },
      check: (end = '1') => run(target, end, '__settle-update'),
      resume: () => run(target, '1', '__resume-update'),
      target,
      maintenance,
      pending: join(maintenance, 'pending.json'),
      resultPath: join(dir, 'result.json'),
      result: () => JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')),
    };
  };

  test('in-app update binds both identities and aborts a refused exchange without Terminal', async (t) => {
    const mac = setUp(t);
    const { launch, check, target, pending, result } = await addInApp(mac);
    const before = readFileSync(statePath(mac, 'calls'), 'utf8');
    const mismatch = await launch('3'.repeat(40));
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.text, /candidate app changed/);
    assert.doesNotMatch(
      readFileSync(statePath(mac, 'calls'), 'utf8').slice(before.length),
      /stop-for-replacement/,
    );
    assert.equal(existsSync(pending), false);
    assert.equal(result().reason, 'refused');
    mac.put('state/fail-exchange-app');
    mac.put('state/open');
    const refused = await launch(target);
    assert.equal(refused.ok, false, refused.text);
    assert.match(refused.text, /old app and data are unchanged/);
    assert.deepEqual(result(), {
      attemptId: '00000000-0000-4000-8000-000000000001',
      version: '1.1.0',
      reason: 'exchange',
      unchangedAndUsable: true,
      requiredFreeBytes: null,
    });
    assert.equal(mac.version(), 'release-1.0.0');
    assert.equal(mac.running(), true);
    assert.match(refused.text, /made-up Accomplice window opens/);
    assert.equal(existsSync(pending), false);
    remove(mac, 'fail-exchange-app');
    mac.put('state/clock');
    mac.put('state/health', 'updating');
    const slow = await launch(target, '2');
    assert.equal(slow.ok, false);
    assert.match(slow.text, /still getting your data ready/);
    const beforeCheck = starts(mac);
    const overlapping = await launch(target, '3');
    assert.equal(overlapping.ok, false);
    assert.match(overlapping.text, /earlier update or recovery is unresolved/);
    assert.equal(JSON.parse(readFileSync(pending, 'utf8')).phase, 'start');
    remove(mac, 'health');
    await mac.pass('check');
    assert.equal(existsSync(pending), true);
    const settled = await check('2');
    assert.equal(settled.ok, true, settled.text);
    assert.equal(result().attemptId, '00000000-0000-4000-8000-000000000002');
    assert.equal(result().reason, 'ready');
    assert.equal(starts(mac), beforeCheck);
    assert.equal(mac.version(), 'release-1.1.0');
    assert.equal(existsSync(pending), false);
  });

  test('an app installed only from its disk image updates in the app and can be undone', async (t) => {
    const mac = setUp(t);
    const { launch, check, target, pending, result } = await addInApp(mac);
    // Only 'install' makes this folder. The disk image alone never does.
    const folder = join(mac.home, 'accomplice-installed');
    rmSync(folder, { recursive: true });
    const updated = await launch(target);
    assert.equal(updated.ok, true, updated.text);
    await mac.pass('check');
    if (existsSync(pending)) {
      const settled = await check();
      assert.equal(settled.ok, true, settled.text);
    }
    assert.equal(result().reason, 'ready');
    assert.equal(mac.version(), 'release-1.1.0');
    assert.ok(!existsSync(join(folder, 'first')));
    await mac.pass('update', numberedImage(mac, '1.2.0'));
    assert.equal(mac.version(), 'release-1.2.0');
    await mac.pass('undo-update');
    assert.equal(mac.version(), 'release-1.1.0');
    assert.deepEqual(notes(mac.data), ['imported']);
  });

  for (const [fault, message] of [
    ['fail-saved-copy-after-quit', /fixture saved copy no longer verifies/],
    ['fail-quiescence', /hold or quiescence could not be verified/],
  ]) {
    test('in-app abort reopens the old app after ' + fault, async (t) => {
      const mac = setUp(t);
      const { launch, pending, result } = await addInApp(mac);
      mac.put('state/open');
      mac.put('state/' + fault);
      const before = starts(mac);
      const refused = await launch();
      assert.equal(refused.ok, false, refused.text);
      assert.match(refused.text, message);
      assert.match(refused.text, /made-up Accomplice window opens/);
      assert.equal(mac.version(), 'release-1.0.0');
      assert.equal(mac.running(), true);
      assert.equal(starts(mac), before + 1);
      assert.equal(result().unchangedAndUsable, true);
      assert.equal(existsSync(pending), false);
    });
  }

  test('in-app abort reopens while the old service is slow and bound settlement records readiness', async (t) => {
    const mac = setUp(t);
    const { launch, check, pending, resultPath, result } = await addInApp(mac);
    mac.put('state/open');
    mac.put('state/fail-exchange-app');
    mac.put('state/clock');
    mac.put('state/health', 'starting');
    const before = starts(mac);
    const slow = await launch();
    assert.equal(slow.ok, false, slow.text);
    assert.match(slow.text, /still getting your data ready/);
    assert.match(slow.text, /made-up Accomplice window opens/);
    assert.equal(mac.version(), 'release-1.0.0');
    assert.equal(starts(mac), before + 1);
    assert.equal(JSON.parse(readFileSync(pending, 'utf8')).phase, 'abort');
    assert.equal(existsSync(resultPath), false);

    const waiting = await check();
    assert.equal(waiting.ok, false, waiting.text);
    assert.equal(existsSync(resultPath), false);
    remove(mac, 'health');
    await mac.refuse(/handoff is unfinished/, 'check');
    const ready = await check();
    assert.equal(ready.ok, true, ready.text);
    assert.equal(result().unchangedAndUsable, true);
    assert.equal(existsSync(pending), false);
    assert.equal(starts(mac), before + 1);
    assert.equal(mac.version(), 'release-1.0.0');
  });

  test('fixed restore replays a data-only exchange after a remount changes dev numbers', async (t) => {
    const mac = setUp(t);
    await addA(mac);
    database(mac.data, 'before B');
    const db = new DatabaseSync(join(mac.data, 'accomplice.sqlite'));
    db.exec('UPDATE ai_language_settings SET enabled=1 WHERE id=1');
    db.close();
    mac.put('state/health', 'migration_failed');
    await mac.refuse(
      /migration_failed.*restore-update/s,
      'update',
      numberedImage(mac, '1.1.0'),
    );
    const id = recovery(mac);
    database(mac.data, 'displaced');
    await mac.refuse(
      /strictly newer/,
      'restore-update',
      id,
      numberedImage(mac, '1.0.1'),
    );
    mac.put('state/device', '10');
    mac.put('state/interrupt-exchange-data');
    const fixed = numberedImage(mac, '1.2.0');
    await mac.refuse(/exchange_failed/, 'restore-update', id, fixed);
    assert.equal(mac.version(), 'release-1.1.0');
    await mac.refuse(/restore-update/, 'check');
    assertAI(mac.data, 0);
    assert.equal(mac.running(), false);
    const [displaced] = mac.kept('Accomplice-displaced-');
    assert.deepEqual(notes(join(mac.profiles, displaced)), [
      'imported',
      'before B',
      'displaced',
    ]);
    assertAI(join(mac.profiles, displaced), 1);
    remove(mac, 'health');
    remove(mac, 'interrupt-exchange-data');
    mac.put('state/device', '20');
    const restarted = await mac.restart();
    assert.ok(restarted.ok, restarted.text);
    assert.equal(mac.running(), false);
    await mac.pass('restore-update', id);
    assert.equal(mac.version(), 'release-1.2.0');
    assert.deepEqual(notes(mac.data), ['imported', 'before B']);
    assertAI(mac.data, 0);
    assert.equal(
      JSON.parse(readFileSync(join(mac.data, 'recovered-update.json')))
        .recoveryId,
      id,
    );
  });

  test('numbered undo also resumes when data was swapped but the app was not', async (t) => {
    const mac = setUp(t);
    await addA(mac, '1.0.1');
    await mac.pass('update', numberedImage(mac, '2.0.0'));
    database(mac.data, 'newer only');
    mac.put('state/fail-exchange-app');
    await mac.refuse(/exchange_failed/, 'undo-update');
    assert.equal(mac.version(), 'release-2.0.0');
    const count = starts(mac);
    await mac.open();
    await mac.refuse(/undo-update/, 'check');
    assert.equal(starts(mac), count);
    remove(mac, 'fail-exchange-app');
    await mac.pass('undo-update');
    assert.equal(mac.version(), 'release-1.0.1');
    assert.deepEqual(notes(mac.data), ['imported']);
  });

  test('an interrupted drain, missing stop receipt and refusing window do not publish a replacement', async (t) => {
    const mac = setUp(t);
    await addA(mac);
    const image = numberedImage(mac, '2.0.0');
    const count = starts(mac);
    mac.put('state/fail-replay-before-drain');
    await mac.refuse(/cut-before-drain/, 'update', image);
    await mac.open();
    assert.equal(starts(mac), count);
    await mac.refuse(/handoff is unfinished/, 'check');
    remove(mac, 'fail-replay-before-drain');
    await mac.refuse(/old app and data are unchanged/, 'update');
    mac.put('state/stop-no-receipt');
    await mac.refuse(/stop_timeout/, 'update', image);
    remove(mac, 'stop-no-receipt');
    mac.put('state/window-refuses');
    await mac.refuse(/window_open/, 'update', image);
    assert.equal(mac.version(), 'release-1.0.0');
    assert.equal(mac.running(), true);
    assert.equal(
      existsSync(join(mac.profiles, 'Accomplice-maintenance/latest-update')),
      false,
    );
  });

  test('an expired start retires before enforcing the recovery-only restart guard', async (t) => {
    const mac = setUp(t);
    await addA(mac);
    mac.put('state/repair-expired');
    mac.put('state/restart-before-recover');
    await mac.refuse(
      /hasn’t finished starting/,
      'update',
      numberedImage(mac, '1.1.0'),
    );
    const id = recovery(mac);
    const fixed = numberedImage(mac, '1.2.0');
    const before = starts(mac);
    mac.put('state/launch-refusal', 'config');
    database(mac.data, 'failed live');
    await mac.refuse(
      /Restart your Mac before running this recovery command/,
      'restore-update',
      id,
      fixed,
    );
    await mac.refuse(
      /Restart your Mac before running this recovery command/,
      'check',
    );
    assert.equal(mac.version(), 'release-1.1.0');
    assert.equal(starts(mac), before);
    remove(mac, 'repair-expired');
    remove(mac, 'restart-before-recover');
    remove(mac, 'retiring');
    assert.ok((await mac.restart()).ok);
    const printed = await mac.run(join(mac.root, 'bin/launchctl'), [
      'print',
      `gui/${process.getuid()}/com.accomplice.service.installed`,
    ]);
    assert.ok(printed.ok, printed.text);
    assert.match(printed.text, /^\tstate = spawn scheduled$/m);
    assert.match(printed.text, /^\tjob state = spawn failed$/m);
    assert.doesNotMatch(printed.text, /^\tpid = /m);
    await mac.pass('restore-update', id, fixed);
    assert.equal(mac.version(), 'release-1.2.0');
    assert.equal(starts(mac), before + 1);
    assert.deepEqual(notes(mac.data), ['imported']);
    const displaced = mac.kept('Accomplice-displaced-');
    assert.equal(displaced.length, 1);
    assert.deepEqual(notes(join(mac.profiles, displaced[0])), [
      'imported',
      'failed live',
    ]);
  });

  for (const boundary of [
    'outcome',
    'latest-update',
    'failed-recovery',
    'finished.json',
  ]) {
    test(
      'failed restore replays retirement after writing ' + boundary,
      async (t) => {
        const mac = setUp(t);
        await addA(mac, '1.0.1');
        await mac.pass('update', numberedImage(mac, '1.1.0'));
        const source = recovery(mac);
        const initial = numberedImage(mac, '1.2.0');
        const fixed = numberedImage(mac, '1.3.0');
        mac.put('state/repair-expired');
        await mac.refuse(
          /hasn’t finished starting/,
          'restore-update',
          source,
          initial,
        );
        const before = starts(mac);
        const maintain = join(mac.profiles, 'Accomplice-maintenance');
        const pending = join(maintain, 'pending.json');
        const failed = JSON.parse(readFileSync(pending, 'utf8')).id;
        mac.put('state/cut-retirement', boundary);
        await mac.refuse(
          /cut after retirement (pointer|archive)/,
          'restore-update',
          source,
          fixed,
        );
        const archived = boundary === 'finished.json';
        assert.equal(existsSync(pending), !archived);
        if (archived) {
          mac.put('state/restart-before-recover');
          await mac.refuse(
            /Restart your Mac before running this recovery command/,
            'restore-update',
            source,
            fixed,
          );
          remove(mac, 'restart-before-recover');
        }
        await mac.refuse(
          archived ? /strictly newer/ : /fixed newer build/,
          'restore-update',
          source,
          initial,
        );
        assert.equal(starts(mac), before);
        assert.equal(mac.version(), 'release-1.2.0');
        assert.equal(recovery(mac), source);
        assert.equal(
          readFileSync(join(maintain, 'failed-recovery'), 'utf8').trim(),
          failed,
        );
        assert.ok(
          existsSync(join(maintain, 'transactions', failed, 'finished.json')),
        );
        assert.ok(!existsSync(pending));
        await mac.refuse(/restore-update/, 'undo-update');
      },
    );
  }

  test('an approval pause stays pending and resumes the same in-app update', async (t) => {
    const mac = setUp(t);
    const { launch, resume, pending, result } = await addInApp(mac);
    mac.put('state/approval-required');
    const waiting = await launch();
    assert.equal(waiting.ok, false);
    assert.match(waiting.text, /Allow Accomplice in Login Items/);
    assert.equal(JSON.parse(readFileSync(pending, 'utf8')).phase, 'start');
    const before = starts(mac);
    remove(mac, 'approval-required');
    const resumed = await resume();
    assert.equal(resumed.ok, true, resumed.text);
    assert.equal(result().reason, 'ready');
    assert.equal(result().unchangedAndUsable, false);
    assert.equal(starts(mac), before + 1);
    assert.equal(existsSync(pending), false);
  });

  test('a running unverified job is never restarted by update or check', async (t) => {
    const mac = setUp(t);
    await addA(mac);
    mac.put('state/clock');
    mac.put('state/health', 'uncertain');
    await mac.refuse(
      /Startup could not be confirmed/,
      'update',
      numberedImage(mac, '2.0.0'),
    );
    const count = starts(mac);
    await mac.refuse(/Startup could not be confirmed/, 'update');
    await mac.refuse(/Startup could not be confirmed/, 'check');
    assert.equal(starts(mac), count);
    remove(mac, 'health');
    await mac.pass('check');
  });

  test('the spare-account check runs across a new login, and cleans up', async (t) => {
    const mac = setUp(t);
    const spare = (command, answers = '') =>
      new Promise((resolve) => {
        const child = execFile(
          ...confined(mac.root, '/bin/bash', [mac.spare, command]),
          { env: mac.env, cwd: mac.root },
          (error, stdout, stderr) =>
            resolve({ ok: !error, text: stdout + stderr }),
        );
        child.stdin.on('error', () => {});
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

test('numbered file records reject equal releases and verify the published product inventory', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'numbered-records-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helper = fileURLToPath(
    new URL('../reingestion/numbered-files.mjs', import.meta.url),
  );
  const run = (...args) =>
    spawnSync(process.execPath, [helper, ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  assert.equal(run('greater', '2.0.0-rc.10', '2.0.0-rc.2').status, 0);
  assert.equal(run('greater', '2.0.0+new', '2.0.0+old').status, 1);
  const id = run('id').stdout.trim();
  assert.equal(
    run(
      'pending',
      'pending.json',
      'update',
      id,
      'drain',
      'abcdef',
      'defabc',
      'defabc',
      '2.0.0',
      '-',
      '-',
      '-',
    ).status,
    0,
  );
  const folderIdentity = 'abcdef0123456789abcdef0123456789:2';
  assert.equal(
    run('phase', 'pending.json', 'exchange', folderIdentity, '-').status,
    0,
  );
  assert.equal(
    run('read', 'pending.json', 'liveData').stdout.trim(),
    folderIdentity,
  );
  database(join(dir, 'live'), 'fixture');
  writeFileSync(join(dir, 'live', 'accomplice.sqlite-wal'), 'must not travel');
  writeFileSync(
    join(dir, 'live', 'background-service.json'),
    'must not travel',
  );
  writeFileSync(join(dir, 'live', 'settings.json'), '{}');
  mkdirSync(join(dir, 'live', 'claude-sign-ins', 'fixture-login'), {
    recursive: true,
  });
  const pipe = spawnSync('mkfifo', [
    join(dir, 'live', 'claude-sign-ins', 'fixture-login', 'running'),
  ]);
  assert.equal(pipe.status, 0, pipe.stderr.toString());
  const login = join('claude-sign-ins', 'fixture-login');
  const outside = join(dir, 'outside.log');
  writeFileSync(outside, 'outside the data folder');
  symlinkSync(outside, join(dir, 'live', login, 'external'));
  symlinkSync('missing.log', join(dir, 'live', login, 'latest'));
  const files = fileURLToPath(
    new URL('../reingestion/release-files.mjs', import.meta.url),
  );
  assert.equal(
    spawnSync(process.execPath, [files, 'sync-tree', join(dir, 'live')]).status,
    0,
  );
  assert.equal(run('product-copy', 'live', 'saved').status, 0);
  assert.deepEqual(readdirSync(join(dir, 'saved')).sort(), [
    'claude-sign-ins',
    'settings.json',
  ]);
  assert.deepEqual(readdirSync(join(dir, 'saved', login)).sort(), [
    'external',
    'latest',
  ]);
  assert.equal(readlinkSync(join(dir, 'saved', login, 'external')), outside);
  assert.equal(
    readlinkSync(join(dir, 'saved', login, 'latest')),
    'missing.log',
  );
  assert.equal(
    run('seal', 'saved', 'verified.json', 'abcdef', 'defabc', folderIdentity)
      .status,
    0,
  );
  assert.equal(
    run('verify', 'saved', 'verified.json', 'abcdef', 'defabc').status,
    0,
  );
  writeFileSync(outside, 'changed target');
  assert.equal(
    run('verify', 'saved', 'verified.json', 'abcdef', 'defabc').status,
    0,
  );
  const latest = join(dir, 'saved', login, 'latest');
  rmSync(latest);
  symlinkSync('another.log', latest);
  assert.equal(
    run('verify', 'saved', 'verified.json', 'abcdef', 'defabc').status,
    1,
  );
  rmSync(latest);
  symlinkSync('missing.log', latest);
  writeFileSync(join(dir, 'saved', 'settings.json'), '{"changed":true}');
  assert.equal(
    run('verify', 'saved', 'verified.json', 'abcdef', 'defabc').status,
    1,
  );
  const unexpected = join(login, 'running');
  renameSync(join(dir, 'live', unexpected), join(dir, 'saved', unexpected));
  const rejected = run(
    'seal',
    'saved',
    'untrusted.json',
    'abcdef',
    'defabc',
    folderIdentity,
  );
  assert.equal(rejected.status, 1);
  assert.equal(
    rejected.stderr.trim(),
    `Unexpected backup entry: ${unexpected}`,
  );
});
