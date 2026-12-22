// Rehearsal only: shows the real interface for a running rehearsal in a browser.
//   node tools/reingestion/show-app.mjs <rehearsal profile folder>
// It talks only to that rehearsal's service. The Mac app cannot: it always uses
// the account's launch agent and Keychain, which a real profile may be using.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { rehearsalOf } from './service.mjs';

const [profile] = process.argv.slice(2);
const rehearsal = profile && rehearsalOf(profile);
if (!rehearsal) {
  console.error(
    'Usage: node tools/reingestion/show-app.mjs <rehearsal profile folder>',
  );
  process.exit(1);
}
const mac = createRequire(
  new URL('../../apps/mac/package.json', import.meta.url),
);
const { createServer } = await import(mac.resolve('vite'));
const { default: tailwindcss } = await import(mac.resolve('@tailwindcss/vite'));
const repo = fileURLToPath(new URL('../../', import.meta.url));
const target = `http://127.0.0.1:${rehearsal.port}`;
const proxy = {
  target,
  changeOrigin: true,
  configure: (server) =>
    server.on('proxyReq', (request) => {
      request.removeHeader('origin');
      request.setHeader('authorization', 'Bearer ' + rehearsal.bearer);
    }),
};
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('./app/', import.meta.url)),
  publicDir: repo + 'packages/ui/public/',
  cacheDir: fileURLToPath(
    new URL('../../node_modules/.vite-reingestion/', import.meta.url),
  ),
  plugins: [tailwindcss()],
  resolve: {
    alias: ['react', 'react-dom'].map((name) => ({
      find: new RegExp(`^${name}(/.*)?$`),
      replacement: mac
        .resolve(name + '/package.json')
        .replace('/package.json', '$1'),
    })),
  },
  server: {
    host: '127.0.0.1',
    port: 0,
    hmr: false,
    fs: { allow: [repo] },
    proxy: { '/v1': proxy, '/health': proxy },
  },
});
await server.listen();
console.log(
  'Open ' + server.resolvedUrls.local[0] + '\nPress Control-C to stop it.',
);
