import { foldText } from '../../shared/text/fold.ts';
import type { VaultFs } from './vault-fs.ts';
import type { VaultChange } from './watcher.ts';

export interface SearchMatch {
  /** 0-based line number. */
  line: number;
  /** 0-based column (UTF-16 code units) of the match start within the line. */
  col: number;
  /** The matching line, trimmed to a window around the match. */
  text: string;
}

export interface SearchFileResult {
  path: string;
  /** True when the file's name matched (independently of its content). */
  nameMatch: boolean;
  matches: SearchMatch[];
}

export interface SearchResult {
  results: SearchFileResult[];
  /** True when the limit cut the result set short. */
  truncated: boolean;
}

const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'canvas', 'base', 'json', 'csv', 'css', 'js', 'ts', 'html', 'yaml', 'yml']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MATCHES_PER_FILE = 20;
const LINE_WINDOW = 160;

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function windowAround(line: string, col: number, length: number): string {
  if (line.length <= LINE_WINDOW) return line;
  const start = Math.max(0, col - Math.floor((LINE_WINDOW - length) / 2));
  const slice = line.slice(start, start + LINE_WINDOW);
  return (start > 0 ? '…' : '') + slice + (start + LINE_WINDOW < line.length ? '…' : '');
}

/** Plain substring search over visible text files. All space-separated terms must appear in a file. */
export async function searchVault(
  vault: VaultFs,
  query: string,
  options: { caseSensitive?: boolean; limit?: number } = {},
): Promise<SearchResult> {
  const fold = (value: string) => (options.caseSensitive ? value : value.toLocaleLowerCase());
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const results: SearchFileResult[] = [];
  if (terms.length === 0) return { results, truncated: false };

  const entries = (await vault.tree()).filter((entry) => entry.type === 'file');
  for (const entry of entries) {
    if (results.length >= limit) return { results, truncated: true };
    const nameMatch = terms.every((term) => fold(entry.path).includes(term));
    const matches: SearchMatch[] = [];

    if (TEXT_EXTENSIONS.has(extensionOf(entry.path)) && entry.size <= MAX_FILE_BYTES) {
      let content: string;
      try {
        content = (await vault.read(entry.path)).toString('utf8');
      } catch {
        continue;
      }
      const folded = fold(content);
      if (terms.every((term) => folded.includes(term))) {
        const lines = content.split('\n');
        for (let lineNumber = 0; lineNumber < lines.length && matches.length < MAX_MATCHES_PER_FILE; lineNumber++) {
          const line = lines[lineNumber] ?? '';
          const foldedLine = fold(line);
          for (const term of terms) {
            const col = foldedLine.indexOf(term);
            if (col !== -1) {
              matches.push({ line: lineNumber, col, text: windowAround(line, col, term.length) });
              break;
            }
          }
        }
      }
    }

    if (nameMatch || matches.length > 0) results.push({ path: entry.path, nameMatch, matches });
  }
  return { results, truncated: false };
}

// -------------------------------------------------------------------------------------------------
// First pass for the client's search view
// -------------------------------------------------------------------------------------------------

/** Files whose content the search view looks into: notes and canvases, like the reference. */
const INDEXED_EXTENSIONS = new Set(['md', 'canvas']);
/** A bit per term in a JavaScript number that stays a small integer. */
export const MAX_LOOKUP_TERMS = 30;
/** Without change events (a watcher that is not running) the index is checked against the disk this often. */
const RESYNC_AFTER_MS = 60_000;
const READ_PARALLEL = 16;
/** Characters compared (text length times terms) between two turns of the event loop: a few milliseconds of scanning. */
const SCAN_SLICE = 2 * 1024 * 1024;

export interface TermLookup {
  /** One entry per indexed file that contains at least one term: its path and a bit per term (bit i = `terms[i]`). */
  files: Array<[path: string, mask: number]>;
  /** Number of files the index covers. */
  indexed: number;
  /**
   * Notes and canvases the index does not cover (over the size limit, or unreadable): nothing is
   * known about their content, so the client has to read them rather than rule them out.
   */
  skipped: string[];
}

interface IndexEntry {
  mtime: number;
  size: number;
  /** The file's text, folded with the function the client matches with. */
  folded: string;
}

/**
 * The folded text of every note, kept in memory, so "which notes contain these words" is answered
 * without touching the disk. The client asks this first and then matches exactly in the page; the
 * answer may therefore name too many files but never too few.
 */
export class SearchIndex {
  private readonly vault: VaultFs;
  private readonly entries = new Map<string, IndexEntry>();
  /** Notes that exist but are not in `entries`: too large or unreadable. Never in both. */
  private readonly skipped = new Set<string>();
  /** Paths to check against the disk before the next answer. */
  private readonly dirty = new Set<string>();
  private needsWalk = true;
  private lastWalk = 0;
  /** A sync a question has to wait for. */
  private blocking: Promise<void> | null = null;
  /** The periodic comparison with the disk; questions are answered from what is there meanwhile. */
  private background: Promise<void> | null = null;

  private readonly resyncAfterMs: number;

  constructor(vault: VaultFs, options: { resyncAfterMs?: number } = {}) {
    this.vault = vault;
    this.resyncAfterMs = options.resyncAfterMs ?? RESYNC_AFTER_MS;
  }

  /** Resolves when no comparison with the disk is running (for tests and shutdown). */
  async settled(): Promise<void> {
    while (this.blocking || this.background) await (this.blocking ?? this.background);
  }

  /** A change reported by the watcher or made through the API. */
  noteChange(change: Pick<VaultChange, 'event' | 'path'> & { stat?: { type: string } }): void {
    const path = change.path;
    if (INDEXED_EXTENSIONS.has(extensionOf(path)) && change.stat?.type !== 'folder') {
      this.dirty.add(path);
      return;
    }
    // A folder that went away takes its notes with it; one that appeared may have brought some.
    if (change.event === 'delete') {
      const prefix = `${path}/`;
      for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
      for (const key of this.skipped) if (key.startsWith(prefix)) this.skipped.delete(key);
    } else if (change.stat?.type === 'folder' || change.stat === undefined) {
      this.needsWalk = true;
    }
  }

  /** Forces a comparison with the disk before the next answer (after a rename or a folder operation). */
  invalidate(): void {
    this.needsWalk = true;
  }

  /**
   * Reads the vault into the index ahead of the first question, so that one is answered from
   * memory too. Never rejects.
   */
  warm(): Promise<void> {
    return this.sync().catch(() => undefined);
  }

  async lookup(terms: string[]): Promise<TermLookup> {
    await this.sync();
    const needles = terms.slice(0, MAX_LOOKUP_TERMS).map((term) => foldText(term));
    // Taken before the scan lets other requests in: a note their changes move between the index
    // and the skipped list must still be in one of the two answers.
    const entries = [...this.entries];
    const skipped = [...this.skipped];
    const files: Array<[string, number]> = [];
    let work = 0;
    for (const [path, entry] of entries) {
      let mask = 0;
      for (let i = 0; i < needles.length; i++) {
        const needle = needles[i] as string;
        if (needle !== '' && entry.folded.includes(needle)) mask |= 1 << i;
      }
      if (mask !== 0) files.push([path, mask]);
      work += entry.folded.length * needles.length;
      if (work >= SCAN_SLICE) {
        work = 0;
        // A large vault scanned in one go would hold back every other request: saves, reads, the websocket.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    return { files, indexed: entries.length, skipped };
  }

  private sync(): Promise<void> {
    // One blocking sync at a time; a question that arrives meanwhile waits for it and looks again.
    if (this.blocking) return this.blocking.then(() => this.sync());
    if (this.needsWalk || this.dirty.size > 0) {
      const run = (this.needsWalk ? this.walk() : this.refreshDirty()).finally(() => {
        if (this.blocking === run) this.blocking = null;
      });
      this.blocking = run;
      return run;
    }
    if (!this.background && Date.now() - this.lastWalk >= this.resyncAfterMs) {
      // A safety net for changes nobody reported. Nothing waits for it.
      const run = this.walk()
        .catch(() => undefined)
        .finally(() => {
          if (this.background === run) this.background = null;
        });
      this.background = run;
    }
    return Promise.resolve();
  }

  /** Compares the index with the disk: reads what is new or changed, forgets what is gone. */
  private async walk(): Promise<void> {
    this.needsWalk = false;
    // Only what was indexed before the listing can be "gone": a note that arrives while the
    // listing runs is added by its own change event and must not be dropped again.
    const before = new Set(this.entries.keys());
    const skippedBefore = new Set(this.skipped);
    const seen = new Set<string>();
    const tooLarge = new Set<string>();
    const stale: string[] = [];
    for (const entry of await this.vault.tree()) {
      if (entry.type !== 'file' || !INDEXED_EXTENSIONS.has(extensionOf(entry.path))) continue;
      if (entry.size > MAX_FILE_BYTES) {
        tooLarge.add(entry.path);
        continue;
      }
      seen.add(entry.path);
      const known = this.entries.get(entry.path);
      if (!known || known.mtime !== entry.mtime || known.size !== entry.size) stale.push(entry.path);
    }
    for (const key of before) if (!seen.has(key)) this.entries.delete(key);
    for (const key of skippedBefore) if (!seen.has(key) && !tooLarge.has(key)) this.skipped.delete(key);
    for (const key of tooLarge) this.skipped.add(key);
    await this.load(stale);
    this.lastWalk = Date.now();
  }

  private async refreshDirty(): Promise<void> {
    const paths = [...this.dirty];
    this.dirty.clear();
    await this.load(paths);
  }

  /** Reads the given files into the index; a file that is gone leaves it, one too large or unreadable is listed as skipped. */
  private async load(paths: string[]): Promise<void> {
    for (let at = 0; at < paths.length; at += READ_PARALLEL) {
      await Promise.all(
        paths.slice(at, at + READ_PARALLEL).map(async (path) => {
          try {
            const stat = await this.vault.stat(path);
            if (!stat || stat.type !== 'file') {
              this.entries.delete(path);
              this.skipped.delete(path);
              return;
            }
            if (stat.size > MAX_FILE_BYTES) {
              this.entries.delete(path);
              this.skipped.add(path);
              return;
            }
            const text = (await this.vault.read(path)).toString('utf8');
            this.entries.set(path, { mtime: stat.mtime, size: stat.size, folded: foldText(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) });
            this.skipped.delete(path);
          } catch {
            this.entries.delete(path);
            this.skipped.add(path);
          }
        }),
      );
    }
  }
}
