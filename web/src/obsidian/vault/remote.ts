// Brings the file tree in line with what the server reports, whether the report is a live change
// event, the answer to a stat, or a whole tree listing after a reconnect.
//
// Everything arrives as "this path now has this state" (a stat, or `null` for gone), and applying a
// state the tree already has does nothing. That makes the echo of this client's own changes harmless
// without trusting the event's `origin` tag, which the server assigns by path and time window and
// which therefore also lands on other people's changes.
//
// A rename reaches us as an unrelated delete and create, in either order depending on the server's
// platform. So a deletion, and a creation that could be the other half of a rename, wait a moment
// for their partner; a pair with the same size and modification time becomes one `rename`, which
// keeps the `TFile` object (and with it open tabs and cached metadata) alive.
import type { Stat } from '../../server/api';
import { TFile, TFolder } from './files';
import type { TAbstractFile } from './files';
import { isWithin, parentPath } from './paths';

/** What the synchroniser needs from the vault. */
export interface SyncHost {
  lookup(path: string): TAbstractFile | null;
  files(): TFile[];
  /** Whether any file in the tree has this size and modification time (a possible rename source). */
  hasFileLike(stat: Stat): boolean;
  /** A local operation on this path (or on a folder above it) has not finished: its result decides first. */
  isBusy(path: string): boolean;
  /** The local version of this path is ahead of the server (an offline write is queued). */
  hasQueuedWrite(path: string): boolean;
  /** `stat` is one this client wrote itself and has since replaced: a late echo, not news. */
  isStaleOwnStat(path: string, stat: Stat): boolean;
  /** Adds a file or folder (and missing parent folders) and fires `create`. */
  createEntry(path: string, stat: Stat): void;
  /** Records the new stat and fires `modify`. */
  modifyFile(file: TFile, stat: Stat): void;
  /** Removes an entry and everything below it, firing `delete` for each. */
  deleteEntry(entry: TAbstractFile): void;
  /** Moves an entry to a new path and fires `rename`. */
  renameEntry(entry: TAbstractFile, newPath: string, stat: Stat | null): void;
  /** A counter that changes whenever a local operation on the path finishes. */
  localEpoch(path: string): number;
  /** Asks the server for the path's current state and applies the answer. */
  recheck(path: string): void;
}

interface Wanted {
  stat: Stat | null;
  /** Earliest time (ms) at which the state may be applied on its own, without a rename partner. */
  due: number;
  /** The path's local epoch when the report came in. */
  epoch: number;
}

/** How long one half of a possible rename waits for the other. Measured gaps: 5-100 ms. */
export const RENAME_WINDOW_MS = 500;
const BUSY_RECHECK_MS = 100;

function sameContentStat(file: TFile, stat: Stat): boolean {
  return file.stat.size === stat.size && file.stat.mtime === stat.mtime;
}

export class RemoteSync {
  /** Tests shorten this. */
  renameWindowMs: number;
  private host: SyncHost;
  private wanted: Map<string, Wanted>;
  private timer: ReturnType<typeof setTimeout> | null;
  private running: boolean;
  private again: boolean;

  constructor(host: SyncHost) {
    this.host = host;
    this.renameWindowMs = RENAME_WINDOW_MS;
    this.wanted = new Map();
    this.timer = null;
    this.running = false;
    this.again = false;
  }

  /** A live change: `path` now has `stat`, or is gone (`null`). */
  note(path: string, stat: Stat | null): void {
    const existing = this.host.lookup(path);
    let hold = false;
    if (stat === null) {
      if (!existing && !this.wanted.has(path)) return;
      hold = existing !== null;
    } else if (!existing && stat.type === 'file') {
      hold = this.host.hasFileLike(stat);
    }
    this.wanted.set(path, { stat, due: hold ? Date.now() + this.renameWindowMs : 0, epoch: this.host.localEpoch(path) });
    this.run();
  }

  /** Server truth for several paths at once (a listing or a batch of stats): nothing waits. */
  apply(states: Map<string, Stat | null>): void {
    for (const [path, stat] of states) this.wanted.set(path, { stat, due: 0, epoch: this.host.localEpoch(path) });
    this.run();
  }

  /** Forgets everything that is waiting (the tree is about to be compared with a full listing). */
  clear(): void {
    this.wanted.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** True while states are waiting to be applied. */
  get pending(): boolean {
    return this.wanted.size > 0;
  }

  /** Applies whatever is due. Called after every local operation too, which may have unblocked a path. */
  run(): void {
    if (this.running) {
      // A listener of an event we fired caused more work; pick it up when this pass ends.
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        this.pass();
      } while (this.again);
    } finally {
      this.running = false;
    }
    this.schedule();
  }

  dispose(): void {
    this.clear();
  }

  private pass(): void {
    this.pairRenames();
    const now = Date.now();
    const due = [...this.wanted].filter(([path, wanted]) => wanted.due <= now && !this.host.isBusy(path));
    // Parents are created before their children and children removed before their parents.
    const upserts = due.filter(([, wanted]) => wanted.stat !== null).sort((a, b) => a[0].length - b[0].length);
    const removals = due.filter(([, wanted]) => wanted.stat === null).sort((a, b) => b[0].length - a[0].length);
    for (const [path, wanted] of [...upserts, ...removals]) {
      // An event listener may have changed the picture since `due` was computed.
      if (this.wanted.get(path) !== wanted) continue;
      this.wanted.delete(path);
      if (wanted.stat) {
        // The mirror case of the deletion below: this client moved or removed the path after the
        // report came in (the late echo of a creation, say). Adding an entry is not something to
        // do on old news either; the server says whether the path really exists.
        if (!this.host.lookup(path) && wanted.epoch !== this.host.localEpoch(path)) this.host.recheck(path);
        else this.upsert(path, wanted.stat);
      } else if (wanted.epoch !== this.host.localEpoch(path)) {
        // This client worked on the path after the deletion was reported (it may have written the
        // file back): removing an entry is not something to do on old news.
        this.host.recheck(path);
      } else this.remove(path);
    }
  }

  private upsert(path: string, stat: Stat): void {
    const existing = this.host.lookup(path);
    if (!existing) {
      this.host.createEntry(path, stat);
      return;
    }
    if (existing instanceof TFolder !== (stat.type === 'folder')) {
      this.host.deleteEntry(existing);
      this.host.createEntry(path, stat);
      return;
    }
    if (!(existing instanceof TFile) || sameContentStat(existing, stat)) return;
    if (this.host.hasQueuedWrite(path) || this.host.isStaleOwnStat(path, stat)) return;
    this.host.modifyFile(existing, stat);
  }

  private remove(path: string): void {
    const existing = this.host.lookup(path);
    // A file with an unsent edit stays: sending the edit brings it back on the server.
    if (!existing || this.host.hasQueuedWrite(path)) return;
    this.host.deleteEntry(existing);
  }

  /** Turns a vanished file and an appeared file with the same size and modification time into a rename. */
  private pairRenames(): void {
    const created: Array<[string, Stat]> = [];
    const gonePaths: string[] = [];
    for (const [path, wanted] of this.wanted) {
      if (this.host.isBusy(path)) continue;
      const existing = this.host.lookup(path);
      if (wanted.stat === null) {
        if (existing) gonePaths.push(path);
      } else if (!existing && wanted.stat.type === 'file') {
        created.push([path, wanted.stat]);
      }
    }
    if (created.length === 0 || gonePaths.length === 0) return;

    // Files that are going away: named directly, or sitting in a folder that is going away.
    const goneFolders = gonePaths.filter((path) => this.host.lookup(path) instanceof TFolder);
    const sources: TFile[] = [];
    for (const path of gonePaths) {
      const entry = this.host.lookup(path);
      if (entry instanceof TFile) sources.push(entry);
    }
    if (goneFolders.length > 0) {
      for (const file of this.host.files()) {
        if (sources.includes(file)) continue;
        const announced = this.wanted.get(file.path);
        if (announced && announced.stat !== null) continue;
        if (goneFolders.some((folder) => isWithin(file.path, folder))) sources.push(file);
      }
    }

    const used = new Set<TFile>();
    for (const [path, stat] of created) {
      const matches = sources.filter(
        (file) => !used.has(file) && sameContentStat(file, stat) && !this.host.isBusy(file.path) && !this.host.hasQueuedWrite(file.path),
      );
      const source = pickRenameSource(matches, path);
      if (!source) continue;
      used.add(source);
      this.wanted.delete(path);
      this.wanted.delete(source.path);
      this.host.renameEntry(source, path, stat);
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.wanted.size === 0) return;
    const now = Date.now();
    let next = Infinity;
    for (const [path, wanted] of this.wanted) {
      // Something overdue is still here because its path is busy; look again shortly.
      next = Math.min(next, wanted.due <= now || this.host.isBusy(path) ? now + BUSY_RECHECK_MS : wanted.due);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, Math.max(0, next - now));
    (this.timer as { unref?: () => void }).unref?.();
  }
}

/**
 * Chooses which vanished file an appeared file continues. A move keeps the name and a rename keeps
 * the folder, so those win; several equally good candidates mean we cannot tell, and the change is
 * then reported as a deletion and a creation.
 */
function pickRenameSource(matches: TFile[], newPath: string): TFile | null {
  if (matches.length === 0) return null;
  const name = newPath.slice(newPath.lastIndexOf('/') + 1);
  const sameName = matches.filter((file) => file.name === name);
  if (sameName.length === 1) return sameName[0]!;
  if (sameName.length > 1) return null;
  const folder = parentPath(newPath);
  const sameFolder = matches.filter((file) => parentPath(file.path) === folder);
  if (sameFolder.length === 1) return sameFolder[0]!;
  if (sameFolder.length > 1) return null;
  return matches.length === 1 ? matches[0]! : null;
}
