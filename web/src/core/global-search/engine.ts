// Runs a query over the vault: the metadata cache and the server's first pass decide what they
// can, the page reads the text of the remaining candidates and matches exactly.
import type { App, TFile } from 'obsidian';
import { asInternal } from '@obsidian/internal';
import { matchFile, prejudge, type ContentOracle, type FileMatch, type SearchFile, type Verdict } from './match';
import { contentLiterals, needsContent, parseQuery, type QueryError, type QueryNode } from './query';

export type SortOrder = 'alphabetical' | 'alphabeticalReverse' | 'byModifiedTime' | 'byModifiedTimeReverse' | 'byCreatedTime' | 'byCreatedTimeReverse';

export const SORT_ORDERS: SortOrder[] = ['alphabetical', 'alphabeticalReverse', 'byModifiedTime', 'byModifiedTimeReverse', 'byCreatedTime', 'byCreatedTimeReverse'];

/** Extensions whose content is searched: notes and canvases, like the reference. */
const SEARCHABLE = new Set(['md', 'canvas']);
/** The server takes this many terms in one first-pass request. */
const MAX_TERMS = 30;
/** Files read and matched in one step; small enough that the first results appear at once. */
const CHUNK = 40;
/** Up to this many candidate files every text is read in the background, to count the matches. */
const COUNT_ALL_UP_TO = 300;
/** Text asked for in one round trip. */
const BATCH_BYTES = 2 * 1024 * 1024;
const BATCH_FILES = 80;
/** Roughly 48 MB of UTF-16 text kept for the next query; the least recently used texts go first. */
const TEXT_BUDGET = 24 * 1024 * 1024;

// --- Text --------------------------------------------------------------------------------------

interface CachedText {
  mtime: number;
  text: string;
}

/** The text of files, read in few round trips and kept per modification time. Shared by all searches of the app. */
export class TextStore {
  private readonly app: App;
  private readonly entries = new Map<string, CachedText>();
  private used = 0;

  constructor(app: App) {
    this.app = app;
  }

  private fresh(file: TFile): string | undefined {
    const entry = this.entries.get(file.path);
    if (!entry || entry.mtime !== file.stat.mtime) return undefined;
    this.entries.delete(file.path);
    this.entries.set(file.path, entry);
    return entry.text;
  }

  private keep(path: string, mtime: number, text: string): void {
    const old = this.entries.get(path);
    if (old) {
      this.used -= old.text.length;
      this.entries.delete(path);
    }
    if (text.length > TEXT_BUDGET) return;
    this.entries.set(path, { mtime, text });
    this.used += text.length;
    for (const [oldest, entry] of this.entries) {
      if (this.used <= TEXT_BUDGET) break;
      this.entries.delete(oldest);
      this.used -= entry.text.length;
    }
  }

  /** The current text of each file, by path. A file that cannot be read is left out. */
  async load(files: TFile[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const missing: TFile[] = [];
    for (const file of files) {
      const text = this.fresh(file);
      if (text !== undefined) out.set(file.path, text);
      else missing.push(file);
    }
    for (let at = 0; at < missing.length; ) {
      const batch: TFile[] = [];
      let bytes = 0;
      while (at < missing.length && batch.length < BATCH_FILES && (batch.length === 0 || bytes + (missing[at] as TFile).stat.size <= BATCH_BYTES)) {
        bytes += (missing[at] as TFile).stat.size;
        batch.push(missing[at++] as TFile);
      }
      await this.read(batch, out);
    }
    return out;
  }

  private async read(batch: TFile[], out: Map<string, string>): Promise<void> {
    let answer: Record<string, { data: string; mtime: number; size: number } | null> | null = null;
    try {
      answer = await asInternal(this.app).api.readMany(batch.map((file) => file.path));
    } catch {
      answer = null;
    }
    for (const file of batch) {
      const got = answer?.[file.path];
      if (got) {
        this.keep(file.path, got.mtime, got.data);
        out.set(file.path, got.data);
        continue;
      }
      // One by one through the vault: that path also answers from its own cache while offline.
      try {
        const text = await this.app.vault.cachedRead(file);
        this.keep(file.path, file.stat.mtime, text);
        out.set(file.path, text);
      } catch {
        // Unreadable: the file simply does not match.
      }
    }
  }
}

// --- One search ---------------------------------------------------------------------------------

export interface SearchEntry {
  file: TFile;
  info: SearchFile;
  /** What was known before the text was read. */
  verdict: Verdict;
  /** `pending`: not looked at yet. A pending entry with verdict `yes` is a result all the same. */
  state: 'pending' | 'match' | 'nomatch';
  match: FileMatch | null;
  /** Kept only for entries inside the window the list shows. */
  text: string | null;
}

export interface SearchRequest {
  query: string;
  matchCase: boolean;
  sortOrder: SortOrder;
}

/** One collator for every comparison: `localeCompare` with options builds one per call, which shows at 5,000 files. */
const NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function comparator(order: SortOrder): (a: TFile, b: TFile) => number {
  const byName = (a: TFile, b: TFile): number => NAMES.compare(a.basename, b.basename) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  switch (order) {
    case 'alphabeticalReverse':
      return (a, b) => byName(b, a);
    case 'byModifiedTime':
      return (a, b) => b.stat.mtime - a.stat.mtime || byName(a, b);
    case 'byModifiedTimeReverse':
      return (a, b) => a.stat.mtime - b.stat.mtime || byName(a, b);
    case 'byCreatedTime':
      return (a, b) => b.stat.ctime - a.stat.ctime || byName(a, b);
    case 'byCreatedTimeReverse':
      return (a, b) => a.stat.ctime - b.stat.ctime || byName(a, b);
    default:
      return byName;
  }
}

/**
 * One run of one query. The list of candidates is known right after the first pass; their texts
 * are read and matched in order, as far as the list on screen asks (`setWindow`), and files that
 * only the text can decide are checked in the background so the count becomes exact.
 */
export class SearchRun {
  readonly request: SearchRequest;
  readonly node: QueryNode | null;
  readonly errors: QueryError[];
  /** Candidates in display order. */
  entries: SearchEntry[] = [];
  /** Whether the candidates are known (the first pass has answered). */
  started = false;
  /** Whether the server could not be asked and every text has to be read instead. */
  degraded = false;
  cancelled = false;

  private readonly app: App;
  private readonly store: TextStore;
  private readonly onUpdate: () => void;
  private wanted = CHUNK;
  private working = false;

  constructor(app: App, store: TextStore, request: SearchRequest, onUpdate: () => void) {
    this.app = app;
    this.store = store;
    this.request = request;
    this.onUpdate = onUpdate;
    const parsed = parseQuery(request.query);
    this.node = parsed.node;
    this.errors = parsed.errors;
  }

  cancel(): void {
    this.cancelled = true;
  }

  /** Results (files) so far: matched ones plus those the first pass already vouches for. */
  get resultCount(): number {
    let count = 0;
    for (const entry of this.entries) if (entry.state === 'match' || (entry.state === 'pending' && entry.verdict === 'yes')) count++;
    return count;
  }

  /** Whether `resultCount` can still change because undecided files are left. */
  get counting(): boolean {
    return !this.started || this.entries.some((entry) => entry.state === 'pending' && entry.verdict === 'maybe');
  }

  /** Whether texts are being read right now. */
  get busy(): boolean {
    return !this.started || this.working;
  }

  /** Matches in the files read so far, and whether that is all of them. */
  get matchCount(): { count: number; complete: boolean } {
    let count = 0;
    let complete = true;
    for (const entry of this.entries) {
      if (entry.state === 'match') count += entry.match?.content.length ?? 0;
      else if (entry.state === 'pending') complete = false;
    }
    return { count, complete };
  }

  /** The matched entries from the start of the list up to the first one that is still pending. */
  ready(limit: number): SearchEntry[] {
    const out: SearchEntry[] = [];
    for (const entry of this.entries) {
      if (out.length >= limit) break;
      if (entry.state === 'pending') break;
      if (entry.state === 'match' && entry.text !== null) out.push(entry);
      else if (entry.state === 'match') break;
    }
    return out;
  }

  /** Whether the first `limit` results are there, or there are no more to come. */
  windowReady(limit: number): boolean {
    let seen = 0;
    for (const entry of this.entries) {
      if (entry.state === 'pending' || (entry.state === 'match' && entry.text === null)) return false;
      if (entry.state === 'match' && ++seen >= limit) return true;
    }
    return this.started;
  }

  /** Asks for the first `count` results to be read and matched. */
  setWindow(count: number): void {
    this.wanted = Math.max(this.wanted, count);
    if (this.started) void this.work();
  }

  async start(): Promise<void> {
    const node = this.node;
    if (!node) {
      this.started = true;
      this.onUpdate();
      return;
    }
    const { vault, metadataCache } = this.app;
    const ignored = asInternal(this.app).metadataCache;
    const files = vault.getFiles().filter((file) => ignored.isUserIgnored?.(file.path) !== true);

    const oracleFor = await this.firstPass(node);
    if (this.cancelled) return;

    const order = comparator(this.request.sortOrder);
    const entries: SearchEntry[] = [];
    for (const file of files) {
      const searchable = SEARCHABLE.has(file.extension.toLowerCase());
      const info: SearchFile = { path: file.path, name: file.name, searchable, cache: file.extension === 'md' ? metadataCache.getFileCache(file) : null };
      const verdict = prejudge(node, info, oracleFor(file.path), this.request.matchCase);
      if (verdict !== 'no') entries.push({ file, info, verdict, state: 'pending', match: null, text: null });
    }
    entries.sort((a, b) => order(a.file, b.file));
    this.entries = entries;
    this.started = true;
    this.onUpdate();
    await this.work();
  }

  /** Asks the server which notes contain the query's words; without an answer every word is an open question. */
  private async firstPass(node: QueryNode): Promise<(path: string) => ContentOracle> {
    const literals = needsContent(node) ? contentLiterals(node, MAX_TERMS) : [];
    const unknown: ContentOracle = () => undefined;
    if (literals.length === 0) return () => unknown;
    const index = new Map(literals.map((literal, at) => [literal, at]));
    let masks: Map<string, number>;
    let skipped: Set<string>;
    try {
      const answer = await asInternal(this.app).api.searchTerms(literals);
      masks = new Map(answer.files);
      skipped = new Set(answer.skipped);
    } catch {
      this.degraded = true;
      return () => unknown;
    }
    return (path) => {
      // The index left this note out (too large, unreadable): its absence from `files` says nothing.
      if (skipped.has(path)) return unknown;
      const mask = masks.get(path) ?? 0;
      return (folded) => {
        const at = index.get(folded);
        return at === undefined ? undefined : (mask & (1 << at)) !== 0;
      };
    };
  }

  /** Reads and matches: first what the window needs, in order; then the files only the text can decide. */
  private async work(): Promise<void> {
    if (this.working || this.cancelled) return;
    this.working = true;
    try {
      for (;;) {
        if (this.cancelled) return;
        const batch = this.nextBatch();
        if (batch.entries.length === 0) break;
        const texts = await this.store.load(batch.entries.filter((entry) => entry.info.searchable).map((entry) => entry.file));
        if (this.cancelled) return;
        const node = this.node as QueryNode;
        for (const entry of batch.entries) {
          const text = entry.info.searchable ? texts.get(entry.file.path) : '';
          const match = text === undefined ? null : matchFile(node, entry.info, text, this.request.matchCase);
          entry.match = match;
          entry.state = match ? 'match' : 'nomatch';
          entry.text = match && batch.keepText ? (text as string) : null;
        }
        this.onUpdate();
        // Let the page breathe between steps: typing and scrolling come first.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      this.working = false;
    }
    if (!this.cancelled) this.onUpdate();
  }

  private nextBatch(): { entries: SearchEntry[]; keepText: boolean } {
    // 1. The window: entries in order until `wanted` results are complete with their text.
    const batch: SearchEntry[] = [];
    let seen = 0;
    for (const entry of this.entries) {
      if (seen >= this.wanted || batch.length >= CHUNK) break;
      if (entry.state === 'nomatch') continue;
      if (entry.state === 'match' && entry.text !== null) {
        seen++;
        continue;
      }
      // Pending, or matched in the background without keeping its text.
      batch.push(entry);
      seen++;
    }
    if (batch.length > 0) return { entries: batch, keepText: true };
    // 2. Beyond the window only undecided files are read, so the number of files becomes exact;
    //    a result set of ordinary size is read whole, so the number of matches is known too.
    const whole = this.entries.length <= COUNT_ALL_UP_TO;
    for (const entry of this.entries) {
      if (batch.length >= CHUNK) break;
      if (entry.state === 'pending' && (whole || entry.verdict === 'maybe')) batch.push(entry);
    }
    return { entries: batch, keepText: false };
  }
}
