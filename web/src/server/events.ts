import type { Stat } from './api';

export interface VaultChangeEvent {
  event: 'create' | 'modify' | 'delete';
  path: string;
  stat?: Stat;
  /** Client id of the tab whose API call caused the change, when the server knows it. */
  origin?: string;
}

type Listener<T> = (payload: T) => void;

interface EventMap {
  change: VaultChangeEvent;
  /** Connected (again). After a reconnect, changes may have been missed: re-read the tree. */
  open: { reconnected: boolean; serverVersion: string };
  close: undefined;
}

const MIN_DELAY_MS = 500;
const MAX_DELAY_MS = 15_000;

/**
 * Live change feed from the server (WebSocket at /api/events) that reconnects
 * on its own with backoff. The server keeps no history, so `open` with
 * `reconnected: true` is the signal to resynchronise.
 */
export class ServerEvents {
  private socket: WebSocket | null = null;
  private stopped = true;
  private attempts = 0;
  private everConnected = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners: { [K in keyof EventMap]: Set<Listener<EventMap[K]>> } = {
    change: new Set(),
    open: new Set(),
    close: new Set(),
  };

  constructor(private readonly url: string) {}

  get connected(): boolean {
    return this.socket?.readyState === 1;
  }

  on<K extends keyof EventMap>(type: K, listener: Listener<EventMap[K]>): () => void {
    this.listeners[type].add(listener);
    return () => this.listeners[type].delete(listener);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.socket?.close();
    this.socket = null;
  }

  /** Reconnect right away (for example when the page becomes visible again). */
  nudge(): void {
    if (this.stopped || this.connected) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onmessage = (message) => {
      let parsed: { type?: string } & Record<string, unknown>;
      try {
        parsed = JSON.parse(String(message.data));
      } catch {
        return;
      }
      if (parsed.type === 'hello') {
        this.attempts = 0;
        const reconnected = this.everConnected;
        this.everConnected = true;
        this.emit('open', { reconnected, serverVersion: String(parsed.version ?? '') });
      } else if (parsed.type === 'change') {
        const { type: _type, ...change } = parsed;
        this.emit('change', change as unknown as VaultChangeEvent);
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.emit('close', undefined);
      this.scheduleReconnect();
    };
    socket.onerror = () => socket.close();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;
    const delay = Math.min(MAX_DELAY_MS, MIN_DELAY_MS * 2 ** this.attempts) * (0.75 + Math.random() * 0.5);
    this.attempts++;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private emit<K extends keyof EventMap>(type: K, payload: EventMap[K]): void {
    for (const listener of [...this.listeners[type]]) {
      try {
        listener(payload);
      } catch (error) {
        console.error('[hakdoc] event listener failed', error);
      }
    }
  }
}
