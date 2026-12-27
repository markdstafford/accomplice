import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = constants;

/** A folder that this service did not make, or that others can reach. */
export class UnsafeFolder extends Error {}
async function owned(path: string) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o700
  )
    throw new UnsafeFolder();
}

/**
 * Private folders for Claude Code, one for each sign-in. Claude Code names its
 * Keychain entry after the folder's path, so a folder is never moved.
 *
 * Each holds `config`, which Claude Code uses, and `running`, a pipe that a
 * sign-in keeps open for as long as any of its processes lives.
 */
export class ClaudeFolders {
  readonly #root: string;
  constructor(dataDirectory: string) {
    this.#root = join(dataDirectory, 'claude-sign-ins');
  }
  path(login: string) {
    if (!/^[\w-]{1,128}$/.test(login)) throw new UnsafeFolder();
    return join(this.#root, login);
  }
  #pipe(login: string) {
    return join(this.path(login), 'running');
  }

  /** Make a folder for a new sign-in. An existing one is never reused. */
  async create(login: string) {
    const path = this.path(login);
    await mkdir(this.#root, { mode: 0o700 }).catch((error: unknown) => {
      if (codeOf(error) !== 'EEXIST') throw error;
    });
    await owned(this.#root);
    await mkdir(path, { mode: 0o700 });
    await mkdir(join(path, 'config'), { mode: 0o700 });
    await runFile('/usr/bin/mkfifo', ['-m', '600', this.#pipe(login)]);
    return (await this.config(login))!;
  }
  /** Where Claude Code keeps this sign-in, or undefined if there is none. */
  async config(login: string) {
    const path = this.path(login);
    const config = join(path, 'config');
    try {
      for (const folder of [this.#root, path, config]) await owned(folder);
      return config;
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return;
      throw error;
    }
  }
  /** Hand this to a sign-in, which shows that it runs by keeping it open. */
  handle(login: string) {
    return open(this.#pipe(login), O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  }
  /** Whether a sign-in still runs, even one from before the service started. */
  async running(login: string) {
    try {
      const pipe = await open(
        this.#pipe(login),
        O_WRONLY | O_NONBLOCK | O_NOFOLLOW,
      );
      await pipe.close();
      return true;
    } catch (error) {
      // The system refuses to open a pipe that no process reads.
      if (['ENXIO', 'ENOENT'].includes(codeOf(error) ?? '')) return false;
      throw error;
    }
  }
  /** Folders with the names that this service gives them. */
  async list() {
    try {
      await owned(this.#root);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return [];
      throw error;
    }
    return (await readdir(this.#root, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() &&
          /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(entry.name),
      )
      .map(({ name }) => name);
  }
  async remove(login: string) {
    await owned(this.#root);
    await rm(this.path(login), { recursive: true, force: true });
  }
}
