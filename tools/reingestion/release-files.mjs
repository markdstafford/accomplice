import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from '../mac/release-version.mjs';

export function syncPath(path) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isDirectory() && !stat.isFile())
      throw new Error('Unsupported file');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Persist children before the final directory entry is published. */
export function syncTree(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return; // Its parent contains the link, not its target.
  if (info.isFIFO()) return; // A Claude sign-in pipe has no persisted contents.
  if (info.isDirectory())
    for (const name of readdirSync(path)) syncTree(join(path, name));
  syncPath(path);
}

export function aiOff(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const settings = db
      .prepare('SELECT id, enabled FROM ai_language_settings')
      .all();
    return (
      settings.length === 1 && settings[0].id === 1 && settings[0].enabled === 0
    );
  } finally {
    db.close();
  }
}

export function ownershipAvailable(directory) {
  const path = join(directory, 'service.lock.sqlite');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw new Error('Untrusted ownership lock');
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE; ROLLBACK');
  } finally {
    db.close();
  }
}

export function legacyHold(filename) {
  const fd = openSync(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid() ||
      stat.size > 512
    )
      return false;
    const text = readFileSync(fd, 'utf8');
    const record = JSON.parse(text);
    return (
      text.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length === 2 &&
      Object.keys(record).length === 2 &&
      record.version === 1 &&
      record.intent === 'maintenance-hold'
    );
  } finally {
    closeSync(fd);
  }
}

export function checkRelease(manifest, version) {
  return (
    releaseVersion({ ACCOMPLICE_RELEASE_VERSION: version }) === version &&
    JSON.parse(readFileSync(manifest, 'utf8')).version === version
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [, , command, path, version] = process.argv;
    if (command === 'check-release' && version) {
      if (!checkRelease(path, version)) process.exitCode = 1;
      process.exit();
    }
    if (!path || process.argv.length !== 4)
      throw new Error('Invalid maintenance arguments');
    if (command === 'sync') syncPath(path);
    else if (command === 'sync-tree') syncTree(path);
    else if (command === 'ai-off') {
      if (!aiOff(path)) process.exitCode = 1;
    } else if (command === 'legacy-hold') {
      if (!legacyHold(path)) process.exitCode = 1;
    } else if (command === 'ownership-available') ownershipAvailable(path);
    else throw new Error('Invalid maintenance command');
  } catch {
    process.exitCode = 1;
  }
}
