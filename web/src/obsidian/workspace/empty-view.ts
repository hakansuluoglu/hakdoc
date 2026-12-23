import type * as O from 'obsidian';
import { setIcon } from '../icons/icons';
import { asInternal } from '../internal';
import { makeClickable } from './ribbon';
import { t, type StringKey } from './strings';
import { ItemView } from './views';

export const EMPTY_VIEW_TYPE = 'empty';

interface EmptyAction {
  label: StringKey;
  icon: string;
  command: string;
}

// The commands belong to other owners (file explorer, quick switcher); a missing one hides its action.
const ACTIONS: EmptyAction[] = [
  { label: 'empty.new-note', icon: 'lucide-file-plus', command: 'file-explorer:new-file' },
  { label: 'empty.go-to-file', icon: 'lucide-search', command: 'switcher:open' },
  { label: 'empty.close', icon: 'lucide-x', command: 'workspace:close' },
];

/** The new-tab page (dom-and-css §3.4 "Empty tab"). Every fresh leaf starts with one. */
export class EmptyView extends ItemView {
  actionListEl: HTMLElement;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-file';
    const containerEl = this.contentEl.createDiv('empty-state').createDiv('empty-state-container');
    containerEl.createDiv({ cls: 'empty-state-title', text: t('empty.title') });
    this.actionListEl = containerEl.createDiv('empty-state-action-list');
  }

  getViewType(): string {
    return EMPTY_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('empty.display');
  }

  protected async onOpen(): Promise<void> {
    this.renderActions();
    const commands = asInternal(this.app).commands;
    // Commands arrive while plugins load; the list follows.
    if (commands && typeof commands.on === 'function') this.registerEvent(commands.on('changed', () => this.renderActions()));
  }

  renderActions(): void {
    const app = asInternal(this.app);
    this.actionListEl.empty();
    for (const action of ACTIONS) {
      const command = app.commands?.findCommand?.(action.command);
      if (!command) continue;
      const label = t(action.label);
      const el = this.actionListEl.createDiv({
        cls: ['text-icon-button', 'tappable', 'mod-pill', 'empty-state-action'],
        attr: { role: 'button', tabindex: '0', 'aria-label': label },
      });
      setIcon(el.createSpan('text-button-icon'), action.icon);
      el.createSpan({ cls: 'text-button-label', text: label });
      let hotkey = '';
      try {
        hotkey = String(app.hotkeyManager?.printHotkeyForCommand?.(action.command) ?? '');
      } catch {
        hotkey = '';
      }
      if (hotkey) el.createSpan({ cls: 'empty-state-hotkey', text: hotkey });
      makeClickable(el);
      el.addEventListener('click', () => {
        app.commands.executeCommandById(action.command);
      });
    }
  }
}
