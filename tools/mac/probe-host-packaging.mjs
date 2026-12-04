import { fork, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(
  new URL('./probe-packaging-worker.mjs', import.meta.url),
);

export const macTools = {
  security: '/usr/bin/security',
  openssl: '/usr/bin/openssl',
  codesign: '/usr/bin/codesign',
  hdiutil: '/usr/bin/hdiutil',
  plutil: '/usr/bin/plutil',
};

export function probePaths(root) {
  return {
    root,
    keychain: join(root, 'probe.keychain-db'),
    image: join(root, 'probe.dmg'),
    mount: join(root, 'mount'),
  };
}

export function probeCommand(
  tools,
  name,
  args,
  { input, noTrustSettings = false } = {},
) {
  const res = spawnSync(tools[name], args, {
    encoding: 'utf8',
    input,
    timeout: 45_000,
  });
  if (res.error) throw res.error;
  const expectedEmpty =
    noTrustSettings &&
    /no trust settings (?:were found|found)/i.test(res.stderr);
  if (res.stderr && !expectedEmpty) process.stderr.write(res.stderr);
  if (res.status !== 0 && !expectedEmpty)
    throw new Error(
      name + ' ' + args[0] + ' failed: ' + (res.signal ?? res.status),
    );
  return expectedEmpty ? 'no trust settings' : res.stdout;
}

export function protectedState(tools) {
  const state = {};
  for (const call of [
    ['login-keychain', '-d', 'user'],
    ['default-keychain', '-d', 'user'],
    ['list-keychains', '-d', 'user'],
    ['dump-trust-settings'],
    ['dump-trust-settings', '-d'],
    ['dump-trust-settings', '-s'],
  ]) {
    const value = probeCommand(tools, 'security', call, {
      noTrustSettings: call[0] === 'dump-trust-settings',
    });
    state[call.join(' ')] = createHash('sha256').update(value).digest('hex');
  }
  return state;
}

export function leftovers(tools, { keychain, image, mount }) {
  const plist = probeCommand(tools, 'hdiutil', ['info', '-plist']);
  const records = JSON.parse(
    probeCommand(
      tools,
      'plutil',
      ['-extract', 'images', 'json', '-o', '-', '-'],
      { input: plist },
    ),
  );
  const owner = records.find((record) =>
    record['system-entities']?.some(
      (entity) => entity['mount-point'] === mount,
    ),
  );
  return {
    keychain: existsSync(keychain),
    attachedImage: records.some((record) => record['image-path'] === image),
    mountedImage: owner?.['image-path'] === image,
    foreignMount: Boolean(owner && owner['image-path'] !== image),
  };
}

const changes = (before, after) =>
  Object.keys(before).filter((key) => before[key] !== after[key]);

// Review-only. No fixture outcome enables a verification or signing route.
export async function probe(scratch, tools = macTools) {
  const paths = probePaths(
    mkdtempSync(join(realpathSync(scratch), 'accomplice-signing-probe-')),
  );
  console.log('Probe-owned paths: ' + JSON.stringify(paths));
  const before = protectedState(tools);
  const child = fork(worker, [], {
    detached: true,
    execArgv: [],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  let live;
  let creationChanges;
  let sent;
  let inspectionError;
  function kill(signal) {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    sent = signal;
  }
  const interrupt = () => kill('SIGINT');
  const terminate = () => kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);

  const closed = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => resolve({ error: error.message }));
  });
  const timeout = setTimeout(() => kill('SIGKILL'), 180_000);
  child.on('message', (message) => {
    if (message?.creationChanges) creationChanges = message.creationChanges;
    if (message !== 'ready') return;
    try {
      live = {
        stateChanges: changes(before, protectedState(tools)),
        ...leftovers(tools, paths),
      };
      const exactOwnedResources =
        live.keychain && live.mountedImage && !live.foreignMount;
      kill(
        exactOwnedResources && !live.stateChanges.length
          ? 'SIGKILL'
          : 'SIGTERM',
      );
    } catch (error) {
      inspectionError = error.message;
      kill('SIGTERM');
    }
  });
  child.send({ paths, tools, before });
  let workerResult;
  try {
    workerResult = await closed;
  } finally {
    clearTimeout(timeout);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
  // Do not tear down or start a second worker before recording this evidence.
  const remaining = leftovers(tools, paths);
  return {
    paths,
    creationChanges,
    live,
    sent,
    worker: workerResult,
    inspectionError,
    after: {
      stateChanges: changes(before, protectedState(tools)),
      ...remaining,
    },
  };
}

export function passed(result) {
  return (
    result.sent === 'SIGKILL' &&
    result.worker.signal === 'SIGKILL' &&
    result.live?.keychain === true &&
    result.live.mountedImage === true &&
    !result.live.foreignMount &&
    !result.live.stateChanges.length &&
    !result.inspectionError &&
    !result.after.keychain &&
    !result.after.attachedImage &&
    !result.after.mountedImage &&
    !result.after.foreignMount &&
    !result.after.stateChanges.length
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [ack, scratch, ...rest] = process.argv.slice(2);
    if (
      process.platform !== 'darwin' ||
      process.arch !== 'arm64' ||
      ack !== '--disposable-account' ||
      !isAbsolute(scratch ?? '') ||
      rest.length
    ) {
      throw new Error(
        'requires a prepared disposable arm64 Mac account: node tools/mac/probe-host-packaging.mjs --disposable-account /absolute/private/scratch',
      );
    }
    const result = await probe(scratch);
    console.log(JSON.stringify(result, null, 2));
    if (!passed(result)) process.exitCode = 1;
  } catch (error) {
    console.error('Host packaging probe: ' + error.message);
    process.exitCode = 1;
  }
}
