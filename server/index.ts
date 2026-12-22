import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadConfig } from './config.ts';

const config = loadConfig();
const app = express();
app.disable('x-powered-by');

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, name: 'hakdoc', version: config.version, vault: path.basename(config.vaultDir) });
});

// Built web client. Hashed assets are immutable; the shell and service worker must revalidate.
if (fs.existsSync(config.webDir)) {
  app.use(
    express.static(config.webDir, {
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.webDir, 'index.html'));
  });
}

const server = createServer(app);
server.listen(config.port, config.host, () => {
  console.log(`hakdoc ${config.version} listening on http://${config.host}:${config.port} (vault: ${config.vaultDir})`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

export const serverEntry = fileURLToPath(import.meta.url);
