// Paste, drop and copy handling of an editor (design/compat/editor.md §3.4, §8 `autoConvertHtml`).
import { EditorSelection } from '@codemirror/state';
import type * as O from 'obsidian';
import { htmlToMarkdown } from '../../base/html';
import { anyPhase } from '../../internal';
import { getEditorConfig } from '../config';
import { t } from '../strings';
import type { BaseEditor } from './base-editor';

/** Marker at the start of the HTML this app puts on the clipboard, so its own copies paste as plain Markdown. */
export const CLIPBOARD_MARKER = '<!--hakdoc-->';

const URL_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)\S+$/i;

export class ClipboardManager {
  constructor(readonly host: BaseEditor) {}

  private get app(): O.App {
    return this.host.app;
  }

  private notice(message: string): void {
    // The Notice class belongs to another owner and may not exist in isolation; a failed attachment
    // must not throw into the event handler.
    try {
      const Notice = (window as unknown as { Notice?: new (message: string) => unknown }).Notice;
      if (Notice) new Notice(message);
      else console.warn(message);
    } catch {
      console.warn(message);
    }
  }

  handleDragOver(evt: DragEvent): boolean {
    if (evt.dataTransfer && Array.from(evt.dataTransfer.types).includes('Files')) {
      evt.preventDefault();
      evt.dataTransfer.dropEffect = 'copy';
      return true;
    }
    return false;
  }

  /** `editor-paste` first; a handler that prevents the default suppresses everything here. */
  handlePaste(evt: ClipboardEvent): boolean {
    if (evt.defaultPrevented) return false;
    const { host } = this;
    anyPhase(this.app.workspace)?.trigger?.('editor-paste', evt, host.editor, host.owner);
    if (evt.defaultPrevented) return true;
    const data = evt.clipboardData;
    if (!data) return false;

    const files = Array.from(data.files ?? []);
    if (files.length) {
      evt.preventDefault();
      void this.insertFiles(files);
      return true;
    }

    const plain = data.getData('text/plain');
    const text = this.resolveText(data);
    if (text == null) return false;
    // A URL pasted over a selection becomes a link around it.
    if (this.tryPasteUrl(text)) {
      evt.preventDefault();
      return true;
    }
    if (text === plain) return false; // CodeMirror's own paste does the right thing.
    evt.preventDefault();
    host.cm.dispatch(host.cm.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
    return true;
  }

  /** `editor-drop` for external data only; in-app drags of files, links and headings are another owner's. */
  handleDrop(evt: DragEvent): boolean {
    if (evt.defaultPrevented) return false;
    const { host } = this;
    const data = evt.dataTransfer;
    if (!data) return false;
    const dragManager = (this.app as unknown as { dragManager?: { draggable?: unknown } }).dragManager;
    if (dragManager?.draggable) return false;
    anyPhase(this.app.workspace)?.trigger?.('editor-drop', evt, host.editor, host.owner);
    if (evt.defaultPrevented) return true;
    const pos = host.cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    const files = Array.from(data.files ?? []);
    if (files.length) {
      evt.preventDefault();
      if (pos != null) host.cm.dispatch({ selection: { anchor: pos } });
      void this.insertFiles(files);
      return true;
    }
    return false;
  }

  /**
   * The text a paste inserts: our own copies and `text/markdown` verbatim, other HTML converted to
   * Markdown when `autoConvertHtml` is on, plain text otherwise.
   */
  resolveText(data: DataTransfer): string | null {
    const plain = data.getData('text/plain');
    const html = data.getData('text/html');
    if (html && html.includes(CLIPBOARD_MARKER) && plain) return plain;
    const markdown = data.getData('text/markdown');
    if (markdown) return markdown;
    if (html && getEditorConfig(this.app, 'autoConvertHtml')) {
      try {
        const converted = htmlToMarkdown(html);
        if (converted.trim()) return converted;
      } catch (error) {
        console.error(error);
      }
    }
    return plain || null;
  }

  /** Turns `text` into a link around the current selection when it is a URL. Returns whether it did. */
  tryPasteUrl(text: string): boolean {
    const url = text.trim();
    const { state } = this.host.cm;
    if (!URL_RE.test(url) || state.selection.ranges.every((range) => range.empty)) return false;
    // Never inside a code block or a link target.
    const tr = state.changeByRange((range) => {
      if (range.empty) return { changes: { from: range.from, insert: url }, range: EditorSelection.cursor(range.from + url.length) };
      const label = state.doc.sliceString(range.from, range.to);
      if (/\n/.test(label) || URL_RE.test(label.trim())) {
        return { changes: { from: range.from, to: range.to, insert: url }, range: EditorSelection.cursor(range.from + url.length) };
      }
      const insert = `[${label}](${url})`;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    });
    this.host.cm.dispatch(tr, { userEvent: 'input.paste', scrollIntoView: true });
    return true;
  }

  /** Removes a list marker from pasted text when it lands right after one. */
  tryCollapseListMarker(text: string): string {
    const { state } = this.host.cm;
    const { main } = state.selection;
    const line = state.doc.lineAt(main.from);
    const before = line.text.slice(0, main.from - line.from);
    if (!/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?$/.test(before)) return text;
    return text.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, '');
  }

  /** Saves files as attachments and inserts links to them at the cursor. */
  async insertFiles(files: File[]): Promise<void> {
    const { host } = this;
    const app = this.app as unknown as {
      vault: { getAvailablePathForAttachments?(name: string, ext: string, source: O.TFile | null): Promise<string>; createBinary(path: string, data: ArrayBuffer): Promise<O.TFile> };
      fileManager: { generateMarkdownLink(file: O.TFile, sourcePath: string): string };
    };
    for (const file of files) {
      try {
        const dot = file.name.lastIndexOf('.');
        let base = dot > 0 ? file.name.slice(0, dot) : file.name;
        const ext = dot > 0 ? file.name.slice(dot + 1) : (file.type.split('/')[1] ?? 'bin');
        // Clipboard images arrive with a generic name.
        if (/^image$/i.test(base) || !base) base = `Pasted image ${timestamp()}`;
        const path = app.vault.getAvailablePathForAttachments
          ? await app.vault.getAvailablePathForAttachments(base, ext, host.file)
          : `${base}.${ext}`;
        const created = await app.vault.createBinary(path, await file.arrayBuffer());
        let link = app.fileManager.generateMarkdownLink(created, host.path);
        if (!link.startsWith('!')) link = '!' + link;
        host.cm.dispatch(host.cm.state.replaceSelection(link), { userEvent: 'input.paste', scrollIntoView: true });
      } catch (error) {
        this.notice(t('attach.failed', { name: file.name, error: error instanceof Error ? error.message : String(error) }));
      }
    }
  }
}

function timestamp(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}
