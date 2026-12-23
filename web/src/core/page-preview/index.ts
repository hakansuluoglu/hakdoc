// Page preview: a popover with the linked note for a hovered link (`hover-link` events from the
// reading view, the editor, the side panes and plugins), and the same preview as a sheet for a
// long press where there is no hover.
import type * as O from 'obsidian';
import { ButtonComponent, HoverPopover, Keymap, Modal, Platform, Plugin, PluginSettingTab, PopoverState, Setting } from '@obsidian';
import { asInternal, type HoverLinkEvent, type InternalPluginDefinition } from '@obsidian/internal';
import { onLongPress } from '../backlink/kit/long-press';
import { PreviewContent } from './content';
import { STRINGS } from './strings';

type HoverLinkInfo = HoverLinkEvent;

type Sources = Record<string, O.HoverLinkSource>;

/** Sources the host triggers itself; they exist whether or not anything registered them. */
const BUILT_IN_SOURCES: Sources = {
  preview: { display: STRINGS.sourceReading, defaultMod: false },
  editor: { display: STRINGS.sourceEditing, defaultMod: true },
};

/**
 * The reference's defaults for the sources its own panes use (vault-format §1.7). A pane that
 * triggers `hover-link` under one of these ids without registering it still gets the right rule;
 * a registered source brings its own default. Any other unregistered id asks for nothing.
 */
const DEFAULT_MOD: Record<string, boolean> = {
  preview: false,
  editor: true,
  search: true,
  'tab-header': true,
  'file-explorer': true,
  properties: true,
  bookmarks: true,
  outline: true,
  bases: true,
  graph: true,
};

/** Elements a long press previews: rendered links, links in the editor, note rows of the link panes. */
const LONG_PRESS_TARGETS = 'a.internal-link, .cm-hmd-internal-link, .cm-underline, .search-result-file-title, .outgoing-link-item';
/** A tap produces mouse events too; within this time after a touch they are not a hover. */
const TOUCH_GRACE = 1000;

/** Whether two elements are the same link: equal, or one inside the other. */
function sameLink(a: HTMLElement | null | undefined, b: HTMLElement | null | undefined): boolean {
  return !!a && !!b && (a === b || a.contains(b) || b.contains(a));
}

class PreviewSheet extends Modal {
  private content: PreviewContent | null = null;

  constructor(
    app: O.App,
    private info: { linktext: string; sourcePath: string },
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('mod-page-preview');
    const content = new PreviewContent(this.app, this.contentEl, this.info, () => this.close());
    this.content = content;
    content.load();
    this.titleEl.setText(content.title);
    // The button sits in the dialog's own button row, as in every other dialog, not in a settings row.
    new ButtonComponent(this.modalEl.createDiv({ cls: 'modal-button-container' }))
      .setButtonText(STRINGS.openButton)
      .setCta()
      .onClick(() => content.open(null));
    void content.ready.then(() => this.titleEl.setText(content.title));
  }

  onClose(): void {
    this.content?.unload();
    this.content = null;
    this.contentEl.empty();
  }
}

class PagePreviewPlugin extends Plugin {
  declare options: Record<string, boolean>;
  private lastTouch = 0;
  /** Set while a long press replays the hover of its target; the next `hover-link` opens a sheet. */
  private pressing: { handled: boolean } | null = null;
  /** A hover that waits for the modifier key. */
  private waiting: { info: HoverLinkInfo; stop(): void } | null = null;

  async onload(): Promise<void> {
    const { workspace } = asInternal(this.app);
    for (const [id, source] of Object.entries(BUILT_IN_SOURCES)) {
      if (!workspace.hoverLinkSources?.[id]) this.registerHoverLinkSource(id, source);
    }
    this.registerEvent(workspace.on('hover-link', (info) => this.onHoverLink(info)));
    this.registerDomEvent(document, 'touchstart', () => (this.lastTouch = Date.now()), { capture: true, passive: true });
    this.registerDomEvent(document, 'touchend', () => (this.lastTouch = Date.now()), { capture: true, passive: true });
    this.register(onLongPress(document, LONG_PRESS_TARGETS, (target, point, evt) => this.onLongPress(target, point, evt)));
    this.register(() => this.stopWaiting());
    this.addSettingTab(new PagePreviewSettingTab(this.app, this));
  }

  sources(): Sources {
    const registered = asInternal(this.app).workspace.hoverLinkSources ?? {};
    return { ...BUILT_IN_SOURCES, ...registered };
  }

  /** Whether previews from this source wait for the modifier key. */
  requiresMod(source: string): boolean {
    const chosen = this.options?.[source];
    if (typeof chosen === 'boolean') return chosen;
    const registered = asInternal(this.app).workspace.hoverLinkSources?.[source];
    return registered?.defaultMod ?? DEFAULT_MOD[source] ?? false;
  }

  async setRequiresMod(source: string, value: boolean): Promise<void> {
    this.options = { ...this.options, [source]: value };
    await this.saveData(this.options);
  }

  // --- Hover ----------------------------------------------------------------------------------------

  private onHoverLink(info: HoverLinkInfo): void {
    if (!info || typeof info.linktext !== 'string' || !info.hoverParent) return;
    if (this.pressing) {
      this.pressing.handled = true;
      this.openSheet(info.linktext, info.sourcePath ?? '');
      return;
    }
    const targetEl = info.targetEl;
    if (!targetEl || !targetEl.isConnected) return;
    // The mouse events a tap produces are no hover.
    if (Date.now() - this.lastTouch < TOUCH_GRACE) return;
    // The editor reports the link again for every element the pointer crosses inside it: one
    // popover per link is enough.
    const current = info.hoverParent.hoverPopover as (O.HoverPopover & { targetEl?: HTMLElement | null }) | null;
    if (current && current.state !== PopoverState.Hidden && sameLink(current.targetEl, targetEl)) return;
    if (this.requiresMod(info.source) && !Keymap.isModifier(info.event, 'Mod')) {
      this.waitForMod(info);
      return;
    }
    this.stopWaiting();
    this.openPopover(info);
  }

  /** The pointer rests on a link whose source wants the modifier: open as soon as it is pressed. */
  private waitForMod(info: HoverLinkInfo): void {
    if (this.waiting && sameLink(this.waiting.info.targetEl, info.targetEl)) return;
    this.stopWaiting();
    const targetEl = info.targetEl as HTMLElement;
    const doc = targetEl.ownerDocument;
    const onKey = (evt: KeyboardEvent): void => {
      if (evt.key !== (Platform.isMacOS ? 'Meta' : 'Control')) return;
      const waiting = this.waiting;
      this.stopWaiting();
      if (waiting && targetEl.isConnected) this.openPopover(waiting.info, 0);
    };
    const onLeave = (): void => this.stopWaiting();
    doc.addEventListener('keydown', onKey, true);
    targetEl.addEventListener('mouseleave', onLeave);
    this.waiting = {
      info,
      stop: () => {
        doc.removeEventListener('keydown', onKey, true);
        targetEl.removeEventListener('mouseleave', onLeave);
      },
    };
  }

  private stopWaiting(): void {
    this.waiting?.stop();
    this.waiting = null;
  }

  private openPopover(info: HoverLinkInfo, waitTime?: number): void {
    const popover = new HoverPopover(info.hoverParent, info.targetEl, waitTime);
    popover.hoverEl.addClass('mod-page-preview');
    const content = new PreviewContent(this.app, popover.hoverEl, { linktext: info.linktext, sourcePath: info.sourcePath ?? '' }, () => popover.hide());
    popover.addChild(content);
    void content.ready.then(() => {
      popover.hoverEl.addClass('is-loaded');
      // The content decides the height; the popover is placed again once it is known.
      (popover as O.HoverPopover & { position?(): void }).position?.();
    });
  }

  // --- Touch ----------------------------------------------------------------------------------------

  private onLongPress(target: HTMLElement, point: { x: number; y: number }, evt: TouchEvent): void {
    // Each surface already knows how to turn a hovered element into a link text: replay the hover
    // and take the `hover-link` it produces.
    const pressing = { handled: false };
    this.pressing = pressing;
    try {
      const origin = evt.target instanceof Element && evt.target.isConnected ? evt.target : target;
      origin.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, view: window }));
    } finally {
      this.pressing = null;
    }
    if (pressing.handled) return;
    // Markdown a plugin rendered into its own element has links and no hover handling.
    const link = target.closest('a.internal-link');
    const linktext = link?.getAttribute('data-href') ?? link?.getAttribute('href');
    if (linktext) this.openSheet(linktext, this.app.workspace.getActiveFile()?.path ?? '');
  }

  private openSheet(linktext: string, sourcePath: string): void {
    // Lifting the finger must not put a caret or a selection where the press was.
    window.getSelection()?.removeAllRanges();
    new PreviewSheet(this.app, { linktext, sourcePath }).open();
  }
}

class PagePreviewSettingTab extends PluginSettingTab {
  constructor(
    app: O.App,
    private owner: PagePreviewPlugin,
  ) {
    super(app, owner);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName(STRINGS.settingsHeading)
      .setDesc(STRINGS.settingsIntro(Platform.isMacOS ? STRINGS.modKeyMac : STRINGS.modKeyOther))
      .setHeading();
    const sources = this.owner.sources();
    for (const id of Object.keys(sources).sort((a, b) => (sources[a]?.display ?? a).localeCompare(sources[b]?.display ?? b))) {
      new Setting(containerEl)
        .setName(STRINGS.settingName(sources[id]?.display ?? id))
        .addToggle((toggle) => toggle.setValue(this.owner.requiresMod(id)).onChange((value) => void this.owner.setRequiresMod(id, value)));
    }
  }

}

const definition: InternalPluginDefinition = {
  id: 'page-preview',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new PagePreviewPlugin(app, manifest),
};
export default definition;
