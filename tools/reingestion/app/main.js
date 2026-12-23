// The real Mac interface in a browser tab. Only the native shell is replaced.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../../../apps/mac/src/index.ts';
import '../../../apps/mac/src/styles.css';

const refuse = () => Promise.reject(new Error('Not available in a rehearsal'));
const native = {
  backgroundStatus: async () => 'development',
  connectionInfo: async () => ({
    baseUrl: location.origin,
    // The page's own server adds the real one. This only has the right shape.
    secret: 'A'.repeat(43),
  }),
  startService: refuse,
  openSource: refuse,
  openSlackSetup: refuse,
  updateShortcutHints: async () => {},
  listen: async () => () => {},
};
// A browser gives an empty reply a body stream, and the Mac transport gives
// none. The client reads a stream as a broken reply and reports a failed save.
async function request(...args) {
  const reply = await globalThis.fetch(...args);
  return reply.status === 204
    ? new Response(null, { status: 204, headers: reply.headers })
    : reply;
}
createRoot(document.getElementById('root')).render(
  createElement(App, { fetch: request, native }),
);
