import fs from 'node:fs/promises';
import path from 'node:path';
import { isHiddenPath, normalizeVaultPath, VaultError } from '../../vault/paths.ts';
import type { VaultFs } from '../../vault/vault-fs.ts';
import { ToolFailure } from '../errors.ts';

/** Extensions the agent may create or overwrite. */
export const WRITE_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'canvas', 'base', 'txt', 'csv']);
/** Extensions the agent may read as text. */
export const READ_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'markdown', 'txt', 'canvas', 'base', 'csv', 'json', 'yaml', 'yml']);
export const MAX_FILE_BYTES = 1024 * 1024;

const FORBIDDEN_NAME_CHARS = /[*"\\/<>:|?\u0000-\u001f\u007f]/;
const MAX_SEGMENT_BYTES = 255;

export type PathPurpose =
  /** A text file to read. */
  | 'read'
  /** A file to create or overwrite. */
  | 'write'
  /** A folder to list or search in; the empty string is the vault root. */
  | 'folder'
  /** An existing file or folder to move, or a note to look up: only visibility is checked. */
  | 'any';

export function extensionOf(vaultPath: string): string {
  const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function isInsideFolder(vaultPath: string, folder: string): boolean {
  return vaultPath === folder || vaultPath.startsWith(folder + '/');
}

/**
 * The path rules of design/agent.md section 7.1. Every path a tool takes from the model and every
 * path a tool hands back goes through here, so hidden and excluded notes do not exist for the agent.
 */
export class AgentPaths {
  private readonly vault: VaultFs;
  private readonly excludedFolders: () => readonly string[];
  private realRoot: string | null = null;

  constructor(vault: VaultFs, excludedFolders: () => readonly string[]) {
    this.vault = vault;
    this.excludedFolders = excludedFolders;
  }

  /** Rules that need no disk access: not hidden, not inside an excluded folder. */
  isLexicallyVisible(vaultPath: string): boolean {
    if (vaultPath === '') return true;
    if (isHiddenPath(vaultPath)) return false;
    return !this.excludedFolders().some((folder) => isInsideFolder(vaultPath, folder));
  }

  /**
   * Whether an existing path is visible to the agent, following symlinks. A link inside the vault
   * that points into a dot-folder or an excluded folder would pass the lexical rules, so the place
   * it really leads to is checked as well.
   */
  async isVisible(vaultPath: string): Promise<boolean> {
    if (!this.isLexicallyVisible(vaultPath)) return false;
    try {
      await this.checkRealLocation(vaultPath);
      return true;
    } catch {
      return false;
    }
  }

  /** Keeps the visible ones of `items`, in order. */
  async filterVisible<T>(items: readonly T[], pathOf: (item: T) => string): Promise<T[]> {
    const out: T[] = [];
    for (const item of items) {
      if (await this.isVisible(pathOf(item))) out.push(item);
    }
    return out;
  }

  /**
   * Validate a path argument and return it normalised. Throws a `ToolFailure` whose message names
   * the rule that was broken.
   */
  async resolve(input: unknown, purpose: PathPurpose, argument = 'path'): Promise<string> {
    if (typeof input !== 'string') throw new ToolFailure(`${argument} must be a string.`);
    // Checked on the text as given: normalising would turn "/etc/x.md" and "a\b.md" into legal paths.
    if (input.includes('\\') || input.includes(':')) {
      throw new ToolFailure(`${argument} must be a vault-relative path with forward slashes; "\\" and ":" are not allowed.`);
    }
    if (input.startsWith('/') || input.startsWith('~')) {
      throw new ToolFailure(`${argument} must be relative to the vault, not an absolute path.`);
    }
    let vaultPath: string;
    try {
      vaultPath = normalizeVaultPath(input);
    } catch (error) {
      const reason = error instanceof VaultError ? error.message : 'invalid path';
      throw new ToolFailure(`${argument} is not a valid vault path (${reason}).`);
    }
    if (vaultPath === '') {
      if (purpose === 'folder') return '';
      throw new ToolFailure(`${argument} must name a file, not the vault root.`);
    }
    if (isHiddenPath(vaultPath)) {
      throw new ToolFailure(`${argument} is not accessible: folders and files whose name starts with "." are hidden from the agent.`);
    }
    if (!this.isLexicallyVisible(vaultPath)) {
      throw new ToolFailure(`${argument} is not accessible: it is inside a folder the user excluded from the agent.`);
    }
    if (purpose === 'write') this.checkWritableName(vaultPath, argument);
    if (purpose === 'read' && !READ_EXTENSIONS.has(extensionOf(vaultPath))) {
      throw new ToolFailure(`${argument} is not a text file the agent can read (allowed: ${[...READ_EXTENSIONS].join(', ')}).`);
    }
    try {
      await this.checkRealLocation(vaultPath);
    } catch (error) {
      if (error instanceof ToolFailure) throw new ToolFailure(`${argument} ${error.message}`);
      throw error;
    }
    return vaultPath;
  }

  /** Name rules for a file the agent creates or moves to (rule 6). */
  checkWritableName(vaultPath: string, argument = 'path', options: { anyExtension?: boolean } = {}): void {
    for (const segment of vaultPath.split('/')) {
      if (FORBIDDEN_NAME_CHARS.test(segment)) {
        throw new ToolFailure(`${argument} has a character that file names cannot contain (* " \\ / < > : | ? or a control character).`);
      }
      if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES) {
        throw new ToolFailure(`${argument} has a name longer than ${MAX_SEGMENT_BYTES} bytes.`);
      }
      if (segment.trim() === '') throw new ToolFailure(`${argument} has an empty name.`);
    }
    if (!options.anyExtension && !WRITE_EXTENSIONS.has(extensionOf(vaultPath))) {
      throw new ToolFailure(`${argument} must end in one of: ${[...WRITE_EXTENSIONS].map((ext) => '.' + ext).join(', ')}.`);
    }
  }

  /**
   * Resolve through the vault (refuses symlinks that leave it) and then check where the path
   * really is: the canonical location must itself be visible.
   */
  private async checkRealLocation(vaultPath: string): Promise<void> {
    let absolute: string;
    try {
      ({ absolute } = await this.vault.resolver.resolve(vaultPath));
    } catch (error) {
      if (error instanceof VaultError) throw new ToolFailure('is not accessible: it leads outside the vault.');
      throw error;
    }
    this.realRoot ??= await fs.realpath(this.vault.rootDir);
    const real = await realpathOfDeepestExisting(absolute);
    const relative = path.relative(this.realRoot, real);
    // Outside the vault is only reachable here when the owner allowed symlinks that leave it.
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return;
    const realVaultPath = relative.split(path.sep).join('/');
    if (isHiddenPath(realVaultPath)) {
      throw new ToolFailure('is not accessible: it is a link into a hidden folder.');
    }
    if (this.excludedFolders().some((folder) => isInsideFolder(realVaultPath, folder))) {
      throw new ToolFailure('is not accessible: it is inside a folder the user excluded from the agent.');
    }
  }
}

/** Canonical path of `absolute`; for a path that does not exist yet, of its deepest existing ancestor plus the rest. */
async function realpathOfDeepestExisting(absolute: string): Promise<string> {
  let current = absolute;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}
