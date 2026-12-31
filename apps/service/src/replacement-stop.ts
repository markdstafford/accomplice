import { spawnSync } from 'node:child_process';
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  fsyncSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { readBackgroundIntent } from './background-intent.js';

const shape = z.strictObject({
  transaction: z.string().regex(/^(?:legacy|[0-9a-f-]{36})$/),
  pid: z.number().int().positive(),
  started: z.string().regex(/^\d+:\d+$/),
  release: z.string(),
  nonce: z.string().regex(/^[0-9a-f]{48}$/),
  deadlineMs: z.number().int().positive(),
});
type Request = z.infer<typeof shape>;

function privateJson(path: string): unknown {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.size > 8192
    )
      throw new Error('Invalid maintenance record');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function request(directory: string): Request {
  return shape.parse(privateJson(join(directory, 'stop-request.json')));
}

function nativeStart(): string | undefined {
  const result = spawnSync(
    '/Applications/Accomplice.app/Contents/MacOS/accomplice-mac',
    ['maintenance-process-start', String(process.pid)],
    { env: {}, timeout: 1000, encoding: 'utf8' },
  );
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/** Capture only on SIGTERM. The receipt is valid only while this exact request
 * is still published, and only after every drain and database close succeeds. */
export function captureReplacementStop(
  directory: string,
  account: string,
  version: string,
  clock = Date.now,
  start = nativeStart,
) {
  try {
    const observed = request(directory);
    const now = clock();
    if (
      observed.pid !== process.pid ||
      observed.release !== version ||
      observed.deadlineMs < now ||
      observed.deadlineMs - now > 30_000 ||
      readBackgroundIntent(account) !== 'maintenance-hold' ||
      observed.started !== start()
    )
      return;
    return (result: 'checkpoint' | 'health-only') => {
      const stoppedAtMs = clock();
      if (
        stoppedAtMs > observed.deadlineMs ||
        readBackgroundIntent(account) !== 'maintenance-hold' ||
        JSON.stringify(request(directory)) !== JSON.stringify(observed)
      )
        throw new Error('Replacement stop expired');
      atomicRecord(
        directory,
        'stop-receipt.json',
        { request: observed, stoppedAtMs, result },
        () => {
          if (
            clock() > observed.deadlineMs ||
            JSON.stringify(request(directory)) !== JSON.stringify(observed)
          )
            throw new Error('Replacement stop expired');
        },
      );
    };
  } catch {
    return;
  }
}

/** A receipt is the last cleanup step, before ownership is dropped. Fatal
 * writer errors and failed drain/close operations share the nonzero outcome. */
export function finishReplacementStop(
  receipt: ReturnType<typeof captureReplacementStop>,
  exitCode: number,
  hadWorker: boolean,
  checkpointStartup?: () => void,
) {
  if (!receipt || exitCode !== 0) return;
  checkpointStartup?.();
  receipt(hadWorker || checkpointStartup ? 'checkpoint' : 'health-only');
}

function atomicRecord(
  directory: string,
  name: string,
  record: unknown,
  check = () => {},
) {
  const temp = join(directory, '.maintenance-' + randomUUID());
  const sync = (path: string) => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  try {
    writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    sync(temp);
    check();
    renameSync(temp, join(directory, name));
    sync(directory);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function rememberStartupFailure(
  directory: string,
  identity: string,
  release: string,
  reason: string,
) {
  atomicRecord(directory, 'startup-failure.json', {
    transaction: identity,
    release,
    reason,
  });
}

function archivedFailure(directory: string, release: string) {
  try {
    let id: string;
    try {
      id = readFileSync(join(directory, 'failed-recovery'), 'utf8').trim();
    } catch (error) {
      if (!missing(error)) throw error;
      id = readFileSync(join(directory, 'latest-update'), 'utf8').trim();
    }
    if (!/^[a-f0-9-]{36}$/.test(id)) return false;
    const failure = z
      .strictObject({
        transaction: z.string(),
        release: z.string(),
        reason: z.string(),
      })
      .parse(privateJson(join(directory, 'startup-failure.json')));
    return failure.transaction === id && failure.release === release;
  } catch (error) {
    return !missing(error);
  }
}

const pending = z.object({
  id: z.string().regex(/^[a-f0-9-]{36}$/),
  phase: z.string(),
});
const grant = z.strictObject({
  transaction: z.string(),
  release: z.string(),
  pid: z.number(),
  started: z.string(),
});
function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export function startIdentity(
  directory: string,
  home: string,
): string | undefined {
  try {
    const journal = pending.parse(privateJson(join(directory, 'pending.json')));
    if (journal.phase !== 'start' && journal.phase !== 'abort')
      throw new Error('Start not authorized');
    return journal.id;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const keep = join(home, 'accomplice-installed');
  try {
    const fd = openSync(
      join(keep, 'updating'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const s = fstatSync(fd);
      if (
        !s.isFile() ||
        s.uid !== process.getuid?.() ||
        s.mode & 0o077 ||
        s.size > 4096
      )
        throw new Error('Invalid update pointer');
      const dir = readFileSync(fd, 'utf8').trim();
      if (dirname(dir) !== keep) throw new Error('Invalid update pointer');
      return basename(dir);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export async function replacementStartAllowed(
  directory: string,
  home: string,
  version: string,
  stopping: () => boolean,
  startIdentityOfProcess = nativeStart,
): Promise<boolean> {
  let identity: string | undefined;
  try {
    identity = startIdentity(directory, home);
  } catch {
    return false;
  }
  if (!identity) return !archivedFailure(directory, version);
  const repair = join(directory, 'transactions', identity, 'start-repair.json');
  const retiring = () => {
    try {
      return (
        z.object({ stage: z.string() }).parse(privateJson(repair)).stage ===
        'retiring'
      );
    } catch (error) {
      return !missing(error);
    }
  };
  if (retiring()) return false;
  const start = startIdentityOfProcess();
  if (!start) return false;
  const deadline = performance.now() + 5_000;
  do {
    if (retiring()) return false;
    try {
      const approval = grant.parse(
        privateJson(join(directory, 'start-approved.json')),
      );
      if (
        approval.transaction === identity &&
        approval.release === version &&
        approval.pid === process.pid &&
        approval.started === start
      )
        return true;
    } catch (error) {
      if (!missing(error)) return false;
    }
    if (stopping()) return false;
    await delay(50);
  } while (performance.now() < deadline);
  return false;
}
