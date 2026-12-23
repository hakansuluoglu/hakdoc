// The text behind `vault.cachedRead`: the last content seen per path, valid only for the
// modification time it was read at. It is also what lets a note be read, appended to and processed
// while the server is unreachable.

interface Entry {
  mtime: number;
  text: string;
}

/** Roughly 64 MB of UTF-16 text; beyond that the least recently used notes are dropped. */
const DEFAULT_BUDGET = 32 * 1024 * 1024;

export class TextCache {
  private readonly entries = new Map<string, Entry>();
  private used = 0;
  private readonly budget: number;

  constructor(budget: number = DEFAULT_BUDGET) {
    this.budget = budget;
  }

  /** The text of `path` if it was cached for exactly this modification time. */
  get(path: string, mtime: number): string | undefined {
    const entry = this.entries.get(path);
    if (!entry || entry.mtime !== mtime) return undefined;
    // Re-insert to mark it as recently used.
    this.entries.delete(path);
    this.entries.set(path, entry);
    return entry.text;
  }

  /** Whatever is cached for `path`, however old: the fallback when the server cannot be asked. */
  peek(path: string): Entry | undefined {
    return this.entries.get(path);
  }

  set(path: string, mtime: number, text: string): void {
    this.delete(path);
    // A single note larger than the whole budget is not worth evicting everything else for.
    if (text.length > this.budget) return;
    this.entries.set(path, { mtime, text });
    this.used += text.length;
    for (const [oldest, entry] of this.entries) {
      if (this.used <= this.budget) break;
      this.entries.delete(oldest);
      this.used -= entry.text.length;
    }
  }

  delete(path: string): void {
    const entry = this.entries.get(path);
    if (!entry) return;
    this.entries.delete(path);
    this.used -= entry.text.length;
  }

  /** Follows a rename; entries below a renamed folder move with it. */
  rename(oldPath: string, newPath: string): void {
    for (const [path, entry] of [...this.entries]) {
      if (path !== oldPath && !path.startsWith(oldPath + '/')) continue;
      this.entries.delete(path);
      this.entries.set(newPath + path.slice(oldPath.length), entry);
    }
  }

  /** Drops `path` and everything below it. */
  deleteTree(path: string): void {
    for (const key of [...this.entries.keys()]) {
      if (key === path || key.startsWith(path + '/')) this.delete(key);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
