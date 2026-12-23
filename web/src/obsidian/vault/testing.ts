// Test support for the vault layer: an in-memory stand-in for the server that follows
// design/server-api.md closely enough to exercise the adapter and the vault without a network,
// including the failure modes a real connection has (unreachable server, lost answers, late events).
// Not imported by application code.
import { ApiError } from '../../server/api';
import type { ListedFiles, ServerApi, Stat, TreeEntry, WriteOptions } from '../../server/api';
import type { ServerEvents, VaultChangeEvent } from '../../server/events';
import type { PendingWrite, QueueStore } from './write-queue';

interface Node {
  type: 'file' | 'folder';
  data: Uint8Array;
  ctime: number;
  mtime: number;
}

type OpenInfo = { reconnected: boolean; serverVersion: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesOf(data: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data);
  return data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0));
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

function hidden(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

/** The event socket of one fake client. */
export class FakeEvents {
  connected = true;
  private readonly listeners = {
    change: new Set<(change: VaultChangeEvent) => void>(),
    open: new Set<(info: OpenInfo) => void>(),
    close: new Set<(nothing: undefined) => void>(),
  };

  on(type: 'change' | 'open' | 'close', listener: (payload: never) => void): () => void {
    const set = this.listeners[type] as Set<(payload: never) => void>;
    set.add(listener);
    return () => set.delete(listener);
  }

  emitChange(change: VaultChangeEvent): void {
    if (!this.connected) return;
    for (const listener of [...this.listeners.change]) listener(change);
  }

  /** Drops the socket: changes are no longer delivered. */
  drop(): void {
    this.connected = false;
    for (const listener of [...this.listeners.close]) listener(undefined);
  }

  /** Brings the socket back; the client is expected to resynchronise. */
  reconnect(): void {
    this.connected = true;
    for (const listener of [...this.listeners.open]) listener({ reconnected: true, serverVersion: 'test' });
  }

  asServerEvents(): ServerEvents {
    return this as unknown as ServerEvents;
  }
}

export class FakeServer {
  readonly nodes = new Map<string, Node>();
  /** When true every call fails as if the server could not be reached. */
  offline = false;
  /** The next N mutating calls are applied, but their answer never arrives. */
  loseResponses = 0;
  /**
   * When change events reach the clients relative to the answer of the call that caused them:
   * `after` (the usual case), `before` (the socket was faster), or `manual` (call `deliver()`).
   */
  echo: 'after' | 'before' | 'manual' = 'after';
  /** Whether a rename is reported as create-then-delete (macOS) or delete-then-create (Linux). */
  renameOrder: 'create-first' | 'delete-first' = 'create-first';
  /** Calls made, for assertions: `write a.md`, `stat b.md`, … */
  readonly calls: string[] = [];
  readonly sockets: FakeEvents[] = [];
  private outbox: VaultChangeEvent[] = [];
  private clock = 1_700_000_000_000;

  constructor(files: Record<string, string> = {}) {
    for (const [path, text] of Object.entries(files)) this.put(path, text);
  }

  // --- direct access, as a tool on the server machine would have --------------------------------

  /** Creates or replaces a file without telling anybody (use `external` for a change that is announced). */
  put(path: string, data: string | Uint8Array, mtime?: number): Stat {
    this.ensureFolders(parentOf(path));
    const existing = this.nodes.get(path);
    const now = this.tick();
    const node: Node = { type: 'file', data: bytesOf(data), ctime: existing?.ctime ?? now, mtime: mtime ?? now };
    this.nodes.set(path, node);
    return this.statOf(node);
  }

  text(path: string): string | null {
    const node = this.nodes.get(path);
    return node?.type === 'file' ? decoder.decode(node.data) : null;
  }

  mtime(path: string): number {
    return this.nodes.get(path)?.mtime ?? 0;
  }

  paths(): string[] {
    return [...this.nodes.keys()].sort();
  }

  /** Changes made behind the API's back; each is announced without an origin, then delivered. */
  readonly external = {
    write: (path: string, data: string | Uint8Array, mtime?: number): Stat => {
      const existed = this.nodes.has(path);
      const stat = this.put(path, data, mtime);
      this.announce({ event: existed ? 'modify' : 'create', path, stat });
      this.deliver();
      return stat;
    },
    mkdir: (path: string): void => {
      for (const created of this.ensureFolders(path)) this.announce({ event: 'create', path: created, stat: this.statOf(this.nodes.get(created)!) });
      this.deliver();
    },
    remove: (path: string): void => {
      this.removeTree(path, undefined);
      this.deliver();
    },
    rename: (from: string, to: string): void => {
      this.moveTree(from, to, undefined);
      this.deliver();
    },
  };

  /** A client of this server; each has its own id and its own event socket. */
  client(clientId: string): { api: ServerApi; events: FakeEvents } {
    const events = new FakeEvents();
    this.sockets.push(events);
    return { api: this.apiFor(clientId), events };
  }

  /** Delivers the queued change events to every connected socket. */
  deliver(): void {
    const batch = this.outbox;
    this.outbox = [];
    for (const change of batch) for (const socket of this.sockets) socket.emitChange(change);
  }

  // --- internals ----------------------------------------------------------------------------------

  private tick(): number {
    this.clock += 7;
    return this.clock;
  }

  private statOf(node: Node): Stat {
    return { type: node.type, ctime: node.ctime, mtime: node.mtime, size: node.type === 'file' ? node.data.length : 0 };
  }

  private ensureFolders(path: string): string[] {
    const created: string[] = [];
    if (path === '') return created;
    const segments = path.split('/');
    for (let i = 1; i <= segments.length; i++) {
      const folder = segments.slice(0, i).join('/');
      const node = this.nodes.get(folder);
      if (node?.type === 'file') throw new ApiError('ENOTDIR', `not a folder: ${folder}`, 409);
      if (!node) {
        const now = this.tick();
        this.nodes.set(folder, { type: 'folder', data: new Uint8Array(), ctime: now, mtime: now });
        created.push(folder);
      }
    }
    return created;
  }

  private announce(change: VaultChangeEvent): void {
    this.outbox.push(change);
  }

  private removeTree(path: string, origin: string | undefined): void {
    const doomed = [...this.nodes.keys()].filter((key) => key === path || key.startsWith(path + '/'));
    for (const key of doomed.sort((a, b) => a.length - b.length)) {
      this.nodes.delete(key);
      this.announce({ event: 'delete', path: key, ...(origin ? { origin } : {}) });
    }
  }

  private moveTree(from: string, to: string, origin: string | undefined): void {
    this.ensureFolders(parentOf(to));
    const moving = [...this.nodes.keys()].filter((key) => key === from || key.startsWith(from + '/')).sort((a, b) => a.length - b.length);
    const creates: VaultChangeEvent[] = [];
    const deletes: VaultChangeEvent[] = [];
    for (const key of moving) {
      const node = this.nodes.get(key)!;
      const target = to + key.slice(from.length);
      this.nodes.delete(key);
      this.nodes.set(target, node);
      creates.push({ event: 'create', path: target, stat: this.statOf(node), ...(origin ? { origin } : {}) });
      deletes.push({ event: 'delete', path: key, ...(origin ? { origin } : {}) });
    }
    for (const change of this.renameOrder === 'create-first' ? [...creates, ...deletes] : [...deletes, ...creates]) this.announce(change);
  }

  private apiFor(clientId: string): ServerApi {
    const server = this;
    const guard = (call: string): void => {
      server.calls.push(call);
      if (server.offline) throw new ApiError('EOFFLINE', 'server unreachable: fake', 0);
    };
    /** Runs a mutating call; delivers its events around the answer and may lose the answer. */
    const mutate = async <T>(call: string, apply: () => T): Promise<T> => {
      guard(call);
      await Promise.resolve();
      const result = apply();
      if (server.echo === 'before') server.deliver();
      if (server.loseResponses > 0) {
        server.loseResponses--;
        if (server.echo === 'after') queueMicrotask(() => server.deliver());
        throw new ApiError('EOFFLINE', 'server unreachable: answer lost', 0);
      }
      if (server.echo === 'after') setTimeout(() => server.deliver(), 0);
      return result;
    };
    const query = async <T>(call: string, run: () => T): Promise<T> => {
      guard(call);
      await Promise.resolve();
      return run();
    };
    const requireNode = (path: string): Node => {
      const node = server.nodes.get(path);
      if (!node) throw new ApiError('ENOENT', `no such file or folder: ${path}`, 404);
      return node;
    };
    const writeFile = (path: string, data: string | ArrayBuffer | Uint8Array, options: WriteOptions, append: boolean): Stat => {
      const existing = server.nodes.get(path);
      if (existing?.type === 'folder') throw new ApiError('EISDIR', `is a folder: ${path}`, 409);
      if (!append && options.ifMtime !== undefined && (existing?.mtime ?? 0) !== options.ifMtime) {
        throw new ApiError('ECONFLICT', `file changed since it was read: ${path}`, 409, { stat: existing ? server.statOf(existing) : null });
      }
      for (const created of server.ensureFolders(parentOf(path))) {
        server.announce({ event: 'create', path: created, stat: server.statOf(server.nodes.get(created)!), origin: clientId });
      }
      const now = server.tick();
      const bytes = bytesOf(data);
      const next = append && existing ? new Uint8Array([...existing.data, ...bytes]) : bytes;
      const node: Node = { type: 'file', data: next, ctime: existing?.ctime ?? options.ctime ?? now, mtime: options.mtime ?? now };
      server.nodes.set(path, node);
      const stat = server.statOf(node);
      server.announce({ event: existing ? 'modify' : 'create', path, stat, origin: clientId });
      return stat;
    };

    const api = {
      clientId,
      fileUrl: (path: string) => `/api/fs/file?path=${encodeURIComponent(path)}`,
      eventsUrl: () => 'ws://fake/api/events',
      health: () => query('health', () => ({ ok: true, name: 'hakdoc', version: 'test', vault: '/fake', vaultName: 'Fake', appId: '0123456789abcdef' })),
      tree: () =>
        query('tree', (): TreeEntry[] =>
          [...server.nodes.entries()]
            .filter(([path]) => !hidden(path))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([path, node]) => ({ path, ...server.statOf(node) })),
        ),
      list: (path: string) =>
        query(`list ${path}`, (): ListedFiles => {
          if (path !== '' && requireNode(path).type !== 'folder') throw new ApiError('ENOTDIR', `not a folder: ${path}`, 409);
          const out: ListedFiles = { files: [], folders: [] };
          for (const [key, node] of server.nodes) {
            if (parentOf(key) !== path) continue;
            (node.type === 'file' ? out.files : out.folders).push(key);
          }
          out.files.sort();
          out.folders.sort();
          return out;
        }),
      stat: (path: string) =>
        query(`stat ${path}`, (): Stat | null => {
          if (path === '') return { type: 'folder', ctime: 1, mtime: 1, size: 0 };
          const node = server.nodes.get(path);
          return node ? server.statOf(node) : null;
        }),
      readBinary: (path: string) =>
        query(`read ${path}`, () => {
          const node = requireNode(path);
          if (node.type !== 'file') throw new ApiError('EISDIR', `is a folder: ${path}`, 409);
          return { data: node.data.slice().buffer as ArrayBuffer, mtime: node.mtime, ctime: node.ctime, size: node.data.length };
        }),
      readText: async (path: string) => {
        const result = await api.readBinary(path);
        return { ...result, data: decoder.decode(result.data) };
      },
      readMany: (paths: string[]) =>
        query('read-many', () => {
          const out: Record<string, { data: string; mtime: number; size: number } | null> = {};
          for (const path of paths) {
            const node = server.nodes.get(path);
            // Like the real endpoint, the text keeps a byte-order mark.
            out[path] = node?.type === 'file' ? { data: new TextDecoder('utf-8', { ignoreBOM: true }).decode(node.data), mtime: node.mtime, size: node.data.length } : null;
          }
          return out;
        }),
      write: (path: string, data: string | ArrayBuffer | Uint8Array, options: WriteOptions = {}) =>
        mutate(`write ${path}`, () => writeFile(path, data, options, false)),
      append: (path: string, data: string | ArrayBuffer | Uint8Array, options: WriteOptions = {}) =>
        mutate(`append ${path}`, () => writeFile(path, data, options, true)),
      mkdir: (path: string) =>
        mutate(`mkdir ${path}`, () => {
          for (const created of server.ensureFolders(path)) {
            server.announce({ event: 'create', path: created, stat: server.statOf(server.nodes.get(created)!), origin: clientId });
          }
          return server.statOf(server.nodes.get(path)!);
        }),
      rename: (from: string, to: string) =>
        mutate(`rename ${from} -> ${to}`, () => {
          requireNode(from);
          if (server.nodes.has(to) && from.toLowerCase() !== to.toLowerCase()) throw new ApiError('EEXIST', `already exists: ${to}`, 409);
          server.moveTree(from, to, clientId);
          return server.statOf(server.nodes.get(to)!);
        }),
      copy: (from: string, to: string) =>
        mutate(`copy ${from} -> ${to}`, () => {
          requireNode(from);
          if (server.nodes.has(to)) throw new ApiError('EEXIST', `already exists: ${to}`, 409);
          server.ensureFolders(parentOf(to));
          const sources = [...server.nodes.keys()].filter((key) => key === from || key.startsWith(from + '/')).sort((a, b) => a.length - b.length);
          for (const key of sources) {
            const node = server.nodes.get(key)!;
            const target = to + key.slice(from.length);
            const now = server.tick();
            const copy: Node = { type: node.type, data: node.data.slice(), ctime: now, mtime: node.type === 'file' ? node.mtime : now };
            server.nodes.set(target, copy);
            server.announce({ event: 'create', path: target, stat: server.statOf(copy), origin: clientId });
          }
          return server.statOf(server.nodes.get(to)!);
        }),
      remove: (path: string) =>
        mutate(`remove ${path}`, () => {
          if (requireNode(path).type !== 'file') throw new ApiError('EISDIR', `is a folder: ${path}`, 409);
          server.removeTree(path, clientId);
        }),
      rmdir: (path: string, recursive: boolean) =>
        mutate(`rmdir ${path}`, () => {
          if (requireNode(path).type !== 'folder') throw new ApiError('ENOTDIR', `not a folder: ${path}`, 409);
          const hasChildren = [...server.nodes.keys()].some((key) => key.startsWith(path + '/'));
          if (hasChildren && !recursive) throw new ApiError('ENOTEMPTY', `folder is not empty: ${path}`, 409);
          server.removeTree(path, clientId);
        }),
      trash: (path: string) =>
        mutate(`trash ${path}`, () => {
          requireNode(path);
          const name = path.slice(path.lastIndexOf('/') + 1);
          const dot = name.lastIndexOf('.');
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const ext = dot > 0 ? name.slice(dot) : '';
          let candidate = name;
          for (let n = 2; server.nodes.has(`.trash/${candidate}`); n++) candidate = `${stem} ${n}${ext}`;
          server.moveTree(path, `.trash/${candidate}`, clientId);
          return `.trash/${candidate}`;
        }),
    };
    return api as unknown as ServerApi;
  }
}

/** An in-memory `QueueStore`; hand the same instance to a second adapter to simulate a page reload. */
export class MemoryQueueStore implements QueueStore {
  readonly rows = new Map<string, PendingWrite>();

  async load(): Promise<PendingWrite[]> {
    return [...this.rows.values()].map((row) => structuredClone(row));
  }

  async get(path: string): Promise<PendingWrite | undefined> {
    const row = this.rows.get(path);
    return row ? structuredClone(row) : undefined;
  }

  async put(entry: PendingWrite): Promise<void> {
    this.rows.set(entry.path, structuredClone(entry));
  }

  async deleteIf(path: string, owner: string, rev: number): Promise<boolean> {
    const row = this.rows.get(path);
    if (!row || row.owner !== owner || row.rev !== rev) return false;
    this.rows.delete(path);
    return true;
  }

  close(): void {}
}

/** Lets pending promise callbacks and zero-delay timers run. */
export async function settle(rounds: number = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}
