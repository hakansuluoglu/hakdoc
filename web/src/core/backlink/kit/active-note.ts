// What the link panes follow: the note of the main area's active tab, and its text as it is being
// typed (the metadata cache only learns about an edit after the debounced save).
import type * as O from 'obsidian';
import { MarkdownView, TFile, debounce } from '@obsidian';
import { fileLoadUnderWay, type FileView } from '@obsidian/workspace/views';

/** The leaf of the main area that shows `file`: the most recently used one when there are several. */
export function findMarkdownLeaf(app: O.App, file: O.TFile): O.WorkspaceLeaf | null {
  let best: O.WorkspaceLeaf | null = null;
  let bestTime = -1;
  for (const leaf of app.workspace.getLeavesOfType('markdown')) {
    const view = leaf.view;
    if (!(view instanceof MarkdownView) || view.file !== file) continue;
    const time = (leaf as unknown as { activeTime?: number }).activeTime ?? 0;
    if (time > bestTime) {
      best = leaf;
      bestTime = time;
    }
  }
  return best;
}

export function findMarkdownView(app: O.App, file: O.TFile): MarkdownView | null {
  const view = findMarkdownLeaf(app, file)?.view;
  return view instanceof MarkdownView ? view : null;
}

/** The note's text as the user sees it: the open editor's when there is one, else the stored file. */
export async function readLiveText(app: O.App, file: O.TFile): Promise<string> {
  const view = findMarkdownView(app, file);
  if (view) {
    // A view that was just given the note has its name but not yet its text: a pane that starts
    // at that moment would read an empty note and never be told otherwise.
    // (One load can be followed by another before this reader gets its turn.)
    for (let load = fileLoadUnderWay(view as unknown as FileView); load; load = fileLoadUnderWay(view as unknown as FileView)) await load;
    if (view.file === file) return view.getViewData();
  }
  return app.vault.cachedRead(file);
}

/**
 * Changes a note's text. An open editor is edited in place, because a write to the file would be
 * ignored by a view holding unsaved text and then overwritten by that view's next save; a note
 * that is not open is rewritten in the vault. `change` returns the new text, or `null` to leave
 * the note alone.
 */
export async function editNoteText(app: O.App, file: O.TFile, change: (text: string) => string | null): Promise<boolean> {
  const view = findMarkdownView(app, file);
  if (view) {
    const text = view.getViewData();
    const next = change(text);
    if (next === null || next === text) return false;
    replaceViewText(view, text, next);
    return true;
  }
  let changed = false;
  await app.vault.process(file, (text) => {
    const next = change(text);
    changed = next !== null && next !== text;
    return next ?? text;
  });
  return changed;
}

/** Applies `next` to a Markdown view as one minimal edit, so the caret and the undo history survive. */
function replaceViewText(view: MarkdownView, text: string, next: string): void {
  let start = 0;
  const max = Math.min(text.length, next.length);
  while (start < max && text.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endOld = text.length;
  let endNew = next.length;
  while (endOld > start && endNew > start && text.charCodeAt(endOld - 1) === next.charCodeAt(endNew - 1)) {
    endOld--;
    endNew--;
  }
  const insert = next.slice(start, endNew);
  if (view.getMode() === 'source') {
    const editor = view.editor;
    editor.replaceRange(insert, editor.offsetToPos(start), editor.offsetToPos(endOld));
    return;
  }
  // Reading view: the view owns the text; it re-renders and saves like for a ticked task.
  const host = view as unknown as { onPreviewDataChange?(data: string): void; previewMode?: { set(data: string, clear: boolean): void } };
  host.onPreviewDataChange?.(next);
  host.previewMode?.set(next, false);
}

export interface NoteFollowerHandlers {
  /** The followed note changed (or went away). Also called once at start. */
  onFile(file: O.TFile | null): void;
  /** The followed note's text changed: while typing (debounced) and after it was saved or changed elsewhere. */
  onText?(file: O.TFile, text: string): void;
  /** The followed note was renamed or moved. */
  onRename?(file: O.TFile): void;
}

/**
 * Keeps a pane on the note of the main area. Pressing inside a sidebar pane makes that pane's leaf
 * the active one, but `getActiveFile()` keeps answering with the main area's note and `file-open`
 * fires only when that answer changes, so the pane does not lose its subject.
 */
export class NoteFollower {
  file: O.TFile | null = null;
  private pendingText: string | null = null;
  private flushText: O.Debouncer<[], void>;

  constructor(
    private app: O.App,
    owner: O.Component,
    private handlers: NoteFollowerHandlers,
    /** Typing pause after which `onText` runs. */
    delay: number = 250,
  ) {
    this.flushText = debounce(
      () => {
        const text = this.pendingText;
        this.pendingText = null;
        if (text !== null && this.file) this.handlers.onText?.(this.file, text);
      },
      delay,
      true,
    );
    const { workspace, vault, metadataCache } = app;
    owner.registerEvent(workspace.on('file-open', (file) => this.setFile(file)));
    owner.registerEvent(
      workspace.on('quick-preview', (file, data) => {
        if (file !== this.file) return;
        this.pendingText = data;
        this.flushText();
      }),
    );
    owner.registerEvent(
      metadataCache.on('changed', (file, data) => {
        if (file !== this.file) return;
        // An open editor is ahead of what was just indexed.
        const view = findMarkdownView(app, file);
        this.pendingText = view && !fileLoadUnderWay(view as unknown as FileView) ? view.getViewData() : data;
        this.flushText();
      }),
    );
    owner.registerEvent(
      vault.on('rename', (file) => {
        if (file === this.file && file instanceof TFile) this.handlers.onRename?.(file);
      }),
    );
    owner.registerEvent(
      vault.on('delete', (file) => {
        if (file === this.file) this.setFile(null);
      }),
    );
    owner.register(() => this.flushText.cancel());
  }

  /** Reads the current note of the main area; call when the pane opens. */
  start(): void {
    this.file = null;
    this.pendingText = null;
    const file = this.app.workspace.getActiveFile();
    this.file = file;
    this.handlers.onFile(file);
  }

  private setFile(file: O.TFile | null): void {
    if (file === this.file) return;
    this.file = file;
    this.pendingText = null;
    this.flushText.cancel();
    this.handlers.onFile(file);
  }
}
