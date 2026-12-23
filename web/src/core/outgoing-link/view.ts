// The outgoing-links pane (design/compat/dom-and-css.md §4.3): what the note in the main area links
// to, read from its live text, and the names of other notes it mentions without linking them.
import type * as O from 'obsidian';
import { ItemView, Keymap, TFile, getIcon, getLinkpath, parseFrontMatterAliases, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { NoteFollower, editNoteText, findMarkdownLeaf, readLiveText } from '../backlink/kit/active-note';
import { lineContext } from '../backlink/kit/context';
import { excludedRanges, findMentions, findMentionsInText, type Mention } from '../backlink/kit/mentions';
import { ResultTree, openNoteFromPane, type ResultEntry, type ResultMatch } from '../backlink/kit/result-tree';
import { compareNames } from '../backlink/kit/sort';
import { asButton, enableTreeKeyboard, refreshTreeTabStop } from '../backlink/kit/tree';
import { collectOutgoing, firstWord, lineNumbers, outgoingSignature, wordsOf, type OutgoingLink } from './model';
import { STRINGS } from './strings';

export const OUTGOING_VIEW_TYPE = 'outgoing-link';
export const OUTGOING_HOVER_SOURCE = 'outgoing-link';

interface OutgoingState {
  linksCollapsed: boolean;
  unlinkedCollapsed: boolean;
}

/** Names shorter than this are not looked for: a note called "A" would match every sentence. */
const MIN_NAME_LENGTH = 3;
const NAMES_PER_PASS = 400;

interface NameEntry {
  /** As written, trimmed. */
  name: string;
  /** Lower-cased. */
  key: string;
  /** Lower-cased first word, `null` for a name that starts with another character. */
  first: string | null;
  /** The notes that have this name or alias, in vault order. */
  owners: O.TFile[];
}

export class OutgoingLinkView extends ItemView {
  hoverPopover: O.HoverPopover | null = null;
  private paneEl: HTMLElement;
  private linksHeaderEl: HTMLElement;
  private linksCountEl: HTMLElement;
  private linksEl: HTMLElement;
  private linksEmptyEl: HTMLElement;
  private unlinkedHeaderEl: HTMLElement;
  private unlinkedCountEl: HTMLElement;
  private unlinked: ResultTree;
  private follower: NoteFollower;
  private state: OutgoingState = { linksCollapsed: false, unlinkedCollapsed: true };
  private links: OutgoingLink[] = [];
  private signature: string | null = null;
  private text = '';
  private generation = 0;
  private unlinkedGeneration = 0;
  /** Text that arrived while the pane was hidden; read when it is shown again. */
  private unseenText: string | null = null;
  private unlinkedSignature: string | null = null;
  /** `text` and its metadata, parsed once for each text. */
  private parsed: { text: string; meta: ReturnType<typeof extractMetadata> } | null = null;
  /** The names and aliases of every note, built again only after one of them changed. */
  private nameTable: NameEntry[] | null = null;
  /** The aliases of each note as the name table has them, to tell a save that changes them. */
  private tableAliases = new Map<string, string>();

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'links-going-out';
    this.navigation = false;
    this.paneEl = this.contentEl.createDiv({ cls: 'outgoing-link-pane node-insert-event' });

    const links = this.createHeader(STRINGS.links, () => this.toggle('linksCollapsed'));
    this.linksHeaderEl = links.headerEl;
    this.linksCountEl = links.countEl;
    this.linksEl = this.paneEl.createDiv({ cls: 'search-result-container' });
    this.linksEmptyEl = this.linksEl.createDiv({ cls: 'search-empty-state' });

    const unlinked = this.createHeader(STRINGS.unlinkedMentions, () => this.toggle('unlinkedCollapsed'));
    this.unlinkedHeaderEl = unlinked.headerEl;
    this.unlinkedCountEl = unlinked.countEl;
    this.unlinked = this.addChild(
      new ResultTree(this.paneEl, {
        app: this.app,
        hoverSource: OUTGOING_HOVER_SOURCE,
        hoverParent: this,
        emptyText: STRINGS.noUnlinked,
        loadingText: STRINGS.loading,
        // A hit is a place in the followed note; the title is the note that could be linked.
        openNote: (file, line, evt) => {
          const current = this.follower.file;
          if (line !== null && current) this.openLine(current, line);
          else openNoteFromPane(this.app, file, null, evt);
        },
      }),
    );

    this.follower = new NoteFollower(this.app, this, {
      onFile: (file) => void this.loadFile(file),
      onText: (file, text) => {
        // Parsing a long note on every pause in typing is wasted on a pane nobody sees.
        if (this.containerEl.offsetParent === null) this.unseenText = text;
        else this.setText(file, text);
      },
      onRename: () => this.updateHeader(),
    });
    this.applyState();
  }

  getViewType(): string {
    return OUTGOING_VIEW_TYPE;
  }

  getDisplayText(): string {
    const file = this.follower.file;
    return file ? STRINGS.titleOf(file.basename) : STRINGS.name;
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const input = state as Partial<OutgoingState>;
      if (typeof input.linksCollapsed === 'boolean') this.state.linksCollapsed = input.linksCollapsed;
      if (typeof input.unlinkedCollapsed === 'boolean') this.state.unlinkedCollapsed = input.unlinkedCollapsed;
      this.applyState();
      if (!this.state.unlinkedCollapsed) void this.computeUnlinked();
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    const { metadataCache, vault } = this.app;
    this.register(enableTreeKeyboard(this.paneEl));
    this.registerDomEvent(this.linksEl, 'click', (evt) => this.onLinkClick(evt));
    this.registerDomEvent(this.linksEl, 'auxclick', (evt) => {
      if (evt.button === 1) this.onLinkClick(evt);
    });
    this.registerDomEvent(this.linksEl, 'mouseover', (evt) => this.onLinkHover(evt));
    this.registerDomEvent(this.linksEl, 'dragstart', (evt) => this.onLinkDrag(evt));
    // A note that was created, renamed or removed changes what the links resolve to.
    const reresolve = (): void => this.renderLinks(false);
    this.registerEvent(metadataCache.on('resolved', reresolve));
    this.registerEvent(vault.on('rename', reresolve));
    const forgetNames = (): void => {
      this.nameTable = null;
    };
    this.registerEvent(
      metadataCache.on('changed', (file) => {
        if (this.nameTable && this.tableAliases.get(file.path) !== this.aliasesOf(file).join('\n')) forgetNames();
      }),
    );
    this.registerEvent(metadataCache.on('deleted', forgetNames));
    // Notes the index takes from its store at start-up announce nothing but the end of that pass.
    this.registerEvent(asInternal(this.app).metadataCache.on('finished', forgetNames));
    this.registerEvent(vault.on('create', forgetNames));
    this.registerEvent(vault.on('delete', forgetNames));
    this.registerEvent(vault.on('rename', forgetNames));
    this.follower.start();
  }

  /** The leaf calls this when the pane comes on show (its tab is selected, its drawer opens). */
  onResize(): void {
    const text = this.unseenText;
    const file = this.follower.file;
    if (text === null || !file) return;
    this.unseenText = null;
    this.setText(file, text);
  }

  private createHeader(title: string, toggle: () => void): { headerEl: HTMLElement; countEl: HTMLElement } {
    const headerEl = this.paneEl.createDiv({ cls: 'tree-item-self is-clickable', attr: { 'data-tooltip-position': 'left' } });
    asButton(headerEl, title);
    const iconEl = headerEl.createSpan({ cls: 'tree-item-icon collapse-icon' });
    const triangle = getIcon('right-triangle');
    if (triangle) iconEl.appendChild(triangle);
    headerEl.createDiv({ cls: 'tree-item-inner', text: title });
    const countEl = headerEl.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tree-item-flair' });
    headerEl.addEventListener('click', toggle);
    return { headerEl, countEl };
  }

  private toggle(key: keyof OutgoingState): void {
    this.state[key] = !this.state[key];
    this.applyState();
    this.app.workspace.requestSaveLayout();
    if (key === 'unlinkedCollapsed' && !this.state.unlinkedCollapsed) void this.computeUnlinked();
  }

  private applyState(): void {
    const apply = (headerEl: HTMLElement, bodyEl: HTMLElement, collapsed: boolean): void => {
      headerEl.toggleClass('is-collapsed', collapsed);
      headerEl.setAttribute('aria-expanded', String(!collapsed));
      headerEl.querySelector('.collapse-icon')?.classList.toggle('is-collapsed', collapsed);
      bodyEl.style.display = collapsed ? 'none' : '';
    };
    apply(this.linksHeaderEl, this.linksEl, this.state.linksCollapsed);
    apply(this.unlinkedHeaderEl, this.unlinked.containerEl, this.state.unlinkedCollapsed);
  }

  private updateHeader(): void {
    (this.leaf as O.WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.();
  }

  // --- Links ----------------------------------------------------------------------------------------

  private async loadFile(file: O.TFile | null): Promise<void> {
    const generation = ++this.generation;
    this.unseenText = null;
    this.updateHeader();
    this.unlinkedGeneration++;
    this.unlinkedSignature = null;
    this.unlinkedCountEl.setText('');
    this.unlinked.setEntries([]);
    if (!file || file.extension !== 'md') {
      this.text = '';
      this.links = [];
      this.signature = null;
      this.renderLinks(true);
      return;
    }
    let text = '';
    try {
      text = await readLiveText(this.app, file);
    } catch {
      text = '';
    }
    if (generation !== this.generation) return;
    this.signature = null;
    this.setText(file, text);
  }

  private setText(file: O.TFile, text: string): void {
    this.text = text;
    this.renderLinks(false);
    if (!this.state.unlinkedCollapsed) void this.computeUnlinked();
    void file;
  }

  /** Rebuilds the rows only when the targets (or what they resolve to) changed. */
  private renderLinks(force: boolean): void {
    const file = this.follower.file;
    const isNote = !!file && file.extension === 'md';
    if (isNote) {
      const meta = this.metadata();
      const refs = [...(meta.links ?? []), ...(meta.embeds ?? []), ...(meta.frontmatterLinks ?? [])];
      this.links = collectOutgoing(refs, (linkpath) => this.app.metadataCache.getFirstLinkpathDest(getLinkpath(linkpath), file.path)?.path ?? null);
    } else {
      this.links = [];
    }
    const signature = `${file?.path ?? ''}\u0003${outgoingSignature(this.links)}`;
    if (!force && signature === this.signature) return;
    this.signature = signature;

    const scrollTop = this.paneEl.scrollTop;
    const focusedKey = this.focusedKey();
    for (const row of Array.from(this.linksEl.querySelectorAll('.outgoing-link-item'))) row.remove();
    this.linksCountEl.setText(isNote ? String(this.links.length) : '');
    for (const link of this.links) this.createLinkRow(link);
    const message = !isNote ? STRINGS.noFile : this.links.length === 0 ? STRINGS.noLinks : '';
    this.linksEmptyEl.setText(message);
    this.linksEmptyEl.toggle(message !== '');
    refreshTreeTabStop(this.paneEl);
    this.paneEl.scrollTop = scrollTop;
    if (focusedKey !== null) {
      for (const row of Array.from(this.linksEl.querySelectorAll<HTMLElement>('.outgoing-link-item'))) {
        if (row.dataset.key === focusedKey) row.focus({ preventScroll: true });
      }
    }
  }

  private metadata(): ReturnType<typeof extractMetadata> {
    if (this.parsed === null || this.parsed.text !== this.text) this.parsed = { text: this.text, meta: extractMetadata(this.text) };
    return this.parsed.meta;
  }

  private focusedKey(): string | null {
    const active = this.containerEl.ownerDocument.activeElement;
    return active instanceof HTMLElement && this.linksEl.contains(active) ? (active.closest<HTMLElement>('.outgoing-link-item')?.dataset.key ?? null) : null;
  }

  private createLinkRow(link: OutgoingLink): void {
    const target = link.path === null ? null : this.app.vault.getAbstractFileByPath(link.path);
    const resolved = target instanceof TFile;
    const row = this.linksEl.createDiv({ cls: 'tree-item-self is-clickable outgoing-link-item', attr: { tabindex: '-1' } });
    row.dataset.key = link.key;
    if (resolved) row.setAttribute('draggable', 'true');
    else row.setAttribute('aria-label', `${link.linkpath}: ${STRINGS.notCreated}`);
    row.toggleClass('is-unresolved', !resolved);
    const iconEl = row.createSpan({ cls: 'tree-item-icon' });
    setIcon(iconEl, resolved ? 'lucide-link' : 'lucide-file-plus');
    const innerEl = row.createDiv({ cls: 'tree-item-inner' });
    const name = resolved ? (target.extension === 'md' ? target.basename : target.name) : link.linkpath;
    innerEl.createDiv({ cls: 'tree-item-inner-text', text: name, attr: { dir: 'auto' } });
    const folder = resolved && target.parent && target.parent.path !== '/' ? target.parent.path : '';
    if (folder) innerEl.createDiv({ cls: 'tree-item-inner-subtext', text: folder, attr: { dir: 'auto' } });
    if (link.count > 1) {
      const flairEl = row.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tree-item-flair', text: String(link.count) });
      flairEl.setAttribute('aria-label', STRINGS.timesLinked(link.count));
    }
  }

  private linkOf(target: EventTarget | null): { link: OutgoingLink; row: HTMLElement } | null {
    const row = target instanceof Element ? target.closest<HTMLElement>('.outgoing-link-item') : null;
    const link = row ? this.links.find((item) => item.key === row.dataset.key) : undefined;
    return row && link ? { row, link } : null;
  }

  private onLinkClick(evt: MouseEvent): void {
    const hit = this.linkOf(evt.target);
    const file = this.follower.file;
    if (!hit || !file) return;
    const newLeaf = evt.button === 1 ? 'tab' : Keymap.isModEvent(evt);
    // For a link that does not resolve this creates the note, like a click on the link itself.
    void this.app.workspace.openLinkText(hit.link.path ?? hit.link.linkpath, file.path, newLeaf, { active: true });
  }

  private onLinkHover(evt: MouseEvent): void {
    const hit = this.linkOf(evt.target);
    const file = this.follower.file;
    if (!hit || !file || hit.link.path === null) return;
    if (evt.relatedTarget instanceof Node && hit.row.contains(evt.relatedTarget)) return;
    this.app.workspace.trigger('hover-link', {
      event: evt,
      source: OUTGOING_HOVER_SOURCE,
      hoverParent: this,
      targetEl: hit.row,
      linktext: hit.link.path,
      sourcePath: file.path,
    });
  }

  private onLinkDrag(evt: DragEvent): void {
    const hit = this.linkOf(evt.target);
    if (!hit || hit.link.path === null) return;
    const manager = (this.app as O.App & { dragManager?: { dragLink(evt: DragEvent, linktext: string): unknown; onDragStart(evt: DragEvent, draggable: unknown): void } }).dragManager;
    try {
      manager?.onDragStart(evt, manager.dragLink(evt, hit.link.linkpath));
    } catch (error) {
      console.error(error);
    }
  }

  private openLine(file: O.TFile, line: number): void {
    const leaf = findMarkdownLeaf(this.app, file) ?? this.app.workspace.getLeaf(false);
    void leaf.openFile(file, { active: true, eState: { line } });
  }

  // --- Unlinked mentions ----------------------------------------------------------------------------

  /** Looks for the names and aliases of the other notes in this note's text. Runs while the section is unfolded. */
  private async computeUnlinked(): Promise<void> {
    const file = this.follower.file;
    const generation = ++this.unlinkedGeneration;
    if (!file || file.extension !== 'md') {
      this.unlinked.setEntries([]);
      return;
    }
    const text = this.text;
    const lower = text.toLocaleLowerCase();
    const words = wordsOf(text);
    // Name → the note it stands for; a name shared by two notes goes to the first other one.
    const owners = new Map<string, O.TFile>();
    const names: string[] = [];
    for (const entry of this.names()) {
      // A name that starts with a word can only be mentioned where that word is; the look through
      // the whole text is left for the few names that pass.
      if (entry.first !== null && !words.has(entry.first)) continue;
      const owner = entry.owners.find((other) => other !== file);
      if (!owner || !lower.includes(entry.key)) continue;
      owners.set(entry.key, owner);
      names.push(entry.name);
    }
    const exclude = excludedRanges(this.metadata());
    const found = new Map<O.TFile, Mention[]>();
    for (let start = 0; start < names.length; start += NAMES_PER_PASS) {
      for (const mention of findMentions(text, names.slice(start, start + NAMES_PER_PASS), exclude)) {
        const owner = owners.get(mention.name.toLocaleLowerCase());
        if (!owner) continue;
        const list = found.get(owner);
        if (list) list.push(mention);
        else found.set(owner, [mention]);
      }
      // Thousands of names: let the page breathe between passes.
      if (start + NAMES_PER_PASS < names.length) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      if (generation !== this.unlinkedGeneration) return;
    }
    const targets = Array.from(found.keys()).sort((a, b) => compareNames(a.basename, b.basename) || compareNames(a.path, b.path));
    let total = 0;
    for (const mentions of found.values()) total += mentions.length;
    // Typing elsewhere in the note changes nothing a row shows: leave the list alone then.
    const lines = lineNumbers(text, Array.from(found.values()).flatMap((mentions) => mentions.map((mention) => mention.from)));
    const signature = targets.map((target) => `${target.path}\u0001${(found.get(target) ?? []).map((mention) => `${mention.text}@${lines.get(mention.from)}`).join(',')}`).join('\u0002');
    if (signature === this.unlinkedSignature && !this.unlinked.isEmpty) return;
    this.unlinkedSignature = signature;
    this.unlinkedCountEl.setText(String(total));
    const paneScroll = this.paneEl.scrollTop;
    this.unlinked.setEntries(
      targets.map((target): ResultEntry => {
        const mentions = (found.get(target) ?? []).sort((a, b) => a.from - b.from);
        return { file: target, count: mentions.length, load: async () => mentions.map((mention) => this.mentionMatch(file, target, text, mention)) };
      }),
    );
    this.paneEl.scrollTop = paneScroll;
  }

  /** The names and aliases of every note, from the table while no note or alias changed. */
  private names(): NameEntry[] {
    if (this.nameTable) return this.nameTable;
    const byKey = new Map<string, NameEntry>();
    this.tableAliases.clear();
    for (const other of this.app.vault.getMarkdownFiles()) {
      const aliases = this.aliasesOf(other);
      this.tableAliases.set(other.path, aliases.join('\n'));
      for (const raw of [other.basename, ...aliases]) {
        const name = raw.trim();
        const key = name.toLocaleLowerCase();
        if (key.length < MIN_NAME_LENGTH) continue;
        const entry = byKey.get(key);
        if (!entry) byKey.set(key, { name, key, first: firstWord(name), owners: [other] });
        else if (entry.owners[entry.owners.length - 1] !== other) entry.owners.push(other);
      }
    }
    this.nameTable = Array.from(byKey.values());
    return this.nameTable;
  }

  private aliasesOf(file: O.TFile): string[] {
    return parseFrontMatterAliases(this.app.metadataCache.getFileCache(file)?.frontmatter ?? null) ?? [];
  }

  private mentionMatch(file: O.TFile, target: O.TFile, text: string, mention: Mention): ResultMatch {
    return {
      ...lineContext(text, [[mention.from, mention.to]]),
      action: { label: STRINGS.linkTooltip, icon: 'lucide-link', run: () => this.linkMention(file, target, mention) },
    };
  }

  private async linkMention(file: O.TFile, target: O.TFile, mention: Mention): Promise<void> {
    await editNoteText(this.app, file, (text) => {
      let from = mention.from;
      if (text.slice(from, from + mention.text.length) !== mention.text) {
        const again = findMentionsInText(text, [mention.text]).sort((a, b) => Math.abs(a.from - mention.from) - Math.abs(b.from - mention.from))[0];
        if (!again) return null;
        from = again.from;
      }
      const alias = mention.text === target.basename ? undefined : mention.text;
      const link = this.app.fileManager.generateMarkdownLink(target, file.path, undefined, alias);
      return text.slice(0, from) + link + text.slice(from + mention.text.length);
    });
    // The edit comes back through the follower when the note is open; a closed note is re-read here.
    if (this.follower.file === file) this.setText(file, await readLiveText(this.app, file));
  }
}
