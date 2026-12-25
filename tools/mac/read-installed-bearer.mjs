import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  helperInApp,
  helperIdentifier,
  validGeneration,
} from './keychain-helper.mjs';

export function bearerReply(reply) {
  if (reply.error || reply.signal)
    throw new Error('Installed Keychain unavailable.');
  if (reply.status === 3 && reply.stdout.length === 0) return undefined;
  if (reply.status === 4)
    throw new Error('Invalid installed local access password.');
  if (reply.status !== 0) throw new Error('Installed Keychain unavailable.');
  const value = reply.stdout.toString('latin1');
  if (
    !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value) ||
    value.length !== 43
  )
    throw new Error('Invalid installed local access password.');
  return value;
}

// The script is outside the bundle. Resolve its helper at the installed
// location, never from an environment variable or executable search path.
export function readInstalledBearer(
  app = '/Applications/Accomplice.app',
  spawn = spawnSync,
) {
  try {
    const root = realpathSync(app);
    if (root !== app) throw new Error('untrusted_app');
    const helper = join(root, helperInApp);
    if (realpathSync(helper) !== helper || !lstatSync(helper).isFile())
      throw new Error('untrusted_helper');
    const deadline = performance.now() + 4000;
    function run(program, args, maxBuffer, stdio) {
      const timeout = Math.floor(deadline - performance.now());
      if (timeout < 1) throw new Error('deadline');
      return spawn(program, args, {
        env: {},
        maxBuffer,
        timeout,
        killSignal: 'SIGKILL',
        stdio,
      });
    }
    const codesign = '/usr/bin/codesign';
    const description = run(codesign, ['-d', '--verbose=2', helper], 8192, [
      'ignore',
      'ignore',
      'pipe',
    ]);
    const identifier = /^Identifier=(.*)$/m.exec(
      description.stderr?.toString('utf8'),
    )?.[1];
    const generation = identifier?.slice(helperIdentifier('').length);
    if (
      description.status !== 0 ||
      !generation ||
      !validGeneration(generation) ||
      identifier !== helperIdentifier(generation)
    )
      throw new Error('invalid_identifier');
    const verified = run(
      codesign,
      [
        '--verify',
        '--strict',
        '-R',
        '=identifier "' + identifier + '"',
        helper,
      ],
      8192,
      'ignore',
    );
    if (verified.status !== 0) throw new Error('invalid_signature');
    return bearerReply(
      run(helper, ['read-local-bearer'], 44, ['ignore', 'pipe', 'ignore']),
    );
  } catch (error) {
    if (error.message === 'Invalid installed local access password.')
      throw error;
    throw new Error('Installed Keychain unavailable.');
  }
}
