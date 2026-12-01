import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss()],
  server: { host: '127.0.0.1', port: 4179, strictPort: true },
  build: {
    outDir: 'dist/lab',
    // Even small files must remain separate, same-origin assets under the Mac CSP.
    assetsInlineLimit: 0,
  },
});
