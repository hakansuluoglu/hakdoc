import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { VaultChange, VaultWatcher } from '../vault/watcher.ts';
import { isAllowedRequestHost, isSameOriginRequest } from './security.ts';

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
    // Node takes its own handlers off a socket it hands to this listener: without one, a client's
    // reset is an uncaught error that ends the process, and every refused socket must be closed here.
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== EVENTS_PATH) {
      refuse('404 Not Found');
      return;
    }
    if (!isAllowedRequestHost(req, allowedHosts) || !isSameOriginRequest(req)) {
      refuse('403 Forbidden');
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
