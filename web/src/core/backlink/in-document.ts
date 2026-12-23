// "Backlinks in document": the backlinks of a note at the bottom of the note itself, in the
// `.embedded-backlinks` element every Markdown view carries (design/compat/dom-and-css.md §4.3).
import type * as O from 'obsidian';
import { Component, MarkdownView } from '@obsidian';
import { BacklinkPane } from './view';

interface Footer {
  component: Component;
  pane: BacklinkPane;
}

/** What this module uses of a Markdown view beyond the typings. */
interface MarkdownViewParts {
  backlinksEl?: HTMLElement;
  showBacklinks?: boolean;
  previewMode?: { footerEl?: HTMLElement };
  editMode?: { sizerEl?: HTMLElement };
}

export class InDocumentBacklinks extends Component {
  private footers = new Map<MarkdownView, Footer>();
  /** Views whose footer was switched by hand; they no longer follow the default. */
  private decided = new WeakSet<MarkdownView>();

  constructor(
    private app: O.App,
    private showByDefault: () => boolean,
  ) {
    super();
  }

  onload(): void {
    const { workspace } = this.app;
    this.registerEvent(workspace.on('layout-change', () => this.sync()));
    this.registerEvent(workspace.on('file-open', () => this.sync()));
    this.registerEvent(workspace.on('active-leaf-change', () => this.sync()));
    workspace.onLayoutReady(() => this.sync());
    this.register(() => {
      for (const view of Array.from(this.footers.keys())) this.remove(view);
    });
  }

  isShown(view: MarkdownView): boolean {
    const shown = !!(view as unknown as MarkdownViewParts).showBacklinks;
    return this.decided.has(view) ? shown : shown || this.showByDefault();
  }

  toggle(view: MarkdownView): void {
    const next = !this.isShown(view);
    this.decided.add(view);
    (view as unknown as MarkdownViewParts).showBacklinks = next;
    this.app.workspace.requestSaveLayout();
    this.sync();
  }

  /** Brings every open note's footer in line with its switch, its file and its mode. */
  sync(): void {
    const open = new Set<MarkdownView>();
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      open.add(view);
      if (this.isShown(view) && view.file) this.mount(view);
      else this.remove(view);
    }
    for (const view of Array.from(this.footers.keys())) if (!open.has(view)) this.remove(view);
  }

  private mount(view: MarkdownView): void {
    const parts = view as unknown as MarkdownViewParts;
    const el = parts.backlinksEl;
    if (!el) return;
    let footer = this.footers.get(view);
    if (!footer) {
      el.empty();
      const component = this.addChild(new Component());
      const pane = new BacklinkPane(this.app, component, el, view as unknown as O.HoverParent);
      footer = { component, pane };
      this.footers.set(view, footer);
    }
    footer.pane.list.setFile(view.file);
    // The view keeps the element at the end of the editor; the reading view has a footer of its own.
    const home = view.getMode() === 'preview' ? parts.previewMode?.footerEl : parts.editMode?.sizerEl;
    if (home && el.parentElement !== home) home.appendChild(el);
    el.show();
  }

  private remove(view: MarkdownView): void {
    const footer = this.footers.get(view);
    if (!footer) return;
    this.footers.delete(view);
    this.removeChild(footer.component);
    const el = (view as unknown as MarkdownViewParts).backlinksEl;
    if (el) {
      el.empty();
      el.hide();
    }
  }
}
