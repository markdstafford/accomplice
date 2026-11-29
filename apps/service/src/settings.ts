import {
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  closeSync,
  chmodSync,
  statSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

export const DEFAULT_PORT = 43127;
export const LOOPBACK = '127.0.0.1';
export const canonicalDirectory = (home: string) =>
  join(home, 'Library/Application Support/Accomplice');

const settingsSchema = z.object({
  ACCOMPLICE_DATA_DIR: z
    .string()
    .refine(
      (path) =>
        !path.includes('\0') && (isAbsolute(path) || path.startsWith('~/')),
    ),
  ACCOMPLICE_PORT: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.int().min(1).max(65535)),
  ACCOMPLICE_LOG_LEVEL: z.enum([
    'fatal',
    'error',
    'warn',
    'info',
    'debug',
    'trace',
  ]),
  ACCOMPLICE_SECRET_STORE: z.enum(['keychain', 'memory']),
});

const forms = {
  ACCOMPLICE_DATA_DIR: 'an absolute path or a path starting with ~/',
  ACCOMPLICE_PORT: 'a decimal integer from 1 through 65535',
  ACCOMPLICE_LOG_LEVEL: 'fatal, error, warn, info, debug, or trace',
  ACCOMPLICE_SECRET_STORE: 'keychain or memory',
};

export class SettingsError extends Error {}

export function readSettings(
  env: NodeJS.ProcessEnv,
  home = userInfo().homedir,
) {
  const result = settingsSchema.safeParse({
    ACCOMPLICE_DATA_DIR: env.ACCOMPLICE_DATA_DIR ?? canonicalDirectory(home),
    ACCOMPLICE_PORT: env.ACCOMPLICE_PORT ?? String(DEFAULT_PORT),
    ACCOMPLICE_LOG_LEVEL: env.ACCOMPLICE_LOG_LEVEL ?? 'info',
    ACCOMPLICE_SECRET_STORE: env.ACCOMPLICE_SECRET_STORE ?? 'keychain',
  });
  if (!result.success) {
    const setting = result.error.issues[0]?.path[0] as keyof typeof forms;
    throw new SettingsError(`${setting} must be ${forms[setting]}`);
  }
  const data = result.data;
  const path = data.ACCOMPLICE_DATA_DIR;
  return {
    dataDirectory: path.startsWith('~/') ? join(home, path.slice(2)) : path,
    port: data.ACCOMPLICE_PORT,
    logLevel: data.ACCOMPLICE_LOG_LEVEL,
    secretStore: data.ACCOMPLICE_SECRET_STORE,
  };
}

export type Settings = ReturnType<typeof readSettings>;

export function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const canonical = realpathSync(path);
  const stat = statSync(canonical);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.()) {
    throw new Error('Expected a user-owned directory');
  }
  if ((stat.mode & 0o777) !== 0o700) chmodSync(canonical, 0o700);
  return canonical;
}

export function openPrivateLog(path: string): number {
  const fd = openSync(
    path,
    constants.O_CREAT |
      constants.O_APPEND |
      constants.O_WRONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.())
      throw new Error('Expected a user-owned log');
    fchmodSync(fd, 0o600);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
