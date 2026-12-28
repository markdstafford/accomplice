import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClaudeFolders } from './claude-folders.js';
import { waitFor } from './wait-for.test-support.js';

const { installedClaude } = (await import(
  new URL('../dist/claude-runtime.js', import.meta.url).href
)) as typeof import('./claude-runtime.js');

let home: string;
let folders: ClaudeFolders;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'claude-login-')));
  folders = new ClaudeFolders(home);
  const bin = join(home, '.local/bin');
  await mkdir(bin, { recursive: true });
  const executable = join(bin, 'claude');
  vi.stubEnv('DISABLE_AUTOUPDATER', '1');
  vi.stubEnv('DISABLE_UPDATES', '1');
  vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
  await copyFile(
    new URL('./claude-login.test-fixture.sh', import.meta.url),
    executable,
  );
  await chmod(executable, 0o700);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const logins = () =>
  installedClaude(home, home, undefined, join(home, 'brew-claude')).logins;
const never = () => new AbortController().signal;
const soon = () => Date.now() + 300_000;
const wait = <T>(description: string, read: () => T | undefined) =>
  waitFor(read, { description, deadlineMs: 10_000, intervalMs: 20 });
/** Wait until the fake Claude waits for a browser, and return its process. */
async function browser(login: string) {
  const file = join(folders.path(login), 'config', 'pid');
  execFileSync('/usr/bin/mkfifo', [join(folders.path(login), 'browser')]);
  return wait('sign-in running', () =>
    existsSync(file) && readFileSync(file, 'utf8')
      ? +readFileSync(file, 'utf8')
      : undefined,
  );
}
const signedInAs = (login: string, email: string) =>
  writeFile(join(folders.path(login), 'browser'), email + '\n');
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function created(login: string) {
  await wait(
    'folder',
    () => existsSync(join(folders.path(login), 'running')) || undefined,
  );
}

test('two accounts sign in at once, and signing one out leaves the other', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const service = logins();
  const both = [a, b].map((login) => service.signIn(login, soon(), never()));
  for (const login of [a, b]) {
    await created(login);
    await browser(login);
    expect(await folders.running(login)).toBe(true);
    // It is still being used, so it stays.
    expect(await service.forget(login, never())).toBe(false);
  }
  await signedInAs(b, 'b@example.test');
  await signedInAs(a, 'a@example.test');
  expect(await Promise.all(both)).toEqual([true, true]);
  expect((await service.list()).sort()).toEqual([a, b].sort());

  const launcher = join(home, '.local/bin/claude');
  const updated = join(home, 'brew-claude');
  const script = await readFile(launcher, 'utf8');
  await writeFile(updated, script.replace('12.10.1000', '13.0.1'), {
    mode: 0o700,
  });
  await rm(launcher);

  // While Claude cannot sign out, the folder that names the sign-in is kept.
  await writeFile(join(home, 'offline'), '');
  await expect(service.forget(a, never())).rejects.toThrow();
  expect((await service.list()).sort()).toEqual([a, b].sort());
  await rm(join(home, 'offline'));

  expect(await service.forget(a, never())).toBe(true);
  expect(await service.list()).toEqual([b]);
  expect(readFileSync(join(home, 'logouts'), 'utf8')).toBe(
    join(folders.path(a), 'config') + '\n',
  );
  expect(
    readFileSync(join(folders.path(b), 'config', 'signed-in'), 'utf8'),
  ).toBe('b@example.test');
});

test.each(['cancel', 'time limit'] as const)(
  'a sign-in that ends by %s leaves no process, even a stubborn one',
  async (how) => {
    await writeFile(join(home, 'stubborn'), '');
    const login = randomUUID();
    const stop = new AbortController();
    const limit = how === 'cancel' ? soon() : Date.now() + 1500;
    const signingIn = logins().signIn(login, limit, stop.signal);
    await created(login);
    const pid = await browser(login);
    if (how === 'cancel') stop.abort();
    expect(await signingIn).toBe(false);
    expect(alive(pid)).toBe(false);
    expect(await folders.running(login)).toBe(false);
    expect(await logins().forget(login, never())).toBe(true);
    expect(await readdir(join(home, 'claude-sign-ins'))).toEqual([]);
  },
);

test('a crash of the service ends its sign-in, and the next start removes it', async () => {
  const login = randomUUID();
  const service = fork(
    new URL('./claude-login.test-support.mjs', import.meta.url),
    [home, home, login],
    { execArgv: [], stdio: 'ignore' },
  );
  const exited = once(service, 'exit');
  await created(login);
  const pid = await browser(login);
  service.kill('SIGKILL');
  await exited;
  await waitFor(
    async () => ((await folders.running(login)) ? undefined : true),
    { description: 'helper ended', deadlineMs: 10_000, intervalMs: 20 },
  );
  expect(alive(pid)).toBe(false);
  expect(await logins().list()).toEqual([login]);
  expect(await logins().forget(login, never())).toBe(true);
  expect(await logins().list()).toEqual([]);
});
