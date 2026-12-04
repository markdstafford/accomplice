import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  leftovers,
  probeCommand,
  probePaths,
  protectedState,
} from './probe-host-packaging.mjs';

// Only the reviewer probe launches this worker. No application build, trust
// update, default keychain change, or search-list rewrite belongs here.
if (!process.send) throw new Error('probe worker requires an IPC parent');

process.once('message', ({ paths, tools, before }) => {
  const expected = probePaths(paths.root);
  if (
    Object.keys(expected).some((key) => expected[key] !== paths[key]) ||
    Object.values(paths).slice(1).some(existsSync)
  ) {
    throw new Error(
      'probe worker refuses pre-existing or mismatched resources',
    );
  }
  process.umask(0o077);
  const call = (name, args) => probeCommand(tools, name, args);
  const { root, keychain, image, mount } = paths;
  const secrets = ['key.pem', 'cert.pem', 'identity.p12', 'openssl.cnf'].map(
    (file) => join(root, file),
  );
  let cleaned = false;
  function cleanup(code) {
    if (cleaned) return;
    cleaned = true;
    try {
      const state = leftovers(tools, paths);
      if (state.foreignMount)
        throw new Error('refusing to detach a non-probe image');
      if (state.mountedImage) call('hdiutil', ['detach', mount]);
      else if (state.attachedImage)
        throw new Error(
          'probe image is attached without its expected mount; refusing automatic detach',
        );
      if (existsSync(mount)) rmdirSync(mount); // Never recurse into a mount.
    } catch (error) {
      console.error(error.message);
      code ||= 1;
    }
    try {
      if (existsSync(keychain)) call('security', ['delete-keychain', keychain]);
    } catch (error) {
      console.error(error.message);
      code ||= 1;
    }
    for (const file of secrets) rmSync(file, { force: true });
    process.exitCode = code;
    if (process.connected) process.disconnect();
  }
  process.on('SIGINT', () => cleanup(130));
  process.on('SIGTERM', () => cleanup(143));
  process.on('disconnect', () => cleanup(1));

  try {
    const pass = randomBytes(24).toString('hex');
    const name = 'Accomplice Probe ' + randomUUID();
    const config = join(root, 'openssl.cnf');
    const key = join(root, 'key.pem');
    const cert = join(root, 'cert.pem');
    const p12 = join(root, 'identity.p12');
    const payload = join(root, 'fixture');
    mkdirSync(mount);
    mkdirSync(payload);
    writeFileSync(join(payload, 'probe.txt'), 'Disposable signing probe\n');
    writeFileSync(
      config,
      '[req]\ndistinguished_name=dn\nx509_extensions=codesign\n[dn]\n[codesign]\nkeyUsage=digitalSignature\nextendedKeyUsage=codeSigning\n',
    );
    call('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-config',
      config,
      '-subj',
      '/CN=' + name,
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
    ]);
    call('openssl', [
      'pkcs12',
      '-export',
      '-inkey',
      key,
      '-in',
      cert,
      '-keypbe',
      'PBE-SHA1-3DES',
      '-certpbe',
      'PBE-SHA1-3DES',
      '-out',
      p12,
      '-passout',
      'pass:' + pass,
    ]);
    call('security', ['create-keychain', '-p', pass, keychain]);
    const afterCreation = protectedState(tools);
    const creationChanges = Object.keys(before).filter(
      (key) => before[key] !== afterCreation[key],
    );
    if (creationChanges.length) {
      process.send({ creationChanges });
      throw new Error(
        'Keychain creation changed protected account state; stopping the probe',
      );
    }
    call('security', ['unlock-keychain', '-p', pass, keychain]);
    call('security', [
      'import',
      p12,
      '-k',
      keychain,
      '-f',
      'pkcs12',
      '-P',
      pass,
      '-T',
      tools.codesign,
    ]);
    call('security', [
      'set-key-partition-list',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-s',
      '-k',
      pass,
      keychain,
    ]);
    for (const file of secrets) rmSync(file, { force: true });
    call('hdiutil', [
      'create',
      '-srcfolder',
      payload,
      '-format',
      'UDZO',
      image,
    ]);
    call('codesign', [
      '--sign',
      name,
      '--keychain',
      keychain,
      '--timestamp=none',
      image,
    ]);
    call('codesign', ['--verify', '--strict', image]);
    call('hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mount,
      image,
    ]);
    process.send('ready');
  } catch (error) {
    console.error(error.message);
    cleanup(1);
  }
});
