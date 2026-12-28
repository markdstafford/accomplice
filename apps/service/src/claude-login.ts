/**
 * Runs Claude's own sign-in for one folder in a process of its own. If the
 * service goes away, this one lives just long enough to end the sign-in.
 */
import { spawn } from 'node:child_process';
import {
  checkInstallation,
  claudeLaunch,
  installedBoundary,
  type Launch,
} from './claude-inspect.js';
import { fixtureHomebrewCandidate } from './claude-installation.js';

/** The pipe that `ClaudeFolders` watches, after stdio and the IPC channel. */
const runningFd = 4;
const patienceMs = 500;

/** Resolves only after the sign-in has ended. */
function login(launch: Launch): Promise<boolean> {
  const { executable, cwd, env, signal } = launch;
  launch.assertCurrent();
  return new Promise((resolve) => {
    // Its output can hold an address with a code, so nothing reads it.
    const child = spawn(executable, ['auth', 'login', '--claudeai'], {
      cwd,
      env,
      stdio: ['ignore', 'ignore', 'ignore', runningFd],
    });
    let kill: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      child.kill();
      kill = setTimeout(() => child.kill('SIGKILL'), patienceMs);
    };
    const finish = (signedIn: boolean) => {
      signal.removeEventListener('abort', end);
      clearTimeout(kill);
      resolve(signedIn);
    };
    child.once('error', () => finish(false));
    child.once('exit', (code) => finish(code === 0 && !signal.aborted));
    if (signal.aborted) end();
    else signal.addEventListener('abort', end, { once: true });
  });
}

if (process.argv[2] === '--private-claude-login' && process.send) {
  const stop = new AbortController();
  process.once('disconnect', () => stop.abort());
  const late = setTimeout(
    () => stop.abort(),
    Math.max(0, Number(process.argv[3]) - Date.now()),
  );
  let signedIn = false;
  try {
    const context = claudeLaunch(
      process.env.HOME!,
      process.env.CLAUDE_CONFIG_DIR!,
      process.cwd(),
      stop.signal,
    );
    const installation = await checkInstallation(
      context,
      installedBoundary,
      fixtureHomebrewCandidate(process.argv[4]),
    );
    if (installation.kind === 'ready')
      signedIn = await login(installation.launch);
  } catch {
    // The parent hears that no one signed in.
  }
  clearTimeout(late);
  if (process.connected)
    process.send!({ signedIn }, () => {
      if (process.connected) process.disconnect?.();
    });
}
