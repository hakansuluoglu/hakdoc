// What the pane needs from the app around it, as one narrow interface. The real one is built on the
// public plugin API; unit tests pass a fake, so the pane is tested without a workspace.
import { ConfirmationModal, FileView, FuzzySuggestModal, MarkdownPreviewRenderer, MarkdownView, Menu, Modal, Notice, Platform, TextFileView } from '@obsidian';
import type { App, Component, Constructor, Plugin, TFile, View } from 'obsidian';
import { textWritesUnderWay } from '@obsidian/workspace/views';
import { renderAnswer } from './render';
import { t } from './strings';

export interface NoteRef {
  path: string;
  /** File name without the extension. */
  name: string;
}

export interface SelectionRef {
  path: string;
  /** 1-based, inclusive. */
  fromLine: number;
  toLine: number;
  text: string;
}

export interface MenuEntry {
  title: string;
  icon: string;
  warning?: boolean;
  onClick(): void;
}

export interface AgentHost {
  /** Narrow, touch-first layout: Enter makes a new line and a button sends. */
  readonly isPhone: boolean;
  /** The note the user is working in, also while the pane itself has the focus. */
  activeNote(): NoteRef | null;
  /** What is selected in that note's editor, if anything. */
  selection(): SelectionRef | null;
  /** Calls back when the answer of the two methods above may have changed. Returns the unsubscribe. */
  onContextChange(callback: () => void): () => void;
  /** Writes every open editor's unsaved text to the server and waits for it. */
  flushSaves(): Promise<void>;
  noteExists(path: string): boolean;
  openNote(path: string, newTab: boolean): void;
  /**
   * Opens the note picker; `onClose` runs when it closes, whether or not something was picked.
   * `accept` leaves out notes that may not be offered.
   */
  pickNote(onPick: (note: NoteRef) => void, onClose?: () => void, accept?: (path: string) => boolean): void;
  /** Renders a model's answer: the app's own Markdown processing only, never a plugin's (render.ts). */
  renderMarkdown(markdown: string, el: HTMLElement, owner: Component): Promise<void>;
  /** Languages whose fenced blocks a registered processor would take over (diagrams, plugin queries). */
  codeBlockLanguages(): string[];
  /** Opens the settings on a tab; `section` scrolls the agent tab to one of its sections. */
  openSettings(tab: 'agent' | 'community-plugins', section?: 'connect'): void;
  /** Resolves `false` when the browser refuses clipboard access. */
  copy(text: string): Promise<boolean>;
  notice(message: string): void;
  confirm(options: { title: string; body: string; confirm: string; warning?: boolean }): Promise<boolean>;
  /** A one-field dialog; resolves `null` when it is dismissed. */
  prompt(options: { title: string; placeholder?: string; value?: string; confirm: string; multiline?: boolean; allowEmpty?: boolean }): Promise<string | null>;
  menu(at: MouseEvent | HTMLElement, entries: MenuEntry[]): void;
}

/** Fenced-block languages the renderer itself turns into something other than code. */
export const BUILTIN_BLOCK_LANGUAGES = ['mermaid'];

/** Also the id of the plugin's settings tab. */
const AGENT_ID = 'hakdoc-agent';

function noteRef(file: TFile): NoteRef {
  return { path: file.path, name: file.basename };
}

class NotePicker extends FuzzySuggestModal<TFile> {
  private readonly onPick: (note: NoteRef) => void;
  private readonly onDone: (() => void) | undefined;
  private readonly accept: ((path: string) => boolean) | undefined;

  constructor(app: App, onPick: (note: NoteRef) => void, onDone?: () => void, accept?: (path: string) => boolean) {
    super(app);
    this.onPick = onPick;
    this.onDone = onDone;
    this.accept = accept;
    this.setPlaceholder(t('composer.mention.placeholder'));
  }

  getItems(): TFile[] {
    const files = this.app.vault.getMarkdownFiles();
    return this.accept ? files.filter((file) => this.accept?.(file.path)) : files;
  }

  getItemText(file: TFile): string {
    return file.path.replace(/\.md$/i, '');
  }

  onChooseItem(file: TFile): void {
    this.onPick(noteRef(file));
  }

  onClose(): void {
    super.onClose();
    // After `onChooseItem`, which runs in the same task as the close.
    window.setTimeout(() => this.onDone?.(), 0);
  }
}

class PromptModal extends Modal {
  private result: string | null = null;
  private readonly options: Parameters<AgentHost['prompt']>[0];
  private readonly done: (value: string | null) => void;

  constructor(app: App, options: Parameters<AgentHost['prompt']>[0], done: (value: string | null) => void) {
    super(app);
    this.options = options;
    this.done = done;
  }

  onOpen(): void {
    const { options } = this;
    this.setTitle(options.title);
    this.modalEl.addClass('hakdoc-agent-prompt');
    const form = this.contentEl.createEl('form');
    const field = options.multiline
      ? form.createEl('textarea', { cls: 'hakdoc-agent-prompt-input', attr: { rows: '3', 'aria-label': options.title } })
      : form.createEl('input', { cls: 'hakdoc-agent-prompt-input', type: 'text', attr: { 'aria-label': options.title } });
    if (options.placeholder) field.placeholder = options.placeholder;
    field.value = options.value ?? '';
    const buttons = form.createDiv('modal-button-container');
    const submit = buttons.createEl('button', { cls: 'mod-cta', text: options.confirm, type: 'submit' });
    const cancel = buttons.createEl('button', { cls: 'mod-cancel', text: t('cancel'), type: 'button' });
    cancel.addEventListener('click', () => this.close());
    const sync = (): void => {
      submit.disabled = !options.allowEmpty && field.value.trim() === '';
    };
    field.addEventListener('input', sync);
    sync();
    const accept = (): void => {
      if (submit.disabled) return;
      this.result = field.value.trim();
      this.close();
    };
    form.addEventListener('submit', (evt) => {
      evt.preventDefault();
      accept();
    });
    if (options.multiline) {
      field.addEventListener('keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Enter' && ((evt as KeyboardEvent).metaKey || (evt as KeyboardEvent).ctrlKey)) {
          evt.preventDefault();
          accept();
        }
      });
    }
    field.focus();
    field.select();
  }

  onClose(): void {
    this.done(this.result);
  }
}

/** The host over the real app. `plugin` owns the event registrations. */
export function createAppHost(app: App, plugin: Plugin): AgentHost {
  // The note the user was last in. The pane taking the focus (as a sidebar, a tab or the whole
  // phone screen) must not make "this note" disappear.
  let lastView: FileView | null = null;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of Array.from(listeners)) listener();
  };

  // The host's own classes and the official typings describe the same objects; `unknown` bridges them.
  const viewOf = (leaf: { view: unknown } | null | undefined): unknown => leaf?.view;

  const isOpen = (view: FileView): boolean => {
    let found = false;
    app.workspace.iterateAllLeaves((leaf) => {
      if (viewOf(leaf) === view) found = true;
    });
    return found;
  };

  const track = (): void => {
    const active: unknown = app.workspace.getActiveViewOfType(FileView as unknown as Constructor<View>);
    if (active instanceof FileView && active.file) lastView = active;
    changed();
  };

  const currentView = (): FileView | null => {
    if (lastView && lastView.file && isOpen(lastView)) return lastView;
    lastView = null;
    // Nothing remembered yet (the pane was opened first): the main area's file, if it shows one.
    const file = app.workspace.getActiveFile();
    if (!file) return null;
    let found: FileView | null = null;
    app.workspace.iterateRootLeaves((leaf) => {
      const view = viewOf(leaf);
      if (!found && view instanceof FileView && view.file === file) found = view;
    });
    return found;
  };

  plugin.registerEvent(app.workspace.on('active-leaf-change', track));
  plugin.registerEvent(app.workspace.on('file-open', track));
  plugin.registerEvent(app.workspace.on('layout-change', changed));
  plugin.registerEvent(app.vault.on('rename', changed));
  plugin.registerEvent(app.vault.on('delete', changed));
  // The selection changes without any workspace event.
  let selectionTimer: number | null = null;
  plugin.registerDomEvent(document, 'selectionchange', () => {
    if (selectionTimer !== null || listeners.size === 0) return;
    selectionTimer = window.setTimeout(() => {
      selectionTimer = null;
      changed();
    }, 150);
  });
  plugin.register(() => {
    if (selectionTimer !== null) window.clearTimeout(selectionTimer);
    listeners.clear();
  });

  return {
    get isPhone(): boolean {
      return Platform.isPhone;
    },

    activeNote(): NoteRef | null {
      const file = currentView()?.file;
      return file ? noteRef(file) : null;
    },

    selection(): SelectionRef | null {
      const view = currentView();
      if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== 'source') return null;
      const editor = view.editor;
      if (!editor || !editor.somethingSelected()) return null;
      const text = editor.getSelection();
      if (text.trim() === '') return null;
      const from = editor.getCursor('from');
      const to = editor.getCursor('to');
      // A selection that ends at the start of a line does not include that line.
      const lastLine = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
      return { path: view.file.path, fromLine: from.line + 1, toLine: lastLine + 1, text };
    },

    onContextChange(callback: () => void): () => void {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },

    async flushSaves(): Promise<void> {
      const saves: Promise<unknown>[] = [];
      app.workspace.iterateAllLeaves((leaf) => {
        const view = viewOf(leaf);
        // `save()` writes only when the view holds text the server does not have yet.
        if (view instanceof TextFileView && view.file) saves.push(view.save().catch((error: unknown) => console.error(error)));
      });
      await Promise.all(saves);
      // A save with nothing new returns at once, also while an earlier write is still on its way.
      for (let writes = textWritesUnderWay(); writes.length > 0; writes = textWritesUnderWay()) {
        await Promise.all(writes.map((write) => write.done.catch(() => undefined)));
      }
    },

    noteExists(path: string): boolean {
      return app.vault.getAbstractFileByPath(path) !== null;
    },

    openNote(path: string, newTab: boolean): void {
      void app.workspace.openLinkText(path, '', newTab);
    },

    pickNote(onPick: (note: NoteRef) => void, onClose?: () => void, accept?: (path: string) => boolean): void {
      new NotePicker(app, onPick, onClose, accept).open();
    },

    renderMarkdown(markdown: string, el: HTMLElement, owner: Component): Promise<void> {
      return renderAnswer(app, markdown, el, owner);
    },

    codeBlockLanguages(): string[] {
      // Diagrams are built into the renderer; everything else is in the registry plugins register into.
      const registry = (MarkdownPreviewRenderer as unknown as { codeBlockPostProcessors?: Record<string, unknown> }).codeBlockPostProcessors;
      return [...BUILTIN_BLOCK_LANGUAGES, ...(registry ? Object.keys(registry) : [])];
    },

    openSettings(tab: 'agent' | 'community-plugins', section?: 'connect'): void {
      const setting = (app as unknown as { setting?: { open(): void; openTabById(id: string): unknown; containerEl?: HTMLElement } }).setting;
      if (!setting) return;
      setting.open();
      setting.openTabById(tab === 'agent' ? AGENT_ID : 'community-plugins');
      if (!section) return;
      // The tab is the plugin's own; its sections carry `data-section`.
      const target = (setting.containerEl ?? document.body).querySelector<HTMLElement>(`.hakdoc-agent-settings [data-section="${section}"]`);
      target?.scrollIntoView({ block: 'start' });
      target?.querySelector<HTMLElement>('h3')?.setAttribute('tabindex', '-1');
      target?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
    },

    async copy(text: string): Promise<boolean> {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },

    notice(message: string): void {
      new Notice(message);
    },

    confirm(options): Promise<boolean> {
      return new Promise<boolean>((resolve) => {
        let answer = false;
        const modal = new ConfirmationModal(app);
        modal.setTitle(options.title);
        modal.contentEl.createEl('p', { text: options.body });
        modal.addButton((button) => {
          button.setButtonText(options.confirm).onClick(() => {
            answer = true;
          });
          if (options.warning) button.setWarning();
          else button.setCta();
        });
        modal.addCancelButton();
        modal.setCloseCallback(() => resolve(answer));
        modal.open();
      });
    },

    prompt(options): Promise<string | null> {
      return new Promise<string | null>((resolve) => new PromptModal(app, options, resolve).open());
    },

    menu(at: MouseEvent | HTMLElement, entries: MenuEntry[]): void {
      const menu = new Menu();
      for (const entry of entries) {
        menu.addItem((item) => {
          item.setTitle(entry.title).setIcon(entry.icon).onClick(entry.onClick);
          if (entry.warning) (item as unknown as { setWarning?(warning: boolean): unknown }).setWarning?.(true);
        });
      }
      if (at instanceof HTMLElement) {
        const rect = at.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
      } else {
        menu.showAtMouseEvent(at);
      }
    },
  };
}
