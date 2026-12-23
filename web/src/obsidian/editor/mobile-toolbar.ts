// `app.mobileToolbar`: the formatting bar shown while an editor has focus (design/compat/
// dom-and-css.md §9, editor.md §3.6 and §9.1). Its buttons are the commands listed in the config
// key `mobileToolbarCommands`.
import type * as O from 'obsidian';
import { Platform } from '../base/platform';
import { setIcon } from '../icons/icons';
import { anyPhase } from '../internal';
import type { AppInternal, CommandInternal } from '../internal';
import { getEditorConfig } from './config';
import type * as I from './internal';

const strings = {
  label: 'Editing toolbar',
};

/** Icons for the commands of the default toolbar, used when a command object carries none. */
const FALLBACK_ICONS: Record<string, string> = {
  'editor:undo': 'lucide-undo-2',
  'editor:redo': 'lucide-redo-2',
  'editor:insert-wikilink': 'lucide-brackets',
  'editor:insert-embed': 'lucide-sticky-note',
  'editor:insert-tag': 'lucide-tag',
  'editor:attach-file': 'lucide-paperclip',
  'editor:set-heading': 'lucide-heading',
  'editor:toggle-bold': 'lucide-bold',
  'editor:toggle-italics': 'lucide-italic',
  'editor:toggle-strikethrough': 'lucide-strikethrough',
  'editor:toggle-highlight': 'lucide-highlighter',
  'editor:toggle-code': 'lucide-code-2',
  'editor:toggle-blockquote': 'lucide-quote',
  'editor:toggle-comments': 'lucide-percent',
  'editor:insert-link': 'lucide-link',
  'editor:toggle-bullet-list': 'lucide-list',
  'editor:toggle-numbered-list': 'lucide-list-ordered',
  'editor:toggle-checklist-status': 'lucide-check-square',
  'editor:indent-list': 'lucide-indent',
  'editor:unindent-list': 'lucide-outdent',
  'editor:configure-toolbar': 'lucide-settings-2',
  'editor:toggle-keyboard': 'lucide-keyboard',
};
const DEFAULT_ICON = 'lucide-terminal';
const HIDE_DELAY = 100;

type ToolbarCommand = CommandInternal & { editorIsActive?(editor: O.Editor): boolean };

interface EventSource {
  on?(name: string, callback: (...args: any[]) => unknown): O.EventRef;
}

export class MobileToolbar implements I.MobileToolbar {
  app: AppInternal;
  /** `div.mobile-toolbar`; attached to `.app-container` only while shown. */
  containerEl: HTMLElement;
  optionsContainerEl: HTMLElement;
  optionsListContainerEl: HTMLElement;
  optionsListEl: HTMLElement;
  isShown = false;
  /** The command ids of the buttons currently rendered, in order. */
  commandIds: string[] = [];

  private needsRebuild = true;
  private listening = false;
  private hideTimer: number | null = null;
  private viewport: VisualViewport | null = null;

  constructor(app: AppInternal) {
    this.app = app;
    const doc = activeDocument;
    this.containerEl = doc.createElement('div');
    this.containerEl.className = 'mobile-toolbar';
    this.containerEl.setAttribute('role', 'toolbar');
    this.containerEl.setAttribute('aria-label', strings.label);
    this.optionsContainerEl = this.containerEl.createDiv({ cls: 'mobile-toolbar-options-container' });
    this.optionsListContainerEl = this.optionsContainerEl.createDiv({ cls: 'mobile-toolbar-options-list-container mod-raised' });
    this.optionsListEl = this.optionsListContainerEl.createDiv({ cls: 'mobile-toolbar-options-list' });

    // Handlers live on the instance's own detached DOM, so nothing leaks before the first show.
    // Keeping the default of `mousedown` away is what leaves the focus (and the on-screen
    // keyboard) with the editor; `touchstart` is left alone on purpose, because preventing it would
    // also suppress the `click` and the horizontal scrolling of the list.
    this.containerEl.addEventListener('mousedown', this.onPress);
    this.containerEl.addEventListener('pointerdown', this.onPress);
    this.containerEl.addEventListener('click', this.onClick);
    this.containerEl.addEventListener('keydown', this.onKeyDown);
  }

  /** Re-evaluates visibility and the pressed state of the toggles. Kanban calls it on focus and blur of a card editor. */
  update(): void {
    if (this.shouldShow()) {
      this.cancelHide();
      this.show();
      return;
    }
    if (!this.isShown || this.hideTimer != null) return;
    // Focus moving from one editor to another passes through a moment without any focused editor.
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.shouldShow()) this.hide();
    }, HIDE_DELAY);
  }

  private activeEditor(): O.Editor | null {
    const workspace = anyPhase(this.app.workspace) as unknown as { activeEditor?: { editor?: O.Editor } | null } | undefined;
    return workspace?.activeEditor?.editor ?? null;
  }

  private shouldShow(): boolean {
    if (!Platform.isMobile) return false;
    let focused = false;
    try {
      focused = !!this.activeEditor()?.hasFocus();
    } catch {
      focused = false;
    }
    // A keyboard user who tabbed into the bar must not lose it.
    return focused || (this.isShown && this.containerEl.contains(this.containerEl.ownerDocument.activeElement));
  }

  private cancelHide(): void {
    if (this.hideTimer == null) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private show(): void {
    this.listen();
    if (this.needsRebuild) this.rebuild();
    if (!this.isShown) {
      const parent = this.app.dom?.appContainerEl ?? activeDocument.body;
      parent.appendChild(this.containerEl);
      this.containerEl.ownerDocument.body.classList.add('mod-toolbar-open');
      this.isShown = true;
      this.watchViewport();
    } else if (!this.containerEl.isConnected || this.containerEl.nextSibling) {
      // Something was appended after the bar: it stays the last child of the shell.
      (this.app.dom?.appContainerEl ?? activeDocument.body).appendChild(this.containerEl);
    }
    this.refreshPressed();
  }

  private hide(): void {
    this.cancelHide();
    if (!this.isShown) return;
    this.isShown = false;
    this.unwatchViewport();
    this.containerEl.ownerDocument.body.classList.remove('mod-toolbar-open');
    this.containerEl.remove();
  }

  /** Subscribes, once, to what can change the button list or the pressed state. */
  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    const invalidate = (): void => {
      this.needsRebuild = true;
      if (this.isShown) {
        this.rebuild();
        this.refreshPressed();
      }
    };
    (this.app.vault as unknown as EventSource | undefined)?.on?.('config-changed', (key: string) => {
      if (key == 'mobileToolbarCommands') invalidate();
    });
    (this.app.commands as unknown as EventSource | undefined)?.on?.('changed', invalidate);
    (anyPhase(this.app.workspace) as unknown as EventSource | undefined)?.on?.('editor-selection-change', () => {
      if (this.isShown) this.refreshPressed();
    });
  }

  private command(id: string): ToolbarCommand | undefined {
    const commands = this.app.commands as unknown as { findCommand?(id: string): ToolbarCommand | undefined; commands?: Record<string, ToolbarCommand> } | undefined;
    return commands?.findCommand?.(id) ?? commands?.commands?.[id];
  }

  private rebuild(): void {
    this.needsRebuild = false;
    const configured = getEditorConfig(this.app, 'mobileToolbarCommands');
    const ids = Array.isArray(configured) ? configured.filter((id): id is string => typeof id == 'string') : [];
    this.optionsListEl.empty();
    this.commandIds = [];
    for (const id of ids) {
      const command = this.command(id);
      // A command of a plugin that is not loaded (any more) simply has no button.
      if (!command) continue;
      const button = this.optionsListEl.createDiv({ cls: 'mobile-toolbar-option' });
      button.setAttribute('role', 'button');
      button.setAttribute('tabindex', '0');
      button.setAttribute('aria-label', command.name);
      button.dataset.commandId = id;
      if (typeof command.editorIsActive == 'function') button.setAttribute('aria-pressed', 'false');
      setIcon(button, command.icon || FALLBACK_ICONS[id] || DEFAULT_ICON);
      if (!button.firstChild) setIcon(button, DEFAULT_ICON);
      this.commandIds.push(id);
    }
  }

  private refreshPressed(): void {
    const editor = this.activeEditor();
    for (const button of Array.from(this.optionsListEl.children) as HTMLElement[]) {
      if (!button.hasAttribute('aria-pressed')) continue;
      const predicate = this.command(button.dataset.commandId ?? '')?.editorIsActive;
      let pressed = false;
      if (editor && typeof predicate == 'function') {
        try {
          pressed = !!predicate(editor);
        } catch (error) {
          console.error(error);
        }
      }
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      button.classList.toggle('is-active', pressed);
    }
  }

  // --- The on-screen keyboard: keep the bar right above it ------------------------------------------

  private onViewportChange = (): void => {
    const viewport = this.viewport;
    if (!viewport) return;
    const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    this.containerEl.style.setProperty('--mobile-toolbar-offset', `${offset}px`);
  };

  private watchViewport(): void {
    const viewport = window.visualViewport;
    if (!viewport) return;
    this.viewport = viewport;
    viewport.addEventListener('resize', this.onViewportChange);
    viewport.addEventListener('scroll', this.onViewportChange);
    this.onViewportChange();
  }

  private unwatchViewport(): void {
    const viewport = this.viewport;
    if (!viewport) return;
    viewport.removeEventListener('resize', this.onViewportChange);
    viewport.removeEventListener('scroll', this.onViewportChange);
    this.viewport = null;
  }

  // --- Buttons -----------------------------------------------------------------------------------------

  private onPress = (evt: Event): void => {
    evt.preventDefault();
  };

  private optionOf(target: EventTarget | null): HTMLElement | null {
    const el = (target as HTMLElement | null)?.closest?.('.mobile-toolbar-option') as HTMLElement | null;
    return el && this.optionsListEl.contains(el) ? el : null;
  }

  private onClick = (evt: MouseEvent): void => {
    const option = this.optionOf(evt.target);
    if (!option) return;
    evt.preventDefault();
    this.run(option.dataset.commandId ?? '');
  };

  private onKeyDown = (evt: KeyboardEvent): void => {
    if (evt.key != 'Enter' && evt.key != ' ') return;
    const option = this.optionOf(evt.target);
    if (!option) return;
    evt.preventDefault();
    this.run(option.dataset.commandId ?? '');
  };

  private run(id: string): void {
    if (!id) return;
    try {
      // Through the manager at call time: plugins wrap `executeCommand` on the instance.
      this.app.commands.executeCommandById(id);
    } catch (error) {
      console.error(error);
    }
    this.update();
  }
}
