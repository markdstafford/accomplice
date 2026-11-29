import { execFileSync } from 'node:child_process';

if (process.platform === 'darwin') {
  execFileSync(
    '/usr/bin/clang',
    [
      '-fobjc-arc',
      '-framework',
      'Foundation',
      '-framework',
      'Security',
      'src/keychain-helper.m',
      '-o',
      'dist/keychain-helper',
    ],
    { stdio: 'inherit' },
  );
}
