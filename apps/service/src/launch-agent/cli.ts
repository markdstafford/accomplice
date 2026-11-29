import { spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openPrivateLog,
  privateDirectory,
  readSettings,
  SettingsError,
} from '../settings.js';
import { LABEL, renderPlist, STDERR_LOG, STDOUT_LOG } from './plist.js';

function launchctl(...args: string[]) {
  return spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
}

function absent(result: ReturnType<typeof launchctl>): boolean {
  return (
    result.status !== 0 &&
    !result.error &&
    /Could not find service|No such process/i.test(result.stderr)
  );
}

function removeJob(gui: string): void {
  const target = `${gui}/${LABEL}`;
  const current = launchctl('print', target);
  if (absent(current)) return;
  if (current.status !== 0)
    throw new Error('Could not inspect the development launch agent');
  const result = launchctl('bootout', target);
  if (result.status !== 0 && !absent(result))
    throw new Error('Could not remove the development launch agent');
}

function run(action: string | undefined): void {
  if (process.platform !== 'darwin')
    throw new Error('The development launch agent requires macOS');
  const { homedir, uid } = userInfo();
  const gui = `gui/${uid}`;
  if (launchctl('print', gui).status !== 0)
    throw new Error('A macOS GUI login session is required');
  const directory = join(homedir, 'Library/LaunchAgents');
  const plist = join(directory, `${LABEL}.plist`);

  if (action === 'uninstall') {
    removeJob(gui);
    rmSync(plist, { force: true });
    return;
  }
  if (action !== 'install') throw new Error('Expected install or uninstall');
  const pinned = readFileSync(
    new URL('../../../../.node-version', import.meta.url),
    'utf8',
  ).trim();
  if (process.versions.node !== pinned)
    throw new Error(`The launch agent requires pinned Node ${pinned}`);
  const node = realpathSync(process.execPath);
  const entry = realpathSync(
    fileURLToPath(new URL('../development.js', import.meta.url)),
  );
  const settings = readSettings(process.env, homedir);
  settings.dataDirectory = privateDirectory(settings.dataDirectory);
  const contents = renderPlist(settings, node, entry);
  for (const name of [STDOUT_LOG, STDERR_LOG])
    closeSync(openPrivateLog(join(settings.dataDirectory, name)));

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${LABEL}.${randomUUID()}.plist`);
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    if (spawnSync('/usr/bin/plutil', ['-lint', temporary]).status !== 0) {
      throw new Error('The generated launch agent plist failed validation');
    }
    removeJob(gui);
    renameSync(temporary, plist);
    if (launchctl('bootstrap', gui, plist).status !== 0) {
      throw new Error('Could not register the development launch agent');
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

try {
  run(process.argv[2]);
} catch (error) {
  // Unexpected OS exceptions can contain untrusted paths or subprocess output.
  const detail =
    error instanceof SettingsError ||
    (error instanceof Error && !('code' in error))
      ? error.message
      : 'Launch agent operation failed';
  process.stderr.write(`${detail}\n`);
  process.exitCode = 1;
}
