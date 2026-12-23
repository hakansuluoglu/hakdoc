import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { VaultChange, VaultWatcher } from '../vault/watcher.ts';
import { isAllowedHost, isSameOriginRequest } from './security.ts';

export const EVENTS_PATH = '/api/events';
const PING_INTERVAL_MS = 25_000;

export type ServerEvent =
  | { type: 'hello'; version: string }
  | ({ type: 'change' } & VaultChange);

export interface EventsHandle {
  /** Drop every connected client; they are expected to reconnect. */
  disconnectAll(): void;
  close(): void;
}

/**
 * Pushes vault changes to every connected client over a WebSocket at /api/events.
 * Clients reconnect and re-read the tree if the socket drops; no history is kept.
 */
export function attachEvents(
  server: Server,
  watcher: VaultWatcher,
  version: string,
  allowedHosts: readonly string[] = [],
): EventsHandle {
  const wss = new WebSocketServer({ noServer: true });
  const alive = new WeakSet<WebSocket>();

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname !== EVENTS_PATH) return;
    const forwardedHost = req.headers['x-forwarded-host'];
    const host = typeof forwardedHost === 'string' ? forwardedHost : req.headers.host;
    if (!isAllowedHost(host, allowedHosts) || !isSameOriginRequest(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
      ws.on('error', () => ws.terminate());
      send(ws, { type: 'hello', version });
    });
  });

  const send = (ws: WebSocket, event: ServerEvent) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };

  const onChange = (change: VaultChange) => {
    for (const ws of wss.clients) send(ws, { type: 'change', ...change });
  };
  watcher.on('change', onChange);

  // Drop connections that stopped answering pings (phone went to sleep, network changed).
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, PING_INTERVAL_MS);
  timer.unref();

  return {
    disconnectAll() {
      for (const ws of wss.clients) ws.terminate();
    },
    close() {
      clearInterval(timer);
      watcher.off('change', onChange);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
