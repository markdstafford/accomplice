import { execFileSync } from 'node:child_process';
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
} from 'node:fs';
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

export const minimumMacOS = '13.0';
export const capture = (program, args) =>
  execFileSync(program, args, { encoding: 'utf8' }).trim();
export const run = (program, args, options) =>
  execFileSync(program, args, { stdio: 'inherit', ...options });

const isBelow = (root, path) => {
  const name = relative(root, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
};
const system = (path) => /^\/(?:usr\/lib|System\/Library)\//.test(path);
const magic = new Set([
  'cffaedfe',
  'feedfacf',
  'cefaedfe',
  'feedface',
  'cafebabe',
  'bebafeca',
  'cafebabf',
  'bfbafeca',
]);
const containers = new Set([
  '.app',
  '.framework',
  '.xpc',
  '.appex',
  '.bundle',
  '.plugin',
]);

export function inventory(root) {
  root = realpathSync(root);
  const code = [];
  const nested = [];
  function visit(path) {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      if (isAbsolute(readlinkSync(path)) || !isBelow(root, realpathSync(path)))
        throw new Error('Payload symlink escapes its bundle');
    } else if (info.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name));
      if (path !== root && containers.has(extname(path))) nested.push(path);
    } else if (info.isFile()) {
      const fd = openSync(path, 'r');
      try {
        const header = Buffer.alloc(4);
        if (
          readSync(fd, header, 0, header.length, 0) === 4 &&
          magic.has(header.toString('hex'))
        )
          code.push(path);
      } finally {
        closeSync(fd);
      }
    } else throw new Error('Unexpected payload file type');
  }
  visit(root);
  return { code, nested };
}

const version = (value) =>
  value
    .split('.')
    .reduce((n, part, i) => n + Number(part) * 1000 ** (2 - i), 0);
const linkage = (path) =>
  capture('/usr/bin/otool', ['-l', path])
    .split(/Load command \d+/)
    .slice(1);
const field = (block, key) =>
  new RegExp('^\\s*' + key + ' (.*?)(?: \\(offset \\d+\\))?$', 'm').exec(
    block,
  )?.[1];
export function audit(root, entry, files = inventory(root).code) {
  root = realpathSync(root);
  const issues = [];
  const records = new Map(files.map((path) => [path, linkage(path)]));
  const expand = (value, from, executable) =>
    value
      .replace(/^@loader_path(?=\/|$)/, dirname(from))
      .replace(/^@executable_path(?=\/|$)/, dirname(executable));
  const rpaths = (path, executable) =>
    (records.get(path) ?? [])
      .filter((part) => field(part, 'cmd') === 'LC_RPATH')
      .map((part) => expand(field(part, 'path'), path, executable));
  for (const [path, parts] of records) {
    const label = relative(root, path);
    const executable = entry(path);
    if (capture('/usr/bin/lipo', ['-archs', path]) !== 'arm64')
      issues.push(label + ': expected arm64 only');
    const platform = parts.find(
      (part) => field(part, 'cmd') === 'LC_BUILD_VERSION',
    );
    const min = platform
      ? field(platform, 'minos')
      : field(
          parts.find(
            (part) => field(part, 'cmd') === 'LC_VERSION_MIN_MACOSX',
          ) ?? '',
          'version',
        );
    if (
      !min ||
      (platform && !/^(?:1|macos)$/i.test(field(platform, 'platform') ?? '')) ||
      version(min) > version(minimumMacOS)
    )
      issues.push(
        label +
          ': requires macOS ' +
          (min ?? 'unknown') +
          ' (approved baseline ' +
          minimumMacOS +
          ')',
      );
    for (const search of rpaths(path, executable)) {
      if (!system(search) && !isBelow(root, resolve(search)))
        issues.push(label + ': external runtime library search path');
    }
    for (const part of parts) {
      const cmd = field(part, 'cmd');
      if (
        !/^LC_(?:LOAD|LOAD_WEAK|LOAD_UPWARD|LAZY_LOAD|REEXPORT)_DYLIB$/.test(
          cmd ?? '',
        )
      )
        continue;
      const name = field(part, 'name');
      if (system(name)) continue;
      if (!name.startsWith('@')) {
        issues.push(label + ': nonrelocatable library name');
        continue;
      }
      const candidates = name.startsWith('@rpath/')
        ? [...rpaths(path, executable), ...rpaths(executable, executable)].map(
            (dir) => resolve(dir, name.slice('@rpath/'.length)),
          )
        : [expand(name, path, executable)];
      if (
        !candidates.some((candidate) => {
          if (!isAbsolute(candidate)) return false;
          if (system(candidate)) return true;
          try {
            return isBelow(root, realpathSync(candidate));
          } catch {
            return false;
          }
        })
      )
        issues.push(label + ': unresolved non-system library');
    }
  }
  if (issues.length) throw new Error(issues.join('\n'));
  return { machO: records.size, minimumMacOS };
}
