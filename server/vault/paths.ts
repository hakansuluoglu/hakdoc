import path from 'node:path';
import fs from 'node:fs/promises';

export type VaultErrorCode =
  | 'EINVAL'
  | 'ENOENT'
  | 'EEXIST'
  | 'EISDIR'
  | 'ENOTDIR'
  | 'ENOTEMPTY'
  | 'EACCES'
  | 'ECONFLICT'
  | 'ETOOBIG';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly details?: unknown;

  constructor(code: VaultErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Normalise a client-supplied vault path: forward slashes, no leading or trailing
 * slash, no empty, `.` or `..` segments. The vault root is the empty string.
 * Unicode is left untouched so names round-trip exactly as they are on disk.
 */
export function normalizeVaultPath(input: unknown): string {
  if (typeof input !== 'string') throw new VaultError('EINVAL', 'path must be a string');
  if (input.includes('\0')) throw new VaultError('EINVAL', 'path contains a NUL byte');
  const segments = input.replace(/\\/g, '/').split('/').filter((segment) => segment !== '');
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new VaultError('EINVAL', `path segment "${segment}" is not allowed`);
    }
  }
  return segments.join('/');
}

export function parentOf(vaultPath: string): string {
  const index = vaultPath.lastIndexOf('/');
  return index === -1 ? '' : vaultPath.slice(0, index);
}

export function baseName(vaultPath: string): string {
  const index = vaultPath.lastIndexOf('/');
  return index === -1 ? vaultPath : vaultPath.slice(index + 1);
}

/**
 * A name clients cannot address: they read a backslash as a separator, so `Projects\Plan.md` would
 * stand for `Projects/Plan.md`. Such entries are left out of listings and change events.
 */
export function isUnaddressableName(name: string): boolean {
  return name.includes('\\');
}

/** True when any segment starts with a dot (config folder, trash, VCS folders…). */
export function isHiddenPath(vaultPath: string): boolean {
  return vaultPath.split('/').some((segment) => segment.startsWith('.'));
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

export class PathResolver {
  private readonly root: string;
  private realRoot: string | null = null;
  private readonly followSymlinks: boolean;

  constructor(root: string, options: { followSymlinks?: boolean } = {}) {
    this.root = path.resolve(root);
    this.followSymlinks = options.followSymlinks ?? false;
  }

  get rootDir(): string {
    return this.root;
  }

  /** Absolute path for a normalised vault path, without touching the disk. */
  absolute(vaultPath: string): string {
    const absolute = vaultPath === '' ? this.root : path.join(this.root, ...vaultPath.split('/'));
    if (!isInside(this.root, absolute)) throw new VaultError('EACCES', 'path escapes the vault');
    return absolute;
  }

  /**
   * Absolute path for a client-supplied path, verified to stay inside the vault
   * even through symlinks. The deepest existing ancestor is resolved, so this
   * works for paths that are about to be created.
   */
  async resolve(input: unknown): Promise<{ vaultPath: string; absolute: string }> {
    // Refused, not rewritten: on Linux and macOS a backslash is part of a file name, so turning it
    // into a separator would aim the call at another file.
    if (typeof input === 'string' && input.includes('\\')) {
      throw new VaultError('EINVAL', 'path must use forward slashes; "\\" is not allowed');
    }
    const vaultPath = normalizeVaultPath(input);
    const absolute = this.absolute(vaultPath);
    if (!this.followSymlinks) {
      this.realRoot ??= await fs.realpath(this.root);
      const real = await realpathOfDeepestExisting(absolute);
      if (real === null) throw new VaultError('EACCES', 'path goes through a symlink whose target does not exist');
      if (!isInside(this.realRoot, real)) {
        throw new VaultError('EACCES', 'path resolves outside the vault');
      }
    }
    return { vaultPath, absolute };
  }
}

/** Null when a component is a dangling symlink: writing through it would create its target, wherever that is. */
async function realpathOfDeepestExisting(absolute: string): Promise<string | null> {
  let current = absolute;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') {
        throw error;
      }
      if ((await fs.lstat(current).catch(() => null))?.isSymbolicLink()) return null;
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}
