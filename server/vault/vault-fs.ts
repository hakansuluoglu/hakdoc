import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { PathResolver, VaultError, baseName, isHiddenPath, isUnaddressableName, parentOf } from './paths.ts';

export interface Stat {
  type: 'file' | 'folder';
  ctime: number;
  mtime: number;
  size: number;
}

export interface TreeEntry extends Stat {
  path: string;
}

export interface ListedFiles {
  files: string[];
  folders: string[];
}

export interface WriteOptions {
  ctime?: number;
  mtime?: number;
  /** Reject with ECONFLICT unless the file's current mtime equals this value (0 = must not exist). */
  ifMtime?: number;
}

export const TRASH_DIR = '.trash';
const READ_MANY_MAX_BYTES = 64 * 1024 * 1024;

export function toStat(stats: import('node:fs').Stats): Stat {
  const isDir = stats.isDirectory();
  return {
    type: isDir ? 'folder' : 'file',
    // birthtime is not reliable on every Linux filesystem; fall back to the earliest known time.
    ctime: Math.round(stats.birthtimeMs > 0 ? stats.birthtimeMs : Math.min(stats.ctimeMs, stats.mtimeMs)),
    mtime: Math.round(stats.mtimeMs),
    size: isDir ? 0 : stats.size,
  };
}

function translate(error: unknown, vaultPath: string): never {
  if (error instanceof VaultError) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  switch (code) {
    case 'ENOENT':
      throw new VaultError('ENOENT', `no such file or folder: ${vaultPath}`);
    case 'EEXIST':
      throw new VaultError('EEXIST', `already exists: ${vaultPath}`);
    case 'EISDIR':
      throw new VaultError('EISDIR', `is a folder: ${vaultPath}`);
    case 'ENOTDIR':
      throw new VaultError('ENOTDIR', `not a folder: ${vaultPath}`);
    case 'ENOTEMPTY':
      throw new VaultError('ENOTEMPTY', `folder is not empty: ${vaultPath}`);
    case 'EACCES':
    case 'EPERM':
      throw new VaultError('EACCES', `permission denied: ${vaultPath}`);
    default:
      throw error;
  }
}

/** All vault file access goes through this class; every path is confined to the vault root. */
export class VaultFs {
  readonly resolver: PathResolver;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(root: string, options: { followSymlinks?: boolean } = {}) {
    this.resolver = new PathResolver(root, options);
  }

  get rootDir(): string {
    return this.resolver.rootDir;
  }

  async stat(input: unknown): Promise<Stat | null> {
    const { absolute } = await this.resolver.resolve(input);
    try {
      return toStat(await fs.stat(absolute));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw error;
    }
  }

  /** Direct children, hidden entries included (adapter semantics). Paths are vault-relative. */
  async list(input: unknown): Promise<ListedFiles> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    const result: ListedFiles = { files: [], folders: [] };
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      translate(error, vaultPath);
    }
    for (const entry of entries) {
      if (isUnaddressableName(entry.name)) continue;
      const childPath = vaultPath ? `${vaultPath}/${entry.name}` : entry.name;
      const kind = await this.kindOf(entry, path.join(absolute, entry.name));
      if (kind === 'folder') result.folders.push(childPath);
      else if (kind === 'file') result.files.push(childPath);
    }
    result.files.sort();
    result.folders.sort();
    return result;
  }

  /** Every visible (non-dot) file and folder in the vault, parents before children. */
  async tree(): Promise<TreeEntry[]> {
    const out: TreeEntry[] = [];
    // Real paths of the folders being walked, root first: a symlink back to one of them is a cycle.
    const ancestors = new Set<string>();
    // Real paths already walked through a symlink. Each is walked that way once: with links between
    // many folders, refusing only cycles would still walk every chain of distinct folders.
    const linkedWalked = new Set<string>();
    const walk = async (vaultPath: string, absolute: string, real: string): Promise<void> => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(absolute, { withFileTypes: true });
      } catch {
        return; // Unreadable folders are skipped rather than failing the whole listing.
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || isUnaddressableName(entry.name)) continue;
        const childPath = vaultPath ? `${vaultPath}/${entry.name}` : entry.name;
        const childAbsolute = path.join(absolute, entry.name);
        let stats: import('node:fs').Stats;
        try {
          stats = await fs.stat(childAbsolute);
        } catch {
          continue; // Broken symlink or a file removed mid-walk.
        }
        if (entry.isSymbolicLink()) {
          try {
            await this.resolver.resolve(childPath);
          } catch {
            continue; // Symlink pointing outside the vault.
          }
        }
        if (!stats.isDirectory() && !stats.isFile()) continue;
        out.push({ path: childPath, ...toStat(stats) });
        if (!stats.isDirectory()) continue;
        let childReal = path.join(real, entry.name);
        if (entry.isSymbolicLink()) {
          try {
            childReal = await fs.realpath(childAbsolute);
          } catch {
            continue;
          }
          // Listed, but not walked into: it leads back to a folder this walk is already inside, or
          // to one an earlier link already showed.
          if (ancestors.has(childReal) || linkedWalked.has(childReal)) continue;
          linkedWalked.add(childReal);
        }
        ancestors.add(childReal);
        await walk(childPath, childAbsolute, childReal);
        ancestors.delete(childReal);
      }
    };
    const rootReal = await fs.realpath(this.rootDir).catch(() => this.rootDir);
    ancestors.add(rootReal);
    await walk('', this.rootDir, rootReal);
    return out;
  }

  async read(input: unknown): Promise<Buffer> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    try {
      return await fs.readFile(absolute);
    } catch (error) {
      translate(error, vaultPath);
    }
  }

  /** UTF-8 text of several files in one round trip; missing or oversized files come back as null. */
  async readMany(inputs: unknown[]): Promise<Record<string, { data: string; mtime: number; size: number } | null>> {
    const out: Record<string, { data: string; mtime: number; size: number } | null> = {};
    let budget = READ_MANY_MAX_BYTES;
    for (const input of inputs) {
      const { vaultPath, absolute } = await this.resolver.resolve(input);
      try {
        const stats = await fs.stat(absolute);
        if (!stats.isFile() || stats.size > budget) {
          out[vaultPath] = null;
          continue;
        }
        budget -= stats.size;
        // Without a byte-order mark, like the browser's TextDecoder on the single-file route, so both
        // routes hand the parser the same text and positions agree.
        const text = await fs.readFile(absolute, 'utf8');
        out[vaultPath] = {
          data: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text,
          mtime: Math.round(stats.mtimeMs),
          size: stats.size,
        };
      } catch {
        out[vaultPath] = null;
      }
    }
    return out;
  }

  /** Atomic write (temp file + rename). Parent folders are created as needed. */
  async write(input: unknown, data: Buffer | string, options: WriteOptions = {}): Promise<Stat> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    if (vaultPath === '') throw new VaultError('EISDIR', 'cannot write to the vault root');
    // The precondition and the write are one step per path: of two conditional writes that arrive
    // together, exactly one may win.
    return this.exclusive(absolute, async () => {
      await this.checkPrecondition(vaultPath, absolute, options.ifMtime);
      const dir = path.dirname(absolute);
      const temp = path.join(dir, `.${path.basename(absolute)}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await fs.mkdir(dir, { recursive: true });
        const existing = await fs.stat(absolute).catch(() => null);
        if (existing?.isDirectory()) throw new VaultError('EISDIR', `is a folder: ${vaultPath}`);
        await fs.writeFile(temp, data);
        if (existing) await fs.chmod(temp, existing.mode).catch(() => undefined);
        await fs.rename(temp, absolute);
        return toStat(await this.stampMtime(absolute, existing, options.mtime));
      } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        translate(error, vaultPath);
      }
    });
  }

  async append(input: unknown, data: Buffer | string, options: WriteOptions = {}): Promise<Stat> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    if (vaultPath === '') throw new VaultError('EISDIR', 'cannot write to the vault root');
    return this.exclusive(absolute, async () => {
      // With `ifMtime`, a retry after a lost answer is refused instead of appending twice.
      await this.checkPrecondition(vaultPath, absolute, options.ifMtime);
      try {
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        const existing = await fs.stat(absolute).catch(() => null);
        await fs.appendFile(absolute, data);
        return toStat(await this.stampMtime(absolute, existing, options.mtime));
      } catch (error) {
        translate(error, vaultPath);
      }
    });
  }

  /**
   * Sets the requested modification time, or makes sure the time moved forward. Clients detect
   * changes by comparing `mtime`; two writes inside one clock tick would otherwise look like none.
   */
  private async stampMtime(
    absolute: string,
    previous: import('node:fs').Stats | null,
    requested: number | undefined,
  ): Promise<import('node:fs').Stats> {
    if (requested !== undefined) {
      const mtime = new Date(requested);
      await fs.utimes(absolute, mtime, mtime);
      return fs.stat(absolute);
    }
    const written = await fs.stat(absolute);
    if (previous && Math.round(written.mtimeMs) <= Math.round(previous.mtimeMs)) {
      const mtime = new Date(Math.round(previous.mtimeMs) + 1);
      await fs.utimes(absolute, mtime, mtime);
      return fs.stat(absolute);
    }
    return written;
  }

  /** Runs `task` after every earlier task on the same file has finished. */
  private exclusive<T>(absolute: string, task: () => Promise<T>): Promise<T> {
    // Lower-cased so two spellings of one file on a case-insensitive disk share a queue.
    const key = absolute.toLowerCase();
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, settled);
    void settled.then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return run;
  }

  async mkdir(input: unknown): Promise<Stat> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    try {
      await fs.mkdir(absolute, { recursive: true });
      return toStat(await fs.stat(absolute));
    } catch (error) {
      translate(error, vaultPath);
    }
  }

  /** Move a file or folder. Fails with EEXIST rather than overwriting. */
  async rename(fromInput: unknown, toInput: unknown): Promise<Stat> {
    const from = await this.resolver.resolve(fromInput);
    const to = await this.resolver.resolve(toInput);
    if (from.vaultPath === '' || to.vaultPath === '') throw new VaultError('EINVAL', 'cannot move the vault root');
    if (to.vaultPath === from.vaultPath) return (await this.requireStat(from.vaultPath, from.absolute));
    if (to.vaultPath.startsWith(from.vaultPath + '/')) {
      throw new VaultError('EINVAL', 'cannot move a folder into itself');
    }
    await this.requireStat(from.vaultPath, from.absolute);
    const existing = await fs.lstat(to.absolute).catch(() => null);
    if (existing) {
      // A case-only rename on a case-insensitive filesystem finds the source itself under the new
      // name, and is allowed. On a case-sensitive one the other spelling can be a different note.
      const caseOnly = from.vaultPath.toLowerCase() === to.vaultPath.toLowerCase();
      const source = caseOnly ? await fs.lstat(from.absolute).catch(() => null) : null;
      if (!source || source.dev !== existing.dev || source.ino !== existing.ino) {
        throw new VaultError('EEXIST', `already exists: ${to.vaultPath}`);
      }
    }
    try {
      await fs.mkdir(path.dirname(to.absolute), { recursive: true });
      await fs.rename(from.absolute, to.absolute);
      return toStat(await fs.stat(to.absolute));
    } catch (error) {
      translate(error, from.vaultPath);
    }
  }

  async copy(fromInput: unknown, toInput: unknown): Promise<Stat> {
    const from = await this.resolver.resolve(fromInput);
    const to = await this.resolver.resolve(toInput);
    if (to.vaultPath === '') throw new VaultError('EINVAL', 'cannot overwrite the vault root');
    await this.requireStat(from.vaultPath, from.absolute);
    if (await fs.lstat(to.absolute).catch(() => null)) {
      throw new VaultError('EEXIST', `already exists: ${to.vaultPath}`);
    }
    try {
      await fs.mkdir(path.dirname(to.absolute), { recursive: true });
      await fs.cp(from.absolute, to.absolute, { recursive: true, errorOnExist: true, force: false });
      return toStat(await fs.stat(to.absolute));
    } catch (error) {
      translate(error, from.vaultPath);
    }
  }

  /** Delete a single file permanently. */
  async remove(input: unknown): Promise<void> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    if (vaultPath === '') throw new VaultError('EINVAL', 'cannot delete the vault root');
    try {
      const stats = await fs.lstat(absolute);
      if (stats.isDirectory()) throw new VaultError('EISDIR', `is a folder: ${vaultPath}`);
      await fs.unlink(absolute);
    } catch (error) {
      translate(error, vaultPath);
    }
  }

  async rmdir(input: unknown, recursive: boolean): Promise<void> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    if (vaultPath === '') throw new VaultError('EINVAL', 'cannot delete the vault root');
    try {
      const stats = await fs.lstat(absolute);
      if (!stats.isDirectory()) throw new VaultError('ENOTDIR', `not a folder: ${vaultPath}`);
      if (recursive) await fs.rm(absolute, { recursive: true });
      else await fs.rmdir(absolute);
    } catch (error) {
      translate(error, vaultPath);
    }
  }

  /** Move a file or folder into the vault's `.trash/`, keeping it recoverable. Returns its new path. */
  async trash(input: unknown): Promise<string> {
    const { vaultPath, absolute } = await this.resolver.resolve(input);
    if (vaultPath === '') throw new VaultError('EINVAL', 'cannot delete the vault root');
    if (vaultPath === TRASH_DIR || vaultPath.startsWith(TRASH_DIR + '/')) {
      throw new VaultError('EINVAL', 'already in the trash');
    }
    await this.requireStat(vaultPath, absolute);
    // Resolved like any client path: a `.trash` symlink that leads out of the vault is refused.
    const { absolute: trashAbsolute } = await this.resolver.resolve(TRASH_DIR);
    await fs.mkdir(trashAbsolute, { recursive: true });
    const name = baseName(vaultPath);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let candidate = name;
    for (let n = 2; await fs.lstat(path.join(trashAbsolute, candidate)).catch(() => null); n++) {
      candidate = `${stem} ${n}${ext}`;
    }
    try {
      await fs.rename(absolute, path.join(trashAbsolute, candidate));
    } catch (error) {
      translate(error, vaultPath);
    }
    return `${TRASH_DIR}/${candidate}`;
  }

  private async requireStat(vaultPath: string, absolute: string): Promise<Stat> {
    try {
      return toStat(await fs.stat(absolute));
    } catch (error) {
      translate(error, vaultPath);
    }
  }

  private async checkPrecondition(vaultPath: string, absolute: string, ifMtime: number | undefined): Promise<void> {
    if (ifMtime === undefined) return;
    const current = await fs.stat(absolute).catch(() => null);
    const currentMtime = current ? Math.round(current.mtimeMs) : 0;
    if (currentMtime !== ifMtime) {
      throw new VaultError('ECONFLICT', `file changed since it was read: ${vaultPath}`, {
        stat: current ? toStat(current) : null,
      });
    }
  }

  private async kindOf(entry: import('node:fs').Dirent, absolute: string): Promise<'file' | 'folder' | null> {
    if (entry.isDirectory()) return 'folder';
    if (entry.isFile()) return 'file';
    if (entry.isSymbolicLink()) {
      const stats = await fs.stat(absolute).catch(() => null);
      if (stats?.isDirectory()) return 'folder';
      if (stats?.isFile()) return 'file';
    }
    return null;
  }
}

export { isHiddenPath, parentOf };
