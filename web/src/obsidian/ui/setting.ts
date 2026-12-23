import type * as O from 'obsidian';
import { addClassList, setContent } from './dom-util';
import { setTooltip } from './tooltip';
import { ButtonComponent, ExtraButtonComponent } from './components/buttons';
import { ColorComponent, DisplayValueComponent, DropdownComponent, ProgressBarComponent, SliderComponent, ToggleComponent } from './components/controls';
import { MomentFormatComponent, SearchComponent, TextAreaComponent, TextComponent } from './components/text';

/** One settings row: `div.setting-item` > `.setting-item-info` (name, description) + `.setting-item-control` [DC §7.4]. */
export class Setting implements O.Setting {
  settingEl: HTMLElement;
  infoEl: HTMLElement;
  nameEl: HTMLElement;
  descEl: HTMLElement;
  controlEl: HTMLElement;
  components: O.BaseComponent[];
  errorEl: HTMLElement | null;

  constructor(containerEl: HTMLElement) {
    this.settingEl = containerEl.createDiv({ cls: 'setting-item', attr: { tabindex: '-1' } });
    this.infoEl = this.settingEl.createDiv('setting-item-info');
    this.nameEl = this.infoEl.createDiv('setting-item-name');
    this.descEl = this.infoEl.createDiv('setting-item-description');
    this.controlEl = this.settingEl.createDiv('setting-item-control');
    this.components = [];
    this.errorEl = null;
  }

  setErrorMessage(message: string | null): this {
    if (!message) {
      this.settingEl.removeClass('is-invalid');
      this.errorEl?.remove();
      this.errorEl = null;
      return this;
    }
    this.settingEl.addClass('is-invalid');
    if (!this.errorEl) this.errorEl = this.settingEl.createDiv({ cls: 'setting-item-error', attr: { role: 'alert' } });
    this.errorEl.setText(message);
    return this;
  }

  addDisplayValue(cb: (component: O.DisplayValueComponent) => any): this {
    cb(new DisplayValueComponent(this.controlEl));
    return this;
  }

  setName(name: string): this;
  setName(name: string | DocumentFragment): this;
  setName(name: string | DocumentFragment): this {
    setContent(this.nameEl, name);
    return this;
  }

  setDesc(desc: string | DocumentFragment): this {
    setContent(this.descEl, desc);
    return this;
  }

  setClass(cls: string): this {
    addClassList(this.settingEl, cls);
    return this;
  }

  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    setTooltip(this.nameEl, tooltip, options);
    return this;
  }

  setHeading(): this {
    this.settingEl.addClass('setting-item-heading');
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.settingEl.toggleClass('is-disabled', disabled);
    for (const component of this.components) component.setDisabled(disabled);
    return this;
  }

  addButton(cb: (component: O.ButtonComponent) => any): this {
    return this.add(new ButtonComponent(this.controlEl), cb);
  }

  addExtraButton(cb: (component: O.ExtraButtonComponent) => any): this {
    return this.add(new ExtraButtonComponent(this.controlEl), cb);
  }

  addToggle(cb: (component: O.ToggleComponent) => any): this {
    this.settingEl.addClass('mod-toggle');
    return this.add(new ToggleComponent(this.controlEl), cb);
  }

  addText(cb: (component: O.TextComponent) => any): this {
    return this.add(new TextComponent(this.controlEl), cb);
  }

  addComponent<T extends O.BaseComponent>(cb: (el: HTMLElement) => T): this {
    this.components.push(cb(this.controlEl));
    return this;
  }

  addSearch(cb: (component: O.SearchComponent) => any): this {
    return this.add(new SearchComponent(this.controlEl), cb);
  }

  addTextArea(cb: (component: O.TextAreaComponent) => any): this {
    return this.add(new TextAreaComponent(this.controlEl), cb);
  }

  addMomentFormat(cb: (component: O.MomentFormatComponent) => any): this {
    return this.add(new MomentFormatComponent(this.controlEl), cb);
  }

  addDropdown(cb: (component: O.DropdownComponent) => any): this {
    return this.add(new DropdownComponent(this.controlEl), cb);
  }

  addColorPicker(cb: (component: O.ColorComponent) => any): this {
    return this.add(new ColorComponent(this.controlEl), cb);
  }

  addProgressBar(cb: (component: O.ProgressBarComponent) => any): this {
    return this.add(new ProgressBarComponent(this.controlEl), cb);
  }

  addSlider(cb: (component: O.SliderComponent) => any): this {
    return this.add(new SliderComponent(this.controlEl), cb);
  }

  then(cb: (setting: this) => any): this {
    cb(this);
    return this;
  }

  clear(): this {
    this.controlEl.empty();
    this.components = [];
    return this;
  }

  private add<C extends O.BaseComponent>(component: C, cb: (component: C) => any): this {
    this.components.push(component);
    cb(component);
    return this;
  }
}

/**
 * A titled block of settings: `div.setting-group` > heading row ? + `.setting-group-search` ? +
 * `.setting-items` [DC §7.4]. The heading and the search container are created when first asked for.
 */
export class SettingGroup implements O.SettingGroup {
  /** `div.setting-group`. */
  groupEl: HTMLElement;
  listEl: HTMLElement;
  /** The heading row, a `Setting` with `setHeading()`; `null` until a heading or an extra button is set. */
  headingSetting: Setting | null;
  /** `div.setting-group-search`; `null` until `addSearch`. */
  searchContainerEl: HTMLElement | null;

  constructor(containerEl: HTMLElement) {
    this.groupEl = containerEl.createDiv('setting-group');
    this.listEl = this.groupEl.createDiv('setting-items');
    this.headingSetting = null;
    this.searchContainerEl = null;
  }

  setHeading(text: string | DocumentFragment): this {
    this.heading().setName(text);
    return this;
  }

  addClass(...classes: string[]): this {
    for (const cls of classes) addClassList(this.groupEl, cls);
    return this;
  }

  addSetting(cb: (setting: O.Setting) => void): this {
    cb(new Setting(this.listEl));
    return this;
  }

  addSearch(cb: (component: O.SearchComponent) => any): this {
    if (!this.searchContainerEl) {
      this.searchContainerEl = createDiv('setting-group-search');
      this.groupEl.insertBefore(this.searchContainerEl, this.listEl);
    }
    cb(new SearchComponent(this.searchContainerEl));
    return this;
  }

  addExtraButton(cb: (component: O.ExtraButtonComponent) => any): this {
    this.heading().addExtraButton(cb);
    return this;
  }

  private heading(): Setting {
    if (!this.headingSetting) {
      this.headingSetting = new Setting(this.groupEl).setHeading();
      this.groupEl.prepend(this.headingSetting.settingEl);
    }
    return this.headingSetting;
  }
}
