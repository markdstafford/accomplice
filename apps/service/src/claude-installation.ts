/** Resolve one installed file per operation; never pass the mutable launcher to Claude. */
import { accessSync, constants, lstatSync, type BigIntStats } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export type ClaudeExecutable = {
  executable: string;
  assertCurrent(): void;
};

function executableFile(path: string, info: BigIntStats): boolean {
  if (!info.isFile() || info.mode & 0o022n || !(info.mode & 0o111n))
    return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') return false;
    throw error;
  }
}

/** Null means definitely missing or unsafe. Other failures are uncertain. */
export async function resolveClaudeExecutable(
  home: string,
  signal: AbortSignal,
  homebrew: string | null = '/opt/homebrew/bin/claude',
): Promise<ClaudeExecutable | null> {
  const launchers = [join(home, '.local/bin/claude'), homebrew];
  for (let pass = 0; pass < 2; pass++) {
    for (const launcher of launchers) {
      signal.throwIfAborted();
      if (!launcher) continue;
      let executable: string;
      try {
        executable = await realpath(launcher);
      } catch (error) {
        signal.throwIfAborted();
        const { code } = error as NodeJS.ErrnoException;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue; // Includes dangling links.
        if (code === 'ELOOP') return null;
        throw error;
      }
      signal.throwIfAborted();
      const selected = lstatSync(executable, { bigint: true });
      if (!executableFile(executable, selected)) return null;
      return {
        executable,
        assertCurrent() {
          signal.throwIfAborted();
          const current = lstatSync(executable, { bigint: true });
          if (
            current.dev !== selected.dev ||
            current.ino !== selected.ino ||
            current.ctimeNs !== selected.ctimeNs ||
            current.mtimeNs !== selected.mtimeNs ||
            current.size !== selected.size ||
            !executableFile(executable, current)
          )
            throw new Error('Claude executable changed');
        },
      };
    }
    if (pass === 0) await delay(500, undefined, { signal });
  }
  signal.throwIfAborted();
  return null;
}

/** Only private test forks receive this argument; production uses the default. */
export function fixtureHomebrewCandidate(
  arg?: string,
): string | null | undefined {
  return arg === '' ? null : arg;
}
