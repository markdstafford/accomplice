// Run only inside an isolated rehearsal VM. The caller provides VM-only TLS
// material; this server neither changes trust nor talks to the public feed.
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const prefix = '/markdstafford/accomplice/releases';

export function asset(path, version) {
  if (!/^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version))
    throw new Error('Expected a stable candidate version');
  if (path === prefix + '/latest/download/update.json') return 'update.json';
  if (path === prefix + '/download/v' + version + '/Accomplice.dmg')
    return 'Accomplice.dmg';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, version, certificate, key] = process.argv.slice(2);
  if (process.argv.length !== 6)
    throw new Error(
      'Use: release-fixture.mjs <artifact-directory> <version> <VM-certificate> <VM-key>',
    );
  asset(prefix + '/latest/download/update.json', version);
  const files = new Map(
    ['update.json', 'Accomplice.dmg'].map((name) => {
      const file = join(dir, name);
      const info = lstatSync(file);
      if (!info.isFile()) throw new Error('Missing candidate fixture asset.');
      return [name, { file, size: info.size }];
    }),
  );
  createServer(
    { cert: readFileSync(certificate), key: readFileSync(key) },
    (request, reply) => {
      const name = asset(request.url, version);
      const entry = files.get(name);
      if (
        !entry ||
        request.headers.host !== 'github.com' ||
        request.method !== 'GET'
      ) {
        reply.writeHead(404).end();
        return;
      }
      reply.writeHead(200, {
        'Content-Length': entry.size,
        'Content-Type':
          name === 'update.json'
            ? 'application/json'
            : 'application/octet-stream',
      });
      const stream = createReadStream(entry.file);
      stream.on('error', () => reply.destroy());
      reply.on('close', () => stream.destroy());
      stream.pipe(reply);
    },
  ).listen(0, '127.0.0.1', function () {
    console.log('VM fixture listener: ' + this.address().port);
  });
}
