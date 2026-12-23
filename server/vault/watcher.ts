import { EventEmitter } from 'node:events';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { isUnaddressableName } from './paths.ts';
import type { Stat } from './vault-fs.ts';

export interface VaultChange {
  event: 'create' | 'modify' | 'delete';
  path: string;
  /** Present for create and modify. */
  stat?: Stat;
  /** Client id that caused the change, when the server can attribute it. */
  origin?: string;
}

/** Folders that never produce events: VCS data, dependency trees, and our own temp files. */
const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '.DS_Store']);
const ATTRIBUTION_WINDOW_MS = 10_000;

function shouldIgnore(vaultPath: string): boolean {
  if (vaultPath === '') return false;
  const segments = vaultPath.split('/');
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) return true;
  const last = segments[segments.length - 1] ?? '';
  return last.startsWith('.') && last.endsWith('.tmp');
}

/**
 * Watches the vault folder and emits one `change` per file or folder change,
 * with vault-relative paths. Changes made through the HTTP API can be tagged
 * with the client that made them so that client can skip its own echo.
 */
export class VaultWatcher extends EventEmitter<{ change: [VaultChange]; ready: []; error: [unknown] }> {
  private watcher: FSWatcher | null = null;
  private readonly root: string;
  private readonly expected = new Map<string, { origin: string; at: number }>();

  constructor(root: string) {
    super();
    this.root = path.resolve(root);
  }

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.watcher = chokidar.watch(this.root, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: (absolute) => shouldIgnore(this.toVaultPath(absolute)),
        awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
      });
      this.watcher
        .on('add', (absolute, stats) => this.emitChange('create', absolute, stats))
        .on('addDir', (absolute, stats) => this.emitChange('create', absolute, stats))
        .on('change', (absolute, stats) => this.emitChange('modify', absolute, stats))
        .on('unlink', (absolute) => this.emitChange('delete', absolute))
        .on('unlinkDir', (absolute) => this.emitChange('delete', absolute))
        .on('error', (error) => this.emit('error', error))
        .on('ready', () => {
          this.emit('ready');
          resolve();
        });
    });
  }

  async stop(): Promise<void> {
    await this.watcher?.close();
    this.watcher = null;
  }

  /** Record that `origin` is about to change `vaultPath`, so the resulting event can be attributed. */
  expect(vaultPath: string, origin: string | undefined): void {
    if (!origin) return;
    const now = Date.now();
    this.expected.set(vaultPath, { origin, at: now });
    if (this.expected.size > 2000) {
      for (const [key, value] of this.expected) {
        if (now - value.at > ATTRIBUTION_WINDOW_MS) this.expected.delete(key);
      }
    }
  }

  private toVaultPath(absolute: string): string {
    const relative = path.relative(this.root, absolute);
    return relative.split(path.sep).join('/');
  }

  private emitChange(event: VaultChange['event'], absolute: string, stats?: import('node:fs').Stats): void {
    const vaultPath = this.toVaultPath(absolute);
    if (vaultPath === '' || vaultPath.startsWith('..')) return;
    // Here, not in `ignored`: chokidar turns backslashes into slashes before it asks that.
    if (vaultPath.split('/').some(isUnaddressableName)) return;
    const change: VaultChange = { event, path: vaultPath };
    if (stats) {
      const isDir = stats.isDirectory();
      change.stat = {
        type: isDir ? 'folder' : 'file',
        ctime: Math.round(stats.birthtimeMs > 0 ? stats.birthtimeMs : Math.min(stats.ctimeMs, stats.mtimeMs)),
        mtime: Math.round(stats.mtimeMs),
        size: isDir ? 0 : stats.size,
      };
    }
    const expected = this.findExpected(vaultPath);
    if (expected) change.origin = expected;
    this.emit('change', change);
  }

  /** A change is attributed when the path itself, or a folder containing it, was announced recently. */
  private findExpected(vaultPath: string): string | undefined {
    const now = Date.now();
    let current = vaultPath;
    for (;;) {
      const hit = this.expected.get(current);
      if (hit && now - hit.at <= ATTRIBUTION_WINDOW_MS) return hit.origin;
      const index = current.lastIndexOf('/');
      if (index === -1) return undefined;
      current = current.slice(0, index);
    }
  }
}
