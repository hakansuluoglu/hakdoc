// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { BaseComponent } from './base';
import { notImplemented } from '../../not-implemented';

export class ButtonComponent extends BaseComponent implements O.ButtonComponent {
  buttonEl!: HTMLButtonElement;
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('ButtonComponent.setDisabled');
  }
  setCta(): this {
    throw notImplemented('ButtonComponent.setCta');
  }
  removeCta(): this {
    throw notImplemented('ButtonComponent.removeCta');
  }
  setWarning(): this {
    throw notImplemented('ButtonComponent.setWarning');
  }
  setDestructive(): this {
    throw notImplemented('ButtonComponent.setDestructive');
  }
  removeDestructive(): this {
    throw notImplemented('ButtonComponent.removeDestructive');
  }
  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    throw notImplemented('ButtonComponent.setTooltip');
  }
  setButtonText(name: string): this {
    throw notImplemented('ButtonComponent.setButtonText');
  }
  setIcon(icon: O.IconName): this {
    throw notImplemented('ButtonComponent.setIcon');
  }
  setClass(cls: string): this {
    throw notImplemented('ButtonComponent.setClass');
  }
  onClick(callback: (evt: MouseEvent) => unknown | Promise<unknown>): this {
    throw notImplemented('ButtonComponent.onClick');
  }
}

export class ExtraButtonComponent extends BaseComponent implements O.ExtraButtonComponent {
  extraSettingsEl!: HTMLElement;
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('ExtraButtonComponent.setDisabled');
  }
  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    throw notImplemented('ExtraButtonComponent.setTooltip');
  }
  setIcon(icon: O.IconName): this {
    throw notImplemented('ExtraButtonComponent.setIcon');
  }
  onClick(callback: () => any): this {
    throw notImplemented('ExtraButtonComponent.onClick');
  }
}

export class ConfirmationButton extends ButtonComponent implements O.ConfirmationButton {
  // private in the official typings
  constructor() {
    super(undefined as never);
  }
  onClick(handler: (evt: MouseEvent) => unknown | Promise<unknown>): this {
    throw notImplemented('ConfirmationButton.onClick');
  }
  setInitialFocus(): this {
    throw notImplemented('ConfirmationButton.setInitialFocus');
  }
  setSecondary(): this {
    throw notImplemented('ConfirmationButton.setSecondary');
  }
  setCancel(): this {
    throw notImplemented('ConfirmationButton.setCancel');
  }
}
