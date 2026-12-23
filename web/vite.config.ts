import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error A build script without typings: modulepreload tags and the service worker's precache list.
import { hakdocShell } from '../tools/vite/shell-plugin.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPort = Number(process.env.HAKDOC_PORT ?? 14296);

export default defineConfig({
  root: here,
  publicDir: path.join(here, 'public'),
  plugins: [hakdocShell()],
  resolve: {
    // Keep in sync with "paths" in web/tsconfig.json.
    alias: {
      '@obsidian': path.join(here, 'src/obsidian'),
      '@shared': path.resolve(here, '../shared'),
      // The package's browser entry decodes entities through `document`, which the metadata index
      // worker does not have. The plain entry is a lookup table and works everywhere.
      'decode-named-character-reference': path.resolve(here, '../node_modules/decode-named-character-reference/index.js'),
    },
  },
  build: {
    outDir: path.resolve(here, '../dist/web'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        // The icon drawings are large and rarely change: keep them out of the entry chunk so they
        // are cached separately. `getIcon` stays synchronous because the chunk is a static import.
        manualChunks(id) {
          if (id.endsWith('/icons/lucide-data.ts')) return 'lucide-icons';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 14297,
    proxy: {
      '/api': { target: `http://127.0.0.1:${serverPort}`, ws: true },
    },
  },
});
