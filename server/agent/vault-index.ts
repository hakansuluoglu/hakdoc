import {
  extractMetadata,
  getAllTags,
  LinkResolver,
  parseFrontMatterAliases,
  parseLinktext,
} from '../../shared/markdown/index.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import type { VaultChange, VaultWatcher } from '../vault/watcher.ts';

export interface IndexedLink {
  /** The link as written, e.g. `[[Plan#Goals|the plan]]`. */
  raw: string;
  /** Link path without the subpath. */
  target: string;
  subpath: string;
  display: string;
  /** 1-based; 1 for a link in the frontmatter. */
  line: number;
  embed: boolean;
}

export interface IndexedNote {
  path: string;
  mtime: number;
  size: number;
  frontmatter: Record<string, unknown> | null;
  aliases: string[];
  /** With the leading `#`, frontmatter and inline tags together, without duplicates. */
  tags: string[];
  headings: Array<{ level: number; text: string; line: number }>;
  links: IndexedLink[];
}

const MAX_PARSE_BYTES = 2 * 1024 * 1024;
const RECONCILE_INTERVAL_MS = 60_000;

function isMarkdown(path: string): boolean {
  return path.length > 3 && path.slice(-3).toLowerCase() === '.md';
}

function isHidden(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

/** Parse one note into the compact form the tools need. Never throws: a note that cannot be parsed has no metadata. */
export function indexNote(path: string, text: string, mtime: number, size: number): IndexedNote {
  const note: IndexedNote = { path, mtime, size, frontmatter: null, aliases: [], tags: [], headings: [], links: [] };
  let cache: ReturnType<typeof extractMetadata>;
  try {
    cache = extractMetadata(text);
  } catch {
    return note;
  }
  note.frontmatter = (cache.frontmatter as Record<string, unknown> | undefined) ?? null;
  note.aliases = parseFrontMatterAliases(cache.frontmatter ?? null) ?? [];
  note.tags = [...new Set(getAllTags(cache) ?? [])];
  note.headings = (cache.headings ?? []).map((heading) => ({
    level: heading.level,
    text: heading.heading,
    line: heading.position.start.line + 1,
  }));
  const push = (ref: { link: string; original: string; displayText?: string }, line: number, embed: boolean): void => {
    const { path: target, subpath } = parseLinktext(ref.link);
    note.links.push({ raw: ref.original, target, subpath, display: ref.displayText ?? '', line, embed });
  };
  for (const link of cache.links ?? []) push(link, link.position.start.line + 1, false);
  for (const embed of cache.embeds ?? []) push(embed, embed.position.start.line + 1, true);
  for (const link of cache.frontmatterLinks ?? []) push(link, 1, false);
  note.links.sort((a, b) => a.line - b.line);
  return note;
}

/**
 * Server-side index of the vault's notes: headings, tags, aliases and links, plus the file index
 * that link resolution runs on. The browser has the real metadata cache; this one exists so the
 * agent can answer "what links here" and rewrite links on a move without a browser.
 *
 * It covers every visible Markdown file, excluded folders included, because moving a note must
 * also fix the links of notes the agent may not read. The tools filter what the model sees.
 * In memory only; built on first use and kept current from the watcher.
 */
export class VaultIndex {
  /** Every file of the vault tree, of any extension. */
  readonly resolver = new LinkResolver();
  private readonly notesByPath = new Map<string, IndexedNote>();
  private readonly vault: VaultFs;
  private readonly watcher: VaultWatcher;
  private building: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private lastReconcile = 0;
  private listening = false;
  private readonly onChange = (change: VaultChange): void => this.handleChange(change);

  constructor(vault: VaultFs, watcher: VaultWatcher) {
    this.vault = vault;
    this.watcher = watcher;
  }

  stop(): void {
    if (this.listening) this.watcher.off('change', this.onChange);
    this.listening = false;
  }

  /** Resolves when the index is built and every change seen so far has been applied. */
  async ready(): Promise<void> {
    if (!this.building) {
      if (!this.listening) {
        this.watcher.on('change', this.onChange);
        this.listening = true;
      }
      this.building = this.enqueue(() => this.rebuild());
    }
    await this.building;
    // The watcher can miss events (a folder moved in from outside, a sleeping disk): compare with
    // the tree now and then, so a stale entry does not live for ever.
    if (Date.now() - this.lastReconcile > RECONCILE_INTERVAL_MS) {
      this.lastReconcile = Date.now();
      void this.enqueue(() => this.reconcile());
    }
    await this.queue;
  }

  get(path: string): IndexedNote | undefined {
    return this.notesByPath.get(path);
  }

  notes(): IterableIterator<IndexedNote> {
    return this.notesByPath.values();
  }

  get size(): number {
    return this.notesByPath.size;
  }

  /** The file a link in `sourcePath` points to, or `null`. */
  resolve(linkpath: string, sourcePath: string): string | null {
    return linkpath === '' ? sourcePath : this.resolver.resolve(linkpath, sourcePath);
  }

  /** Every link in the vault that resolves to `target`, by source note. */
  backlinks(target: string): Array<{ path: string; line: number }> {
    const out: Array<{ path: string; line: number }> = [];
    for (const note of this.notesByPath.values()) {
      if (note.path === target) continue;
      for (const link of note.links) {
        if (link.target !== '' && this.resolver.resolve(link.target, note.path) === target) {
          out.push({ path: note.path, line: link.line });
        }
      }
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  }

  // The agent's own writes are applied at once: the watcher event comes later, and a second tool
  // call in the same turn (a move that rewrites links) must not work from stale data.

  noteWritten(path: string, text: string, mtime: number, size: number): void {
    if (!this.building) return;
    this.resolver.add(path);
    if (isMarkdown(path)) this.notesByPath.set(path, indexNote(path, text, mtime, size));
  }

  pathRemoved(path: string): void {
    if (!this.building) return;
    this.removePath(path);
  }

  pathMoved(from: string, to: string): void {
    if (!this.building) return;
    const moved: Array<[string, string]> = [];
    for (const path of this.resolver.all()) {
      if (path === from) moved.push([path, to]);
      else if (path.startsWith(from + '/')) moved.push([path, to + path.slice(from.length)]);
    }
    for (const [oldPath, newPath] of moved) {
      this.resolver.rename(oldPath, newPath);
      const note = this.notesByPath.get(oldPath);
      if (note) {
        this.notesByPath.delete(oldPath);
        this.notesByPath.set(newPath, { ...note, path: newPath });
      }
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task).catch((error) => {
      console.warn('[hakdoc] agent index update failed:', (error as Error).message);
    });
    this.queue = next;
    return next;
  }

  private async rebuild(): Promise<void> {
    this.resolver.clear();
    this.notesByPath.clear();
    const entries = (await this.vault.tree()).filter((entry) => entry.type === 'file');
    for (const entry of entries) this.resolver.add(entry.path);
    let processed = 0;
    for (const entry of entries) {
      if (!isMarkdown(entry.path)) continue;
      await this.load(entry.path, entry.mtime, entry.size);
      // Parsing is synchronous work; let requests through between batches.
      if (++processed % 25 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    this.lastReconcile = Date.now();
  }

  private async reconcile(): Promise<void> {
    const entries = (await this.vault.tree()).filter((entry) => entry.type === 'file');
    const present = new Set<string>();
    for (const entry of entries) {
      present.add(entry.path);
      this.resolver.add(entry.path);
      if (!isMarkdown(entry.path)) continue;
      const known = this.notesByPath.get(entry.path);
      if (!known || known.mtime !== entry.mtime || known.size !== entry.size) {
        await this.load(entry.path, entry.mtime, entry.size);
      }
    }
    for (const path of [...this.resolver.all()]) {
      if (!present.has(path)) this.removePath(path);
    }
  }

  private async load(path: string, mtime: number, size: number): Promise<void> {
    if (size > MAX_PARSE_BYTES) {
      this.notesByPath.set(path, { path, mtime, size, frontmatter: null, aliases: [], tags: [], headings: [], links: [] });
      return;
    }
    let text: string;
    try {
      text = (await this.vault.read(path)).toString('utf8');
    } catch {
      this.removePath(path);
      return;
    }
    this.notesByPath.set(path, indexNote(path, text, mtime, size));
  }

  private removePath(path: string): void {
    const prefix = path + '/';
    for (const known of [...this.resolver.all()]) {
      if (known === path || known.startsWith(prefix)) {
        this.resolver.remove(known);
        this.notesByPath.delete(known);
      }
    }
  }

  private handleChange(change: VaultChange): void {
    if (isHidden(change.path)) return;
    void this.enqueue(async () => {
      if (change.event === 'delete') {
        this.removePath(change.path);
        return;
      }
      if (change.stat?.type !== 'file') return;
      this.resolver.add(change.path);
      if (!isMarkdown(change.path)) return;
      const known = this.notesByPath.get(change.path);
      if (known && known.mtime === change.stat.mtime && known.size === change.stat.size) return;
      await this.load(change.path, change.stat.mtime, change.stat.size);
    });
  }
}
