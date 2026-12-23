import { createServer, type Server } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express, { type Express } from 'express';
import type { ServerConfig } from './config.ts';
import { VaultFs } from './vault/vault-fs.ts';
import { VaultWatcher } from './vault/watcher.ts';
import { apiErrorHandler, fsRoutes } from './http/fs-routes.ts';
import { apiGuard, hostGuard } from './http/security.ts';
import { attachEvents, type EventsHandle } from './http/events.ts';
import { requestProxyRoutes } from './http/request-proxy.ts';
import { vaultAppId } from './http/identity.ts';
import { SecretStore, secretRoutes } from './http/secrets.ts';
import { compressedStatic } from './http/static-compress.ts';
import { createAgent, type AgentHandle } from './agent/index.ts';
import { createMcp, MCP_PATH } from './mcp/index.ts';

export interface HakdocServer {
  config: ServerConfig;
  app: Express;
  server: Server;
  vault: VaultFs;
  watcher: VaultWatcher;
  events: EventsHandle;
  /** The built-in agent (design/agent.md): sessions, the tool loop and the change gate. */
  agent: AgentHandle;
  /** Extra API routers can be mounted here before `listen` (agent, settings…). */
  api: express.Router;
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
}

export function createHakdocServer(config: ServerConfig): HakdocServer {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);

  const vault = new VaultFs(config.vaultDir, { followSymlinks: config.followSymlinks });
  const watcher = new VaultWatcher(config.vaultDir);

  const api = express.Router();
  api.use(hostGuard(config.allowedHosts ?? []));
  api.use(apiGuard);
  const appId = vaultAppId(config.dataDir, config.vaultDir);
  const vaultName = config.vaultName ?? path.basename(config.vaultDir);
  api.get('/health', (_req, res) => {
    res.json({ ok: true, name: 'hakdoc', version: config.version, vault: vaultName, vaultName, appId });
  });
  api.use('/secrets', secretRoutes(new SecretStore(config.dataDir)));
  api.use('/fs', fsRoutes(vault, watcher));
  api.use('/request', requestProxyRoutes({ allowHosts: config.proxyAllowHosts }));
  const agent = createAgent({ dataDir: config.dataDir, vault, watcher, agent: config.agent });
  const mcp = createMcp({
    mcp: config.mcp ?? { enabled: true, writes: true },
    dataDir: config.dataDir,
    version: config.version,
    allowedHosts: config.allowedHosts ?? [],
    agent: agent.service,
  });
  api.use('/agent/mcp', mcp.info);
  api.use('/agent', agent.router);
  app.use('/api', api);
  // The MCP endpoint for the owner's own agents. Outside `/api` (an MCP client cannot send the API's
  // client header) and before the web client's catch-all route; it has its own guards and token.
  app.all(MCP_PATH, mcp.handler);
  app.get(/^\/\.well-known\/(oauth-|openid-configuration)/, mcp.wellKnown);
  // Mounted after `api` so routers added later still come before the 404 and error handlers.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'ENOENT', message: 'unknown API route' } });
  });
  app.use('/api', apiErrorHandler);

  // Built web client. Hashed assets are immutable; the shell and service worker must revalidate.
  if (fs.existsSync(config.webDir)) {
    const setHeaders = (res: express.Response, filePath: string): void => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    };
    // Scripts and styles compressed (br/gzip) for clients that accept it; the rest falls through.
    app.use(compressedStatic(config.webDir, { setHeaders }));
    app.use(express.static(config.webDir, { setHeaders }));
    // Any other path is the app itself. Not under /assets/: a hashed file that is gone must be a
    // 404, not a page, or a client still running an older build would be handed HTML as a script.
    app.get(/^\/(?!api\/|assets\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.webDir, 'index.html'));
    });
  }

  const server = createServer(app);
  const events = attachEvents(server, watcher, config.version, config.allowedHosts ?? []);

  return {
    config,
    app,
    server,
    vault,
    watcher,
    events,
    agent,
    api,
    async listen() {
      await watcher.start();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, resolve);
      });
      const address = server.address();
      return { port: typeof address === 'object' && address ? address.port : config.port };
    },
    async close() {
      // First: open event streams would keep `server.close` waiting for ever.
      await mcp.close().catch(() => undefined);
      await agent.close();
      events.close();
      await watcher.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
