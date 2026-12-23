// The tree as the pane shows it: which rows exist (sorted, filtered, folded) and where each one
// sits. Everything that needs "the row above", "the rows between" or "the rows on screen" asks this
// model, never the DOM, because most rows are not in the DOM (the tree is virtualised).
import type { TAbstractFile, TFolder } from 'obsidian';

export interface LayoutOptions {
  /** Orders the children of one folder. */
  compare: (a: TAbstractFile, b: TAbstractFile) => number;
  /** Whether the folder's children are shown. */
  isExpanded: (folder: TFolder) => boolean;
  /** Whether the entry is shown at all. */
  accept: (file: TAbstractFile) => boolean;
  /** Sorted children of earlier builds; sorting is the expensive part and most folders do not change. */
  sorted?: Map<TFolder, TAbstractFile[]>;
}

/** The children of one shown folder and where their rows are. */
export interface FolderLayout {
  folder: TFolder;
  /** Shown children in display order. */
  children: TAbstractFile[];
  /** Row index of each child. A child's rows end where the next child's begin, the last one's at `end`. */
  tops: number[];
  /** Row index of the first child (the folder's own row is `start - 1`; the root has no row). */
  start: number;
  /** Row index after the folder's last descendant row. */
  end: number;
  /** Nesting depth of the children: 0 for the children of the root. */
  depth: number;
}

function isFolder(file: TAbstractFile): file is TFolder {
  return Array.isArray((file as { children?: unknown }).children);
}

export class TreeLayout {
  /** Every shown row, top to bottom. */
  rows: TAbstractFile[] = [];
  /** Nesting depth of each row. */
  depths: number[] = [];
  /** Shown folders whose children are shown, the root included. */
  folders = new Map<TFolder, FolderLayout>();
  private indexByFile = new Map<TAbstractFile, number>();

  static build(root: TFolder, options: LayoutOptions): TreeLayout {
    const layout = new TreeLayout();
    layout.add(root, 0, options);
    return layout;
  }

  private add(folder: TFolder, depth: number, options: LayoutOptions): void {
    let children = options.sorted?.get(folder);
    if (!children) {
      children = folder.children.filter(options.accept).sort(options.compare);
      options.sorted?.set(folder, children);
    }
    const entry: FolderLayout = { folder, children, tops: new Array<number>(children.length), start: this.rows.length, end: 0, depth };
    this.folders.set(folder, entry);
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as TAbstractFile;
      entry.tops[i] = this.rows.length;
      this.indexByFile.set(child, this.rows.length);
      this.rows.push(child);
      this.depths.push(depth);
      if (isFolder(child) && options.isExpanded(child)) this.add(child, depth + 1, options);
    }
    entry.end = this.rows.length;
  }

  get length(): number {
    return this.rows.length;
  }

  /** Row index of a shown entry, or -1. */
  indexOf(file: TAbstractFile | null | undefined): number {
    return file ? (this.indexByFile.get(file) ?? -1) : -1;
  }

  at(index: number): TAbstractFile | null {
    return this.rows[index] ?? null;
  }

  /**
   * The children of `entry` whose rows (their own or their descendants') intersect `[from, to)`,
   * as a half-open range of child indexes. Empty ranges come back as `[n, n]`.
   */
  childRange(entry: FolderLayout, from: number, to: number): [number, number] {
    const { tops, end } = entry;
    const count = tops.length;
    if (count === 0 || from >= end || to <= entry.start || from >= to) return [0, 0];
    // First child that ends after `from`: the last child whose top is <= from.
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((tops[middle] as number) <= from) low = middle;
      else high = middle - 1;
    }
    const first = low;
    // First child whose top is >= to.
    low = first;
    high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((tops[middle] as number) < to) low = middle + 1;
      else high = middle;
    }
    return [first, low];
  }

  /** The rows between two rows, both included, in display order. */
  between(a: number, b: number): TAbstractFile[] {
    const from = Math.max(0, Math.min(a, b));
    const to = Math.min(this.rows.length - 1, Math.max(a, b));
    return this.rows.slice(from, to + 1);
  }
}

/** Drops the entries that lie inside another entry of the list: moving a folder moves them anyway. */
export function topLevelOnly<T extends TAbstractFile>(files: T[]): T[] {
  const folders = files.filter((file) => isFolder(file)).map((file) => `${file.path}/`);
  return files.filter((file) => !folders.some((prefix) => file.path.startsWith(prefix)));
}
