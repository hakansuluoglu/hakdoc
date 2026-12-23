import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPort = Number(process.env.HAKDOC_PORT ?? 14296);

export default defineConfig({
  root: here,
  publicDir: path.join(here, 'public'),
  resolve: {
    // Keep in sync with "paths" in web/tsconfig.json.
    alias: { '@obsidian': path.join(here, 'src/obsidian'), '@shared': path.resolve(here, '../shared') },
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
