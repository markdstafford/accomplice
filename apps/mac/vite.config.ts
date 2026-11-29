import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import tauriConfig from './src-tauri/tauri.conf.json' with { type: 'json' };

const devUrl = new URL(tauriConfig.build.devUrl);

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    host: devUrl.hostname,
    port: Number(devUrl.port),
    strictPort: true,
    hmr: false,
    headers: { 'Content-Security-Policy': tauriConfig.app.security.csp },
  },
});
