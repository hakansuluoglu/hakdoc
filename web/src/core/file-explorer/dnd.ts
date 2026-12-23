// Dragging in the file tree: rows onto folders (a move), files from the desktop onto folders (an
// upload). The folder a drop would land in is decided while the pointer moves and is what gets the
// highlight; the drop uses that same folder, so it always lands where the highlight was.
import { TFolder } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import type { App } from 'obsidian';
import type { FileActions, UploadEntry } from './actions';
import type { ExplorerItem } from './items';

/** Hovering this long over a folded folder unfolds it. */
const EXPAND_DELAY_MS = 650;
/** Distance from the top or bottom edge within which a drag scrolls the tree. */
const SCROLL_EDGE_PX = 36;
const SCROLL_MAX_STEP_PX = 18;

export interface DndHost {
  app: App;
  actions: FileActions;
  /** The scroll container; listeners live here. */
  filesEl: HTMLElement;
  /** The row under an event target, if any. */
  itemAt(target: EventTarget | null): ExplorerItem | null;
  /** The item of a file, for marking it. */
  itemOf(file: O.TAbstractFile): ExplorerItem;
  /** What a drag that starts on `file` carries: the selection when the row is part of it. */
  dragSet(file: O.TAbstractFile): O.TAbstractFile[];
  isExpanded(folder: O.TFolder): boolean;
  expand(folder: O.TFolder): void;
  /** Whether a drag may start now (not while a name is being edited, not from a touch). */
  canDrag(): boolean;
}

interface DragManagerLike {
  draggable: { type: string; file?: O.TAbstractFile; files?: O.TAbstractFile[] } | null;
  dragFile(evt: DragEvent, file: O.TFile): unknown;
  dragFolder(evt: DragEvent, folder: O.TFolder): unknown;
  dragFiles(evt: DragEvent, files: O.TAbstractFile[]): unknown;
  onDragStart(evt: DragEvent, draggable: unknown): void;
}

type Dragged = { kind: 'internal'; files: O.TAbstractFile[] } | { kind: 'external' };

export class TreeDnd {
  /** The folder a drop would land in right now; `null` when a drop is not possible. */
  target: O.TFolder | null = null;
  private host: DndHost;
  private marked: HTMLElement[] = [];
  private expandTimer: number | null = null;
  private expandFolder: O.TFolder | null = null;
  private scrollFrame: number | null = null;
  private scrollStep = 0;

  constructor(host: DndHost) {
    this.host = host;
  }

  /** Starts listening; returns the function that stops it. */
  attach(): () => void {
    const el = this.host.filesEl;
    const handlers: Array<[string, (evt: DragEvent) => void]> = [
      ['dragstart', (evt) => this.onDragStart(evt)],
      ['dragover', (evt) => this.onDragOver(evt)],
      ['dragleave', (evt) => this.onDragLeave(evt)],
      ['drop', (evt) => this.onDrop(evt)],
      ['dragend', () => this.clear()],
    ];
    for (const [type, handler] of handlers) el.addEventListener(type, handler as EventListener);
    return () => {
      for (const [type, handler] of handlers) el.removeEventListener(type, handler as EventListener);
      this.clear();
    };
  }

  private get dragManager(): DragManagerLike {
    return asInternal(this.host.app).dragManager as unknown as DragManagerLike;
  }

  private onDragStart(evt: DragEvent): void {
    const item = this.host.itemAt(evt.target);
    if (!item || !this.host.canDrag()) {
      evt.preventDefault();
      return;
    }
    const files = this.host.dragSet(item.file);
    const manager = this.dragManager;
    const first = files[0] as O.TAbstractFile;
    const draggable = files.length > 1 ? manager.dragFiles(evt, files) : first instanceof TFolder ? manager.dragFolder(evt, first) : manager.dragFile(evt, first as O.TFile);
    manager.onDragStart(evt, draggable);
    // The drag manager tidies up on `dragend` at the document. A source row that scrolled out of the
    // (virtualised) tree is no longer in the document, so its `dragend` is passed on by hand.
    const row = item.selfEl;
    const relay = (): void => {
      row.removeEventListener('dragend', relay);
      this.clear();
      if (!row.isConnected) row.ownerDocument.dispatchEvent(new Event('dragend'));
    };
    row.addEventListener('dragend', relay);
  }

  private dragged(evt: DragEvent): Dragged | null {
    const draggable = this.dragManager.draggable;
    if (draggable && (draggable.type === 'file' || draggable.type === 'folder' || draggable.type === 'files')) {
      const files = draggable.files ?? (draggable.file ? [draggable.file] : []);
      return files.length > 0 ? { kind: 'internal', files } : null;
    }
    if (!draggable && evt.dataTransfer && Array.from(evt.dataTransfer.types).includes('Files')) return { kind: 'external' };
    return null;
  }

  /** The folder under the pointer: a folder row is itself, a file row its folder, empty space the root. */
  private folderAt(evt: DragEvent): { folder: O.TFolder; item: ExplorerItem | null } {
    const item = this.host.itemAt(evt.target);
    const root = this.host.app.vault.getRoot();
    if (!item) return { folder: root, item: null };
    const file = item.file;
    return { folder: file instanceof TFolder ? file : (file.parent ?? root), item };
  }

  private onDragOver(evt: DragEvent): void {
    const dragged = this.dragged(evt);
    if (!dragged) return;
    this.autoScroll(evt);
    const { folder, item } = this.folderAt(evt);
    const possible = dragged.kind === 'external' || this.host.actions.moveProblem(dragged.files, folder) === null;
    if (!possible) {
      this.setTarget(null);
      this.stopExpand();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'none';
      return;
    }
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = dragged.kind === 'external' ? 'copy' : 'move';
    this.setTarget(folder);
    // Resting on a folded folder opens it, so a drop can go deeper.
    const hovered = item?.file;
    if (hovered instanceof TFolder && !this.host.isExpanded(hovered)) {
      if (this.expandFolder !== hovered) {
        this.stopExpand();
        this.expandFolder = hovered;
        this.expandTimer = window.setTimeout(() => {
          this.expandTimer = null;
          this.expandFolder = null;
          this.host.expand(hovered);
        }, EXPAND_DELAY_MS);
      }
    } else {
      this.stopExpand();
    }
  }

  private onDragLeave(evt: DragEvent): void {
    const to = evt.relatedTarget;
    if (to instanceof Node && this.host.filesEl.contains(to)) return;
    this.clear();
  }

  private onDrop(evt: DragEvent): void {
    const folder = this.target;
    const dragged = this.dragged(evt);
    this.clear();
    if (!folder || !dragged) return;
    evt.preventDefault();
    if (dragged.kind === 'internal') {
      void this.host.actions.move(dragged.files, folder);
      return;
    }
    // The entries must be taken out of the event before it is over.
    const pending = evt.dataTransfer ? readDropped(evt.dataTransfer) : Promise.resolve([]);
    void pending.then((entries) => this.host.actions.upload(entries, folder)).catch((error: unknown) => console.error(error));
  }

  private setTarget(folder: O.TFolder | null): void {
    if (this.target === folder) return;
    for (const el of this.marked.splice(0)) el.removeClass('is-being-dragged-over');
    this.target = folder;
    if (!folder) return;
    if (folder.path === '/') {
      this.marked.push(this.host.filesEl);
    } else {
      const item = this.host.itemOf(folder);
      this.marked.push(item.el, item.selfEl);
    }
    for (const el of this.marked) el.addClass('is-being-dragged-over');
  }

  private stopExpand(): void {
    if (this.expandTimer !== null) window.clearTimeout(this.expandTimer);
    this.expandTimer = null;
    this.expandFolder = null;
  }

  private autoScroll(evt: DragEvent): void {
    const el = this.host.filesEl;
    const rect = el.getBoundingClientRect();
    const fromTop = evt.clientY - rect.top;
    const fromBottom = rect.bottom - evt.clientY;
    let step = 0;
    if (fromTop < SCROLL_EDGE_PX) step = -Math.ceil(((SCROLL_EDGE_PX - Math.max(0, fromTop)) / SCROLL_EDGE_PX) * SCROLL_MAX_STEP_PX);
    else if (fromBottom < SCROLL_EDGE_PX) step = Math.ceil(((SCROLL_EDGE_PX - Math.max(0, fromBottom)) / SCROLL_EDGE_PX) * SCROLL_MAX_STEP_PX);
    this.scrollStep = step;
    if (step === 0 || this.scrollFrame !== null) return;
    const tick = (): void => {
      this.scrollFrame = null;
      if (this.scrollStep === 0) return;
      el.scrollTop += this.scrollStep;
      this.scrollFrame = window.requestAnimationFrame(tick);
    };
    this.scrollFrame = window.requestAnimationFrame(tick);
  }

  /** Forgets the drag: no target, no highlight, no timers. */
  clear(): void {
    this.setTarget(null);
    this.stopExpand();
    this.scrollStep = 0;
    if (this.scrollFrame !== null) window.cancelAnimationFrame(this.scrollFrame);
    this.scrollFrame = null;
  }
}

interface EntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?(resolve: (file: File) => void, reject: (error: unknown) => void): void;
  createReader?(): { readEntries(resolve: (entries: EntryLike[]) => void, reject: (error: unknown) => void): void };
}

/** The files of a drop from the desktop; a dropped folder brings its files with their relative paths. */
export function readDropped(transfer: DataTransfer): Promise<UploadEntry[]> {
  const roots: Array<{ entry: EntryLike | null; file: File | null }> = [];
  const items = transfer.items ? Array.from(transfer.items) : [];
  if (items.length > 0) {
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry?.() ?? null;
      roots.push({ entry, file: item.getAsFile() });
    }
  } else {
    for (const file of Array.from(transfer.files)) roots.push({ entry: null, file });
  }
  return (async () => {
    const found: UploadEntry[] = [];
    for (const { entry, file } of roots) {
      if (entry?.isDirectory) await walk(entry, entry.name, found);
      else if (file) found.push({ relativePath: file.name, file });
    }
    return found;
  })();
}

async function walk(directory: EntryLike, path: string, found: UploadEntry[]): Promise<void> {
  const reader = directory.createReader?.();
  if (!reader) return;
  for (;;) {
    // One call returns one batch; an empty batch ends the listing.
    const batch = await new Promise<EntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    for (const entry of batch) {
      // Dot files stay out: the vault would hide them anyway.
      if (entry.name.startsWith('.')) continue;
      const childPath = `${path}/${entry.name}`;
      if (entry.isDirectory) await walk(entry, childPath, found);
      else if (entry.file) found.push({ relativePath: childPath, file: await new Promise<File>((resolve, reject) => entry.file?.(resolve, reject)) });
    }
  }
}
