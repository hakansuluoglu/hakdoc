import type * as O from 'obsidian';
import { setIcon } from '../icons/icons';
import type { AppInternal } from '../internal';
import type * as I from './internal';

/** A draggable that also names what the ghost shows. `title` and `icon` are ours. */
export interface DraggableInternal extends I.Draggable {
  title?: string;
  icon?: string;
  /** Path the link was written in, for link drags. */
  sourcePath?: string;
}

/**
 * `app.dragManager` (plugin-loader §6.9, plugin-surface §4.5): remembers what is being dragged inside
 * the app so that a drop target (editor, file explorer, Kanban) can read it, and draws the ghost.
 */
export class DragManager implements I.DragManager {
  app: AppInternal;
  draggable: DraggableInternal | null;
  ghostEl: HTMLElement | null;

  constructor(app: AppInternal) {
    this.app = app;
    this.draggable = null;
    this.ghostEl = null;
  }

  /** Builds the draggable for an internal link; the file is filled in when the link resolves. */
  dragLink(evt: DragEvent, linktext: string, sourcePath: string = '', title?: string): DraggableInternal {
    const draggable: DraggableInternal = { type: 'link', linktext, sourcePath, title: title ?? linktext, icon: 'lucide-link' };
    try {
      const path = linktext.split('#')[0]?.split('|')[0] ?? '';
      const file = this.app.metadataCache?.getFirstLinkpathDest(path, sourcePath);
      if (file) draggable.file = file;
    } catch {
      // The metadata cache may not be up yet; the link text alone is still a valid draggable.
    }
    return draggable;
  }

  dragFile(evt: DragEvent, file: O.TFile): DraggableInternal {
    return { type: 'file', file, title: file.basename ?? file.name, icon: 'lucide-file' };
  }

  dragFolder(evt: DragEvent, folder: O.TFolder): DraggableInternal {
    return { type: 'folder', file: folder, title: folder.name, icon: 'lucide-folder' };
  }

  dragFiles(evt: DragEvent, files: O.TAbstractFile[]): DraggableInternal {
    return { type: 'files', files, title: String(files.length), icon: 'lucide-files' };
  }

  /** Starts the drag: remembers the draggable, flags `body.is-grabbing`, shows the ghost, cleans up on `dragend`. */
  onDragStart(evt: DragEvent, draggable: I.Draggable): void {
    const info = draggable as DraggableInternal;
    this.draggable = info;
    const doc = (evt.target as Node | null)?.ownerDocument ?? document;
    doc.body.addClass('is-grabbing');

    const transfer = evt.dataTransfer;
    if (transfer) {
      transfer.effectAllowed = 'all';
      const text = this.describe(info);
      // Without data some browsers cancel the drag; plain text also makes drops outside the app useful.
      if (text && !transfer.types.includes('text/plain')) transfer.setData('text/plain', text);
      this.ghostEl = this.createGhost(doc, info);
      try {
        transfer.setDragImage(this.ghostEl, 0, 0);
      } catch {
        // Not every engine accepts a custom drag image; the default one is fine.
      }
    }

    const finish = (): void => {
      doc.removeEventListener('dragend', finish, true);
      doc.removeEventListener('drop', finishLater, true);
      doc.body.removeClass('is-grabbing');
      this.ghostEl?.detach();
      this.ghostEl = null;
      this.draggable = null;
    };
    // Drop handlers read `draggable` during the event, so the reset waits for the next task.
    const finishLater = (): void => {
      setTimeout(finish, 0);
    };
    doc.addEventListener('dragend', finish, true);
    doc.addEventListener('drop', finishLater, true);
  }

  private describe(draggable: DraggableInternal): string {
    if (draggable.type === 'link' && draggable.linktext) return `[[${draggable.linktext}]]`;
    if (draggable.file) return draggable.file.path;
    if (draggable.files) return draggable.files.map((file) => file.path).join('\n');
    return draggable.title ?? '';
  }

  private createGhost(doc: Document, draggable: DraggableInternal): HTMLElement {
    const ghostEl = doc.body.createDiv('drag-ghost');
    const selfEl = ghostEl.createDiv('drag-ghost-self');
    if (draggable.icon) setIcon(selfEl.createSpan('drag-ghost-icon'), draggable.icon);
    selfEl.createSpan({ text: draggable.title ?? '' });
    return ghostEl;
  }
}
