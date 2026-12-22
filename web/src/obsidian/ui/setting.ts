// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Setting implements O.Setting {
  settingEl!: HTMLElement;
  infoEl!: HTMLElement;
  nameEl!: HTMLElement;
  descEl!: HTMLElement;
  controlEl!: HTMLElement;
  components!: O.BaseComponent[];
  errorEl!: HTMLElement | null;
  constructor(containerEl: HTMLElement) {}
  setErrorMessage(message: string | null): this {
    throw notImplemented('Setting.setErrorMessage');
  }
  addDisplayValue(cb: (component: O.DisplayValueComponent) => any): this {
    throw notImplemented('Setting.addDisplayValue');
  }
  setName(name: string): this;
  setName(name: string | DocumentFragment): this;
  setName(...args: any[]): any {
    throw notImplemented('Setting.setName');
  }
  setDesc(desc: string | DocumentFragment): this {
    throw notImplemented('Setting.setDesc');
  }
  setClass(cls: string): this {
    throw notImplemented('Setting.setClass');
  }
  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    throw notImplemented('Setting.setTooltip');
  }
  setHeading(): this {
    throw notImplemented('Setting.setHeading');
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('Setting.setDisabled');
  }
  addButton(cb: (component: O.ButtonComponent) => any): this {
    throw notImplemented('Setting.addButton');
  }
  addExtraButton(cb: (component: O.ExtraButtonComponent) => any): this {
    throw notImplemented('Setting.addExtraButton');
  }
  addToggle(cb: (component: O.ToggleComponent) => any): this {
    throw notImplemented('Setting.addToggle');
  }
  addText(cb: (component: O.TextComponent) => any): this {
    throw notImplemented('Setting.addText');
  }
  addComponent<T extends O.BaseComponent>(cb: (el: HTMLElement) => T): this {
    throw notImplemented('Setting.addComponent');
  }
  addSearch(cb: (component: O.SearchComponent) => any): this {
    throw notImplemented('Setting.addSearch');
  }
  addTextArea(cb: (component: O.TextAreaComponent) => any): this {
    throw notImplemented('Setting.addTextArea');
  }
  addMomentFormat(cb: (component: O.MomentFormatComponent) => any): this {
    throw notImplemented('Setting.addMomentFormat');
  }
  addDropdown(cb: (component: O.DropdownComponent) => any): this {
    throw notImplemented('Setting.addDropdown');
  }
  addColorPicker(cb: (component: O.ColorComponent) => any): this {
    throw notImplemented('Setting.addColorPicker');
  }
  addProgressBar(cb: (component: O.ProgressBarComponent) => any): this {
    throw notImplemented('Setting.addProgressBar');
  }
  addSlider(cb: (component: O.SliderComponent) => any): this {
    throw notImplemented('Setting.addSlider');
  }
  then(cb: (setting: this) => any): this {
    throw notImplemented('Setting.then');
  }
  clear(): this {
    throw notImplemented('Setting.clear');
  }
}

export class SettingGroup implements O.SettingGroup {
  listEl!: HTMLElement;
  constructor(containerEl: HTMLElement) {}
  setHeading(text: string | DocumentFragment): this {
    throw notImplemented('SettingGroup.setHeading');
  }
  addClass(...classes: string[]): this {
    throw notImplemented('SettingGroup.addClass');
  }
  addSetting(cb: (setting: O.Setting) => void): this {
    throw notImplemented('SettingGroup.addSetting');
  }
  addSearch(cb: (component: O.SearchComponent) => any): this {
    throw notImplemented('SettingGroup.addSearch');
  }
  addExtraButton(cb: (component: O.ExtraButtonComponent) => any): this {
    throw notImplemented('SettingGroup.addExtraButton');
  }
}
