import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { commit, git } from './comparison.mjs';

export function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'verify-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

export function write(root, file, content = file + '\n') {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function fixture(t) {
  const cwd = temporary(t);
  const runGit = (...args) => git(cwd, args).trim();
  runGit('init', '--quiet', '--template=');
  runGit('config', 'user.name', 'Verify fixture');
  runGit('config', 'user.email', 'fixture@example.invalid');
  const snapshot = (message, parent) => {
    runGit('add', '-A');
    const tree = runGit('write-tree');
    const sha = runGit(
      'commit-tree',
      tree,
      '-m',
      message,
      ...(parent ? ['-p', parent] : []),
    );
    runGit('update-ref', '--no-deref', 'HEAD', sha);
    return sha;
  };
  write(cwd, '.gitignore', '/.verify/\n/ignored/\n/node_modules/\n');
  write(cwd, 'tools/mac/renamed.mjs');
  write(cwd, 'tools/mac/deleted.mjs');
  write(cwd, 'plain');
  const head = snapshot('fixture root');
  return {
    cwd,
    runGit,
    head,
    snapshot,
    main: () =>
      runGit('update-ref', 'refs/remotes/origin/main', commit(cwd, 'HEAD')),
    write: (file, content) => write(cwd, file, content),
  };
}
