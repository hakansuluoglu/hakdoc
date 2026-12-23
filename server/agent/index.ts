import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import type { AgentEvent } from '../../shared/agent/protocol.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import type { VaultWatcher } from '../vault/watcher.ts';
import type { AgentRuntimeOptions } from './config.ts';
import { AgentError, agentErrorHandler } from './errors.ts';
import { handleQuick } from './quick.ts';
import { AgentService } from './service.ts';

export { AgentService } from './service.ts';
export { agentOptionsFromEnv, SecretValue, type AgentRuntimeOptions } from './config.ts';
export type { ModelBackend } from './backend.ts';

const PING_INTERVAL_MS = 15_000;
/** A client that reads slower than the session writes is cut off and resumes by sequence number. */
const MAX_STREAM_BACKLOG_BYTES = 8 * 1024 * 1024;

export interface AgentHandle {
  /** Mount under `/api/agent`, behind the API guard. */
  router: Router;
  service: AgentService;
  /** Stops running turns and ends open event streams; call before closing the HTTP server. */
  close(): Promise<void>;
}

type Handler = (req: Request, res: Response) => Promise<void>;

function route(service: AgentService, handler: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    // Storage is set up and interrupted turns are closed before any request is answered.
    service.ready.then(() => handler(req, res)).catch(next);
  };
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value === '') throw new AgentError('EINVAL', `missing ${name}`);
  return value;
}

/**
 * The built-in agent's HTTP API (design/agent.md section 9): status and settings, sessions, turns,
 * changes, the resumable event stream and quick actions.
 */
export function createAgent(options: { dataDir: string; vault: VaultFs; watcher: VaultWatcher; agent?: AgentRuntimeOptions }): AgentHandle {
  const service = new AgentService(options);
  const router = express.Router();
  const json = express.json({ limit: '2mb' });
  const handle = (handler: Handler) => route(service, handler);

  router.get('/status', handle(async (_req, res) => {
    res.json(service.config.status());
  }));

  router.post('/status/verify', handle(async (_req, res) => {
    res.json(await service.verify());
  }));

  router.get('/settings', handle(async (_req, res) => {
    res.json(service.config.storedSettings);
  }));

  router.put('/settings', json, handle(async (req, res) => {
    res.json(await service.config.update(req.body));
  }));

  router.get('/sessions', handle(async (_req, res) => {
    res.json({ sessions: service.listSessions() });
  }));

  router.post('/sessions', json, handle(async (req, res) => {
    res.json({ session: await service.createSession(req.body) });
  }));

  router.get('/sessions/:id', handle(async (req, res) => {
    res.json(await service.getSession(param(req, 'id')));
  }));

  router.patch('/sessions/:id', json, handle(async (req, res) => {
    res.json({ session: await service.patchSession(param(req, 'id'), req.body) });
  }));

  router.delete('/sessions/:id', handle(async (req, res) => {
    await service.deleteSession(param(req, 'id'));
    res.json({ ok: true });
  }));

  router.post('/sessions/:id/turns', json, handle(async (req, res) => {
    res.status(202).json(await service.startTurn(param(req, 'id'), req.body));
  }));

  router.post('/sessions/:id/turns/:turnId/cancel', handle(async (req, res) => {
    service.cancelTurn(param(req, 'id'), param(req, 'turnId'));
    res.json({ ok: true });
  }));

  router.post('/turns/:turnId/undo', json, handle(async (req, res) => {
    res.json(await service.undoTurn(param(req, 'turnId'), req.body));
  }));

  router.get('/changes/:id', handle(async (req, res) => {
    res.json(await service.getChange(param(req, 'id')));
  }));

  router.post('/changes/:id/decision', json, handle(async (req, res) => {
    res.json(await service.decide(param(req, 'id'), req.body));
  }));

  router.post('/changes/:id/undo', json, handle(async (req, res) => {
    res.json(await service.undoChange(param(req, 'id'), req.body));
  }));

  router.post('/quick', json, handle(async (req, res) => {
    await handleQuick(service, options.vault, req, res);
  }));

  // The session's event log as server-sent events: stored events after the given sequence number
  // first, then live ones. A client that was away reconnects with the last number it saw.
  router.get('/sessions/:id/events', handle(async (req, res) => {
    const session = await service.store.load(param(req, 'id'));
    if (service.isClosing) throw new AgentError('EAGENT_STORAGE', 'the server is shutting down');
    const header = req.headers['last-event-id'];
    const fromHeader = typeof header === 'string' && /^\d{1,15}$/.test(header) ? Number(header) : undefined;
    const fromQuery = typeof req.query.after === 'string' && /^\d{1,15}$/.test(req.query.after) ? Number(req.query.after) : 0;
    const after = fromHeader ?? fromQuery;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    let ended = false;
    let unsubscribe = (): void => undefined;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearInterval(ping);
      unsubscribe();
      unregister();
      session.streamClosers.delete(end);
      // When the server ends the stream (shutdown, slow reader) the connection goes with it: a
      // client that is not reading would otherwise hold up `server.close`.
      res.end(() => req.socket.destroy());
    };
    const send = (event: AgentEvent): void => {
      if (ended) return;
      res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (res.writableLength > MAX_STREAM_BACKLOG_BYTES) end();
    };
    const ping = setInterval(() => {
      if (!ended) res.write(': ping\n\n');
    }, PING_INTERVAL_MS);
    ping.unref();
    // A write to a connection that just went away must not surface as an unhandled error.
    res.on('error', () => end());
    const unregister = service.onClose(() => end());
    session.streamClosers.add(end);
    unsubscribe = service.store.subscribe(session, after, send);
    // The replay itself can overrun a slow client; then the subscription must not outlive it.
    if (ended) unsubscribe();
    req.on('close', end);
  }));

  router.use(agentErrorHandler);

  return { router, service, close: () => service.close() };
}
