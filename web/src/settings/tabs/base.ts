import type * as O from 'obsidian';
import type * as I from '../../obsidian/internal';
import { SettingTab } from '../../obsidian/plugin/setting-tab';
import { Modal } from '../../obsidian/ui/modal';

/**
 * Base of HakDoc's own settings tabs. It extends `SettingTab`, never `PluginSettingTab`: the modal
 * tells plugin tabs from built-in ones by that class (plugin-loader §6.3).
 */
export abstract class BuiltinSettingTab extends SettingTab {
  declare app: I.AppInternal;
  /** Extra words the settings search finds this tab by. */
  searchTerms: string[];

  constructor(app: I.AppInternal, id: I.BuiltinSettingTabId, name: string, icon: O.IconName) {
    super(app);
    this.id = id;
    this.name = name;
    this.icon = icon;
    this.searchTerms = [];
  }
}

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Label of the confirming button. */
  confirm: string;
  cancel?: string;
  /** Marks the confirming button as destructive. */
  warning?: boolean;
}

/** Asks a yes/no question in a small modal (dom-and-css §7.1); resolves `false` when dismissed. */
export function confirm(app: O.App, options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const modal = new Modal(app);
    modal.containerEl.addClass('mod-confirmation');
    modal.setTitle(options.title);
    modal.contentEl.createEl('p', { text: options.message });
    const buttons = modal.modalEl.createDiv('modal-button-container');
    const confirmEl = buttons.createEl('button', { cls: options.warning ? 'mod-warning' : 'mod-cta', text: options.confirm, attr: { type: 'button' } });
    confirmEl.addEventListener('click', () => {
      answer = true;
      modal.close();
    });
    const cancelEl = buttons.createEl('button', { cls: 'mod-cancel', text: options.cancel ?? 'Cancel', attr: { type: 'button' } });
    cancelEl.addEventListener('click', () => modal.close());
    modal.onClose = () => resolve(answer);
    modal.open();
    cancelEl.focus();
  });
}

/** Runs `fn` after `ms` without further calls; used for text fields that write config while typing. */
export function debounced<T extends unknown[]>(fn: (...args: T) => void, ms: number): (...args: T) => void {
  let timer: number | undefined;
  return (...args: T) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}
