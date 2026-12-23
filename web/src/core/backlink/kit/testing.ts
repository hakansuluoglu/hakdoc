// Test support for the link panes: a small app around notes kept in memory, a metadata cache that
// parses them with the shared parser, and Markdown views that can be opened on them. Not imported
// by application code.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Events, MarkdownView, TFile } from '@obsidian';
import type * as O from 'obsidian';
import { extractMetadata } from '@shared/markdown/metadata.ts';

export class PaneVault extends Events {
  texts = new Map<string, string>();
  files = new Map<string, TFile>();
  /** Paths written through `process`, in order. */
  writes: string[] = [];
  private clock = 1000;
  metadataCache: PaneMetadataCache | null = null;

  add(path: string, text: string): TFile {
    const file = new TFile(this as any, path);
    const time = this.clock++;
    file.stat = { ctime: time, mtime: time, size: text.length };
    this.files.set(path, file);
    this.texts.set(path, text);
    this.trigger('create', file);
    return file;
  }

  getFiles(): TFile[] {
    return [...this.files.values()];
  }
  getMarkdownFiles(): TFile[] {
    return this.getFiles().filter((file) => file.extension === 'md');
  }
  getAbstractFileByPath(path: string): TFile | null {
    return this.files.get(path) ?? null;
  }
  async cachedRead(file: O.TFile): Promise<string> {
    return this.texts.get(file.path) ?? '';
  }
  async read(file: O.TFile): Promise<string> {
    return this.texts.get(file.path) ?? '';
  }

  /** A change made elsewhere (another device, an agent): the file and its index change. */
  externalWrite(file: O.TFile, text: string): void {
    this.texts.set(file.path, text);
    (file as TFile).stat = { ...file.stat, mtime: this.clock++, size: text.length };
    this.trigger('modify', file);
    this.metadataCache?.reindex(file);
  }

  async process(file: O.TFile, fn: (data: string) => string): Promise<string> {
    const text = this.texts.get(file.path) ?? '';
    const next = fn(text);
    if (next === text) return next;
    this.writes.push(file.path);
    this.externalWrite(file, next);
    return next;
  }
}

export class PaneMetadataCache extends Events {
  private parsed = new Map<string, { text: string; cache: any }>();

  constructor(private vault: PaneVault) {
    super();
    vault.metadataCache = this;
  }

  getFileCache(file: O.TFile): any {
    const text = this.vault.texts.get(file.path);
    if (text === undefined || file.extension !== 'md') return null;
    const known = this.parsed.get(file.path);
    if (known && known.text === text) return known.cache;
    const cache = extractMetadata(text);
    this.parsed.set(file.path, { text, cache });
    return cache;
  }

  getAllPropertyInfos(): Record<string, unknown> {
    return {};
  }

  getFirstLinkpathDest(linkpath: string): O.TFile | null {
    return this.vault.getMarkdownFiles().find((file) => file.basename.toLowerCase() === linkpath.toLowerCase()) ?? null;
  }

  reindex(file: O.TFile): void {
    const text = this.vault.texts.get(file.path) ?? '';
    this.trigger('changed', file, text, this.getFileCache(file));
    this.trigger('resolved');
  }
}

/** A Markdown view on a note with its own text, the way an open editor holds unsaved typing. */
export interface FakeMarkdownView extends MarkdownView {
  text: string;
}

export function fakeMarkdownView(file: O.TFile, text: string): FakeMarkdownView {
  const view = Object.create(MarkdownView.prototype) as FakeMarkdownView;
  const editor = {
    offsetToPos: (offset: number) => offset,
    replaceRange: (insert: string, from: number, to: number) => {
      view.text = view.text.slice(0, from) + insert + view.text.slice(to);
    },
  };
  Object.defineProperties(view, {
    text: { value: text, writable: true },
    file: { value: file, writable: true },
    editor: { value: editor },
    getViewData: { value: () => view.text },
    getMode: { value: () => 'source' },
  });
  return view;
}

export class PaneWorkspace extends Events {
  leaves: Array<{ view: unknown; activeTime: number }> = [];
  activeFile: O.TFile | null = null;

  getLeavesOfType(type: string): Array<{ view: unknown }> {
    return type === 'markdown' ? this.leaves.filter((leaf) => leaf.view instanceof MarkdownView) : [];
  }
  getActiveFile(): O.TFile | null {
    return this.activeFile;
  }
  requestSaveLayout(): void {}
  setActiveLeaf(): void {}

  /** Opens a Markdown view on `file` and makes it the main area's note. */
  open(file: O.TFile, text: string): FakeMarkdownView {
    const view = fakeMarkdownView(file, text);
    this.leaves.push({ view, activeTime: this.leaves.length + 1 });
    this.activeFile = file;
    this.trigger('file-open', file);
    return view;
  }
}

export interface PaneApp {
  app: any;
  vault: PaneVault;
  metadataCache: PaneMetadataCache;
  workspace: PaneWorkspace;
}

export function createPaneApp(notes: Record<string, string> = {}): PaneApp {
  const vault = new PaneVault();
  const metadataCache = new PaneMetadataCache(vault);
  const workspace = new PaneWorkspace();
  for (const [path, text] of Object.entries(notes)) vault.add(path, text);
  const app: any = {
    vault,
    metadataCache,
    workspace,
    fileManager: {
      generateMarkdownLink: (file: O.TFile, _source: string, _subpath?: string, alias?: string) => (alias ? `[[${file.basename}|${alias}]]` : `[[${file.basename}]]`),
    },
  };
  return { app, vault, metadataCache, workspace };
}

/** A leaf for a view under test: only what `View` reads from it. */
export function fakeLeaf(app: unknown): O.WorkspaceLeaf {
  return { app, updateHeader: () => {} } as unknown as O.WorkspaceLeaf;
}

/** Waits for timers and pending promise callbacks to run. */
export function flush(ms: number = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
