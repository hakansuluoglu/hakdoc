import { loadConfig } from './config.ts';
import { createHakdocServer } from './app.ts';

const config = loadConfig();
const hakdoc = createHakdocServer(config);

const { port } = await hakdoc.listen();
console.log(`hakdoc ${config.version} listening on http://${config.host}:${port} (vault: ${config.vaultDir})`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void hakdoc.close().then(() => process.exit(0));
    // Open WebSockets and keep-alive connections must not hold the process forever.
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
