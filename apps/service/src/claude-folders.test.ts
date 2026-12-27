import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ClaudeFolders, UnsafeFolder } from './claude-folders.js';

let data: string;
let folders: ClaudeFolders;
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'claude-folders-'));
  folders = new ClaudeFolders(data);
});
afterEach(() => rm(data, { recursive: true, force: true }));

test('each sign-in gets a folder that only its owner can reach', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const config = await folders.create(a);
  expect(await folders.create(b)).not.toBe(config);
  for (const path of [join(data, 'claude-sign-ins'), folders.path(a), config])
    expect((await lstat(path)).mode & 0o777).toBe(0o700);
  expect(await folders.config(a)).toBe(config);
  await expect(folders.create(a)).rejects.toMatchObject({ code: 'EEXIST' });
  await folders.remove(a);
  expect(await folders.config(a)).toBeUndefined();
  expect(await folders.list()).toEqual([b]);
});

test.each(['root', 'folder', 'config'] as const)(
  'a %s that is a link or open to others is refused',
  async (which) => {
    const login = randomUUID();
    const config = await folders.create(login);
    const path = {
      root: join(data, 'claude-sign-ins'),
      folder: folders.path(login),
      config,
    }[which];
    await chmod(path, 0o750);
    await expect(folders.config(login)).rejects.toThrow(UnsafeFolder);
    await chmod(path, 0o700);
    await rename(path, join(data, 'elsewhere'));
    await symlink(join(data, 'elsewhere'), path);
    await expect(folders.config(login)).rejects.toThrow(UnsafeFolder);
    if (which === 'root') await expect(folders.list()).rejects.toThrow();
    else await folders.remove(login);
    expect((await lstat(join(data, 'elsewhere'))).isDirectory()).toBe(true);
  },
);

test('a name cannot leave the folder, and only our own names are listed', async () => {
  expect(await folders.list()).toEqual([]);
  for (const name of ['..', 'a/b', '', '.'])
    expect(() => folders.path(name)).toThrow(UnsafeFolder);
  const login = randomUUID();
  await folders.create(login);
  const root = join(data, 'claude-sign-ins');
  await mkdir(join(root, 'notes'));
  await writeFile(join(root, randomUUID()), '');
  await symlink(data, join(root, randomUUID()));
  expect(await folders.list()).toEqual([login]);
  expect(await readdir(root)).toHaveLength(4);
});

test('a sign-in is running for as long as something holds its pipe', async () => {
  const login = randomUUID();
  await folders.create(login);
  expect(await folders.running(login)).toBe(false);
  const held = await folders.handle(login);
  expect(await folders.running(login)).toBe(true);
  await held.close();
  expect(await folders.running(login)).toBe(false);
});
