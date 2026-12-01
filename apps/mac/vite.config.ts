import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import tauriConfig from './src-tauri/tauri.conf.json' with { type: 'json' };

const devUrl = new URL(tauriConfig.build.devUrl);

export default defineConfig(({ command, isPreview }) => ({
  define: {
    'import.meta.env.ACCOMPLICE_MAC_DEV': JSON.stringify(
      command === 'serve' &&
        !isPreview &&
        process.env.ACCOMPLICE_MAC_DEV === '1',
    ),
  },
  build: { assetsInlineLimit: 0 },
  publicDir: fileURLToPath(
    new URL('../../packages/ui/public/', import.meta.url),
  ),
  plugins: [tailwindcss()],
  server: {
    host: devUrl.hostname,
    port: Number(devUrl.port),
    strictPort: true,
    hmr: false,
    headers: { 'Content-Security-Policy': tauriConfig.app.security.csp },
  },
}));
