import type * as O from 'obsidian';
import { setIcon } from '../../icons/icons';
import { addClassList, makeButtonLike } from '../dom-util';
import { setTooltip } from '../tooltip';
import { BaseComponent } from './base';

export class ButtonComponent extends BaseComponent implements O.ButtonComponent {
  buttonEl: HTMLButtonElement;
  /** The `onClick` callback; a later `onClick` replaces it. */
  clickCallback: ((evt: MouseEvent) => unknown) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.buttonEl = containerEl.createEl('button');
    this.buttonEl.addEventListener('click', (evt) => this.handleClick(evt));
  }

  /** Subclasses (the confirmation button) decide what a click does on top of the callback. */
  protected handleClick(evt: MouseEvent): void {
    if (this.disabled) return;
    void this.clickCallback?.(evt);
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.buttonEl.disabled = disabled;
    return this;
  }

  setCta(): this {
    this.buttonEl.addClass('mod-cta');
    return this;
  }

  removeCta(): this {
    this.buttonEl.removeClass('mod-cta');
    return this;
  }

  setWarning(): this {
    // 1.15 turns a warning into a destructive call to action; `mod-warning` stays for older themes [DC §7.4, §14].
    this.buttonEl.addClasses(['mod-warning', 'mod-destructive', 'mod-cta']);
    return this;
  }

  setDestructive(): this {
    this.buttonEl.addClass('mod-destructive');
    return this;
  }

  removeDestructive(): this {
    this.buttonEl.removeClasses(['mod-destructive', 'mod-warning']);
    return this;
  }

  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    setTooltip(this.buttonEl, tooltip, options);
    return this;
  }

  setButtonText(name: string): this {
    this.buttonEl.setText(name);
    return this;
  }

  setIcon(icon: O.IconName): this {
    setIcon(this.buttonEl, icon);
    return this;
  }

  setClass(cls: string): this {
    addClassList(this.buttonEl, cls);
    return this;
  }

  onClick(callback: (evt: MouseEvent) => unknown | Promise<unknown>): this {
    this.clickCallback = callback;
    return this;
  }
}

export class ExtraButtonComponent extends BaseComponent implements O.ExtraButtonComponent {
  extraSettingsEl: HTMLElement;
  changeCallback: (() => unknown) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.extraSettingsEl = containerEl.createDiv('clickable-icon extra-setting-button');
    makeButtonLike(this.extraSettingsEl);
    setIcon(this.extraSettingsEl, 'lucide-settings');
    this.extraSettingsEl.addEventListener('click', (evt) => {
      if (this.disabled) {
        evt.stopImmediatePropagation();
        return;
      }
      void this.changeCallback?.();
    });
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.extraSettingsEl.toggleClass('is-disabled', disabled);
    if (disabled) this.extraSettingsEl.setAttribute('aria-disabled', 'true');
    else this.extraSettingsEl.removeAttribute('aria-disabled');
    return this;
  }

  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    setTooltip(this.extraSettingsEl, tooltip, options);
    return this;
  }

  setIcon(icon: O.IconName): this {
    setIcon(this.extraSettingsEl, icon);
    return this;
  }

  onClick(callback: () => any): this {
    this.changeCallback = callback;
    return this;
  }
}

/** What a confirmation button needs from the dialog that owns it. */
export interface ConfirmationButtonOwner {
  close(): void;
  /** Called by `setInitialFocus`; the last caller wins. */
  initialFocusEl: HTMLElement | null;
}

export class ConfirmationButton extends ButtonComponent implements O.ConfirmationButton {
  private owner: ConfirmationButtonOwner | null;
  private busy: boolean = false;

  // Private in the official typings: `ConfirmationModal.addButton` is the way to get one.
  constructor(containerEl?: HTMLElement, owner?: ConfirmationButtonOwner) {
    super(containerEl ?? createDiv());
    this.owner = owner ?? null;
  }

  /** Runs the handler, then closes the dialog unless the handler's (awaited) result is truthy. */
  protected handleClick(evt: MouseEvent): void {
    if (this.disabled || this.busy) return;
    const finish = (keepOpen: unknown): void => {
      this.busy = false;
      if (!keepOpen) this.owner?.close();
    };
    let result: unknown;
    try {
      result = this.clickCallback?.(evt);
    } catch (error) {
      console.error(error);
      return;
    }
    if (result instanceof Promise || (result && typeof (result as PromiseLike<unknown>).then === 'function')) {
      this.busy = true;
      (result as PromiseLike<unknown>).then(finish, (error: unknown) => {
        this.busy = false;
        console.error(error);
      });
    } else {
      finish(result);
    }
  }

  onClick(handler: (evt: MouseEvent) => unknown | Promise<unknown>): this {
    this.clickCallback = handler;
    return this;
  }

  setInitialFocus(): this {
    if (this.owner) this.owner.initialFocusEl = this.buttonEl;
    return this;
  }

  setSecondary(): this {
    this.buttonEl.addClass('mod-secondary');
    return this;
  }

  setCancel(): this {
    this.buttonEl.addClass('mod-cancel');
    return this;
  }
}
