import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  mountedImage,
  nodeInApp,
  signCode,
  signingIdentity,
  verifyApp,
} from './package.mjs';
import { run } from './native-payload.mjs';

const self = fileURLToPath(import.meta.url);
const guard = fileURLToPath(new URL('./smoke-no-network.mjs', import.meta.url));
const entitlements = new URL('./node.entitlements.plist', import.meta.url);
const smokeSecret = Buffer.alloc(32, 31).toString('base64url');
// Fixture code is run by the bundled Node, but never shipped in the image.
async function bootInFixture(service, home) {
  const { boot } = await import(
    pathToFileURL(join(service, 'app/dist/boot.js'))
  );
  const { MemorySecretStore, LOCAL_ACCESS_ITEM } = await import(
    pathToFileURL(
      createRequire(join(service, 'app/package.json')).resolve(
        '@accomplice/store',
      ),
    )
  );
  const secrets = new MemorySecretStore();
  await secrets.set(LOCAL_ACCESS_ITEM, smokeSecret);
  process.exitCode = await boot('standard', { accountHome: home, secrets });
}

async function nativeProbe(service, databasePath) {
  const appRequire = createRequire(join(service, 'app/package.json'));
  const db = new (appRequire('better-sqlite3'))(databasePath, {
    readonly: true,
  });
  try {
    const storeRequire = createRequire(appRequire.resolve('@accomplice/store'));
    const vec = storeRequire('sqlite-vec');
    vec.load(db);
    if (
      !db.prepare('SELECT vec_version() AS version').get()?.version ||
      !db.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get()
        ?.count
    )
      throw new Error('SQLite, sqlite-vec, or migration check failed');
  } finally {
    db.close();
  }
  const embedRequire = createRequire(
    appRequire.resolve('@accomplice/embeddings'),
  );
  const { getLlama, LlamaLogLevel } = await import(
    pathToFileURL(embedRequire.resolve('node-llama-cpp'))
  );
  const llama = await getLlama({
    gpu: 'metal',
    build: 'never',
    skipDownload: true,
    logLevel: LlamaLogLevel.disabled,
    progressLogs: false,
  });
  try {
    if (llama.gpu !== 'metal')
      throw new Error('Bundled Metal backend unavailable');
  } finally {
    await llama.dispose();
  }
}

async function availablePort() {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return server.address().port;
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}

function verifyNodeExceptions(node, temp, service, database, env) {
  const signing = signingIdentity();
  if (signing.name === '-') return; // the disposable CI identity is the signed lane
  const jit = [
    '--allow-natives-syntax',
    '--trace-opt',
    '--eval',
    'function accompliceJitProbe(n) { return n + 1; } ' +
      '%PrepareFunctionForOptimization(accompliceJitProbe); ' +
      'accompliceJitProbe(1); accompliceJitProbe(2); ' +
      '%OptimizeFunctionOnNextCall(accompliceJitProbe); ' +
      'if (accompliceJitProbe(3) !== 4) process.exit(1);',
  ];
  const native = [
    '--no-global-search-paths',
    '--import',
    guard,
    self,
    'native',
    service,
    database,
  ];
  const options = { cwd: temp, env, stdio: 'ignore', timeout: 30_000 };
  const jitOptions = {
    ...options,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
  };
  const compiled = (result) =>
    result.status === 0 &&
    /completed compiling [^\n]*<JSFunction accompliceJitProbe /.test(
      result.stdout ?? '',
    );
  if (!compiled(spawnSync(node, jit, jitOptions)))
    throw new Error('Signed Node did not execute its JIT probe');
  // Without System Integrity Protection, macOS does not enforce either limit,
  // so removing an entitlement proves nothing. GitHub's Mac runners disable it.
  const sip = spawnSync('/usr/bin/csrutil', ['status'], { encoding: 'utf8' });
  if (/Integrity Protection status: disabled/.test(sip.stdout ?? '')) {
    console.log(
      'Skipped the entitlement-removal checks: System Integrity Protection is disabled on this Mac.',
    );
    return;
  }
  // Positive native loading already ran with both entitlements. Change
  // exactly one entitlement in a copy signed by the same identity.
  for (const [key, probe] of [
    ['allow-jit', jit],
    ['disable-library-validation', native],
  ]) {
    const variant = join(temp, 'node-without-' + key);
    const plist = variant + '.plist';
    cpSync(node, variant);
    const xml = readFileSync(entitlements, 'utf8');
    const restricted = xml.replace(
      new RegExp(
        '<key>com[.]apple[.]security[.]cs[.]' + key + '</key>\\s*<true/>',
      ),
      '',
    );
    if (xml === restricted)
      throw new Error('Could not construct entitlement test');
    writeFileSync(plist, restricted);
    signCode(signing, variant, 'com.accomplice.service.node', plist);
    const jitVariant = key === 'allow-jit';
    const negative = spawnSync(
      variant,
      probe,
      jitVariant ? jitOptions : options,
    );
    if (
      negative.error ||
      (jitVariant ? compiled(negative) : negative.status === 0)
    )
      throw new Error(
        'Node-only entitlement has not been shown necessary: ' + key,
      );
  }
  console.log(
    'Verified the Node JIT and native-loader entitlement boundaries.',
  );
}

async function smoke(image) {
  const temp = mkdtempSync(join(tmpdir(), 'accomplice-smoke-'));
  const app = join(temp, 'Relocated App.app');
  const node = join(app, nodeInApp);
  const service = join(app, 'Contents/Resources/service');
  const home = join(temp, 'account-' + randomBytes(6).toString('hex'));
  const data = join(temp, 'data');
  let first;
  let firstExit;
  let second;
  let secondExit;
  let diagnostics = '';
  try {
    mountedImage(image, (mounted) => {
      verifyApp(mounted);
      cpSync(mounted, app, { recursive: true, verbatimSymlinks: true });
    });
    const port = await availablePort();
    const env = {
      HOME: home,
      PATH: '/nonexistent',
      TMPDIR: temp,
      ACCOMPLICE_PORT: String(port),
      ACCOMPLICE_SECRET_STORE: 'memory',
      ACCOMPLICE_DATA_DIR: data,
    };
    const origin = 'http://127.0.0.1:' + port;
    function start(env) {
      const child = spawn(
        node,
        [
          '--no-global-search-paths',
          '--import',
          guard,
          self,
          'boot',
          service,
          home,
        ],
        {
          cwd: temp,
          env,
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
      // Keep the tail of what the service said, to show if it never starts.
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        diagnostics = (diagnostics + chunk).slice(-4000);
      });
      const exit = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => resolve(code));
      });
      return [child, exit];
    }
    function probe(secret) {
      return fetch(origin + '/health', {
        headers: { authorization: 'Bearer ' + secret },
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      });
    }
    [first, firstExit] = start(env);
    let ready = false;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (first.exitCode !== null)
        throw new Error(
          'Packaged service exited before readiness: ' +
            first.exitCode +
            (diagnostics ? '\n' + diagnostics : ''),
        );
      const result = await probe(smokeSecret).catch(() => null);
      if (result?.status === 200) {
        const health = await result.json();
        ready = health.status === 'ready' && health.database === 'ok';
        if (ready) break;
      }
      await delay(100);
    }
    if (!ready || (await probe('wrong-token')).status !== 401)
      throw new Error(
        'Authenticated core readiness (or bearer rejection) not verified',
      );
    run(
      node,
      [
        '--no-global-search-paths',
        '--import',
        guard,
        self,
        'native',
        service,
        join(data, 'accomplice.sqlite'),
      ],
      { cwd: temp, env, stdio: 'ignore', timeout: 30_000 },
    );
    verifyNodeExceptions(
      node,
      temp,
      service,
      join(data, 'accomplice.sqlite'),
      env,
    );
    [second, secondExit] = start({
      ...env,
      ACCOMPLICE_DATA_DIR: join(temp, 'other-data'),
      ACCOMPLICE_PORT: String(await availablePort()),
    });
    const exit = await Promise.race([
      secondExit,
      delay(5000, null, { ref: false }),
    ]);
    if (exit !== 2 || (await probe(smokeSecret)).status !== 200)
      throw new Error(
        'Canonical account lock did not reject the second bundled process',
      );
    if (
      readFileSync(join(data, 'service.log'), 'utf8').includes(
        'sqlite-vec-unavailable',
      )
    )
      throw new Error('Packaged writer could not load sqlite-vec');
    first.kill('SIGTERM');
    if (
      (await Promise.race([firstExit, delay(10_000, null, { ref: false })])) !==
      0
    )
      throw new Error('Packaged service did not shut down cleanly');
    console.log(
      'Packaged Node served authenticated health and loaded Metal and sqlite-vec in isolation.',
    );
  } finally {
    for (const child of [first, second])
      if (child?.exitCode === null) child.kill('SIGKILL');
    await Promise.allSettled([firstExit, secondExit]);
    rmSync(temp, { recursive: true, force: true });
  }
}

const [mode, path, value] = process.argv.slice(2);
if (mode === 'boot') await bootInFixture(path, value);
else if (mode === 'native') await nativeProbe(path, value);
else if (mode === 'image') await smoke(path);
else throw new Error('Expected a packaged image');
