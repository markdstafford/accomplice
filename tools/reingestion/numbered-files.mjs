import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
// Durable Terminal records, recovery inventory and space checks.
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { releaseVersion } from '../mac/release-version.mjs';
import { syncPath, syncTree } from './release-files.mjs';

function record(path, value) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(value) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    syncPath(temp);
    renameSync(temp, path);
    syncPath(dirname(path));
  } finally {
    rmSync(temp, { force: true });
  }
}

function json(path) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const s = lstatSync(path);
    if (
      !s.isFile() ||
      s.uid !== process.getuid() ||
      s.mode & 0o077 ||
      s.size > 8192
    )
      throw new Error('Untrusted record');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function compare(left, right) {
  const parts = (value) => {
    releaseVersion({ ACCOMPLICE_RELEASE_VERSION: value });
    const [, core, pre] = /^(\d+\.\d+\.\d+)(?:-([^+]+))?/.exec(value);
    return [core.split('.'), pre?.split('.')];
  };
  const order = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
  const num = (a, b) => order(a.length, b.length) || order(a, b);
  const [a, ap] = parts(left),
    [b, bp] = parts(right);
  for (let i = 0; i < 3; i++) {
    const n = num(a[i], b[i]);
    if (n) return n;
  }
  if (!ap || !bp) return Number(!ap) - Number(!bp);
  for (let i = 0; i < Math.min(ap.length, bp.length); i++) {
    const x = ap[i],
      y = bp[i],
      xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    const n =
      xn && yn ? num(x, y) : xn !== yn ? Number(yn) - Number(xn) : order(x, y);
    if (n) return n;
  }
  return order(ap.length, bp.length);
}

const transient = new Set([
  'accomplice.sqlite-wal',
  'accomplice.sqlite-shm',
  'accomplice.sqlite-journal',
  'background-service.json',
  'background-service.lock',
  'service.lock.sqlite',
  'service.lock.sqlite-journal',
  'keychain-slots.lock',
  'browse-preparation.json',
  'recovered-update.json',
]);
function entries(root, visit, relative = '') {
  for (const name of readdirSync(join(root, relative)).sort()) {
    const path = join(relative, name);
    const s = lstatSync(join(root, path));
    visit(path, s);
    if (s.isDirectory()) entries(root, visit, path);
  }
}
function digest(root) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  entries(root, (path, s) => {
    if (s.isSymbolicLink()) {
      const target = readlinkSync(join(root, path), { encoding: 'buffer' });
      hash.update(
        JSON.stringify([path, s.mode, target.toString('hex')]) + '\n',
      );
      return;
    }
    if (!s.isDirectory() && !s.isFile())
      throw new Error(`Unexpected backup entry: ${path}`);
    hash.update(
      JSON.stringify([path, s.mode, s.isDirectory() ? null : s.size]) + '\n',
    );
    if (s.isFile()) {
      const fd = openSync(
        join(root, path),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        let n;
        while ((n = readSync(fd, buffer)) !== 0)
          hash.update(buffer.subarray(0, n));
      } finally {
        closeSync(fd);
      }
    }
  });
  return hash.digest('hex');
}
function productCopy(from, to) {
  mkdirSync(to, { mode: 0o700 });
  for (const name of readdirSync(from)) {
    if (
      transient.has(name) ||
      name === 'accomplice.sqlite' ||
      name.startsWith('.browse-')
    )
      continue;
    cpSync(join(from, name), join(to, name), {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
      filter(path) {
        const s = lstatSync(path);
        if (s.isSocket() || s.isFIFO()) return false;
        if (!s.isDirectory() && !s.isFile() && !s.isSymbolicLink())
          throw new Error(`Unexpected product entry: ${relative(from, path)}`);
        return true;
      },
    });
  }
}
function bytes(path) {
  if (!existsSync(path)) return 0;
  const s = lstatSync(path);
  let total = s.isFile() ? s.size : 0;
  if (s.isDirectory())
    entries(path, (_name, item) => {
      if (item.isFile()) total += item.size;
    });
  return total;
}
function free(requirements) {
  const volumes = new Map();
  for (const [path, amount] of requirements) {
    const dev = statSync(path).dev;
    const info = volumes.get(dev) ?? { path, need: 0 };
    info.need += amount;
    volumes.set(dev, info);
  }
  for (const { path, need } of volumes.values()) {
    const { bsize, bavail } = statfsSync(path);
    const available = bsize * bavail;
    if (need > available) console.log(need - available);
    if (need > available)
      throw new Error(
        'insufficient_space: required ' +
          need +
          ' bytes, available ' +
          available +
          ' bytes at ' +
          path,
      );
  }
}
const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const keys = [
  'command',
  'id',
  'phase',
  'oldHash',
  'targetHash',
  'pinHash',
  'version',
  'source',
  'liveData',
  'stagedData',
];
function journal(file) {
  const j = json(file);
  if (
    Object.keys(j).length !==
      keys.length + Number(Object.hasOwn(j, 'restoreImage')) ||
    (j.restoreImage !== undefined &&
      (j.command !== 'restore-update' ||
        !/^[a-f0-9]{64}$/.test(j.restoreImage))) ||
    !keys.every((p) => typeof j[p] === 'string') ||
    !id.test(j.id) ||
    !['update', 'undo-update', 'restore-update'].includes(j.command) ||
    !['drain', 'exchange', 'start', 'abort'].includes(j.phase) ||
    ![j.oldHash, j.targetHash, j.pinHash].every((h) =>
      /^[A-Za-z0-9.-]+$/.test(h),
    ) ||
    !(j.command === 'update' ? j.source === '-' : id.test(j.source)) ||
    ![j.liveData, j.stagedData].every(
      (v) => v === '-' || /^[a-f0-9]{32}:\d+$/.test(v),
    ) ||
    releaseVersion({ ACCOMPLICE_RELEASE_VERSION: j.version }) === '0.0.0'
  )
    throw new Error('Unrecognized pending transaction; leave both pairs alone');
  return j;
}

const [, , op, ...a] = process.argv;
try {
  switch (op) {
    case 'id':
      console.log(randomUUID());
      break;
    case 'restore-image':
      console.log(createHash('sha256').update(resolve(a[0])).digest('hex'));
      break;
    case 'valid-id':
      if (!id.test(a[0])) throw new Error('Invalid recovery ID');
      break;
    case 'greater':
      if (compare(a[0], a[1]) <= 0)
        throw new Error('The candidate must have greater SemVer precedence');
      break;
    case 'pending': {
      const [file, ...values] = a;
      const pending = Object.fromEntries(keys.map((p, i) => [p, values[i]]));
      if (values[keys.length]) pending.restoreImage = values[keys.length];
      record(file, pending);
      break;
    }
    case 'phase': {
      const j = journal(a[0]);
      j.phase = a[1];
      if (a[2]) [j.liveData, j.stagedData] = a.slice(2);
      record(a[0], j);
      break;
    }
    case 'read':
      console.log(journal(a[0])[a[1]] ?? '');
      break;
    case 'product-copy':
      productCopy(...a);
      break;
    case 'seal': {
      const [root, output, oldHash, targetHash, dataId] = a;
      const inventory = digest(root);
      syncTree(root);
      record(output, { oldHash, targetHash, dataId, digest: inventory });
      break;
    }
    case 'verify': {
      const [root, manifest, oldHash, targetHash] = a;
      const v = json(manifest);
      if (
        (oldHash && v.oldHash !== oldHash) ||
        (targetHash && v.targetHash !== targetHash) ||
        v.digest !== digest(root)
      )
        throw new Error('Recovery inventory does not match');
      break;
    }
    case 'manifest':
      console.log(json(a[0])[a[1]]);
      break;
    case 'space': {
      const [applications, maintenance, profiles, bundle, data, action, pin] =
        a;
      const db = join(data, 'accomplice.sqlite');
      const workspace = 3 * (bytes(db) + bytes(db + '-wal')) + 64 * 1024 * 1024;
      const appBytes = bundle === '-' ? 0 : bytes(bundle);
      free([
        [applications, appBytes],
        [
          maintenance,
          (pin ? bytes(pin) : appBytes) +
            workspace +
            (action === 'update' ? bytes(data) : 0),
        ],
        [profiles, workspace + (action === 'update' ? 0 : bytes(data))],
      ]);
      break;
    }
    case 'in-app-result': {
      const [path, attemptId, version, reason, unchanged, bytes] = a;
      const requiredFreeBytes = bytes ? Number(bytes) : null;
      if (
        !id.test(attemptId) ||
        !/^\d+\.\d+\.\d+$/.test(version) ||
        ![
          'space',
          'refused',
          'backup',
          'stop',
          'window',
          'exchange',
          'ready',
          'repair_failed',
        ].includes(reason) ||
        unchanged !==
          (['ready', 'repair_failed'].includes(reason) ? 'false' : 'true') ||
        (requiredFreeBytes !== null &&
          (reason !== 'space' ||
            !Number.isSafeInteger(requiredFreeBytes) ||
            requiredFreeBytes <= 0))
      )
        throw new Error('Invalid update result');
      record(path, {
        attemptId,
        version,
        reason,
        unchangedAndUsable: unchanged === 'true',
        requiredFreeBytes,
      });
      break;
    }
    case 'hold':
      record(join(a[0], 'background-service.json'), {
        version: 1,
        intent: 'maintenance-hold',
      });
      break;
    case 'recovered':
      record(join(a[0], 'recovered-update.json'), {
        version: 1,
        recoveryId: a[1],
      });
      break;
    default:
      throw new Error('Invalid maintenance operation');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
