// Test stand-ins for the parts of ui/ and markdown/ that plugin/ and settings/ build on. In this
// branch those classes are skeletons that throw; unit tests swap them in with `vi.mock`, and the
// end-to-end spec aliases the modules to this file when it bundles. They emit the DOM of
// design/compat/dom-and-css.md §7 so tests can assert on class names. Never imported by app code.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Scope } from '../../base/keymap';
import { setIcon } from '../../icons/icons';

type AnyApp = any;

// --- ui/modal --------------------------------------------------------------------------------------

export class Modal {
  app: AnyApp;
  scope: Scope;
  containerEl: HTMLElement;
  bgEl: HTMLElement;
  modalEl: HTMLElement;
  headerEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  shouldRestoreSelection = false;
  closeCallback: (() => any) | null = null;
  static openModals: Modal[] = [];

  constructor(app: AnyApp) {
    this.app = app;
    this.scope = new Scope();
    this.containerEl = createDiv('modal-container');
    this.bgEl = this.containerEl.createDiv('modal-bg');
    this.modalEl = this.containerEl.createDiv('modal');
    const closeEl = this.modalEl.createDiv({ cls: 'modal-header-button mod-raised clickable-icon', attr: { 'aria-label': 'Close' } });
    closeEl.addEventListener('click', () => this.close());
    this.headerEl = this.modalEl.createDiv('modal-header');
    this.titleEl = this.headerEl.createDiv('modal-title');
    this.contentEl = this.modalEl.createDiv('modal-content');
    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
  }

  open(): void {
    document.body.appendChild(this.containerEl);
    Modal.openModals.push(this);
    this.app?.keymap?.pushScope?.(this.scope);
    void this.onOpen();
  }

  close(): void {
    this.containerEl.remove();
    Modal.openModals = Modal.openModals.filter((modal) => modal !== this);
    this.app?.keymap?.popScope?.(this.scope);
    this.onClose();
    this.closeCallback?.();
  }

  onOpen(): Promise<void> | void {}
  onClose(): void {}
  onHistoryBack(): void {
    this.close();
  }

  setTitle(title: string): this {
    this.titleEl.setText(title);
    return this;
  }

  setContent(content: string | DocumentFragment): this {
    this.contentEl.empty();
    if (typeof content === 'string') this.contentEl.setText(content);
    else this.contentEl.appendChild(content);
    return this;
  }

  setCloseCallback(callback: () => any): this {
    this.closeCallback = callback;
    return this;
  }
}

export abstract class SuggestModal<T> extends Modal {
  limit = 100;
  emptyStateText = '';
  inputEl: HTMLInputElement = createEl('input');
  resultContainerEl: HTMLElement = createDiv('prompt-results');
  setPlaceholder(placeholder: string): void {
    this.inputEl.placeholder = placeholder;
  }
  setInstructions(): void {}
  onNoSuggestion(): void {}
  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
    this.onChooseSuggestion(value, evt);
  }
  selectActiveSuggestion(): void {}
  abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class FuzzySuggestModal<T> extends SuggestModal<{ item: T }> {
  getSuggestions(): Array<{ item: T }> {
    return this.getItems().map((item) => ({ item }));
  }
  renderSuggestion(value: { item: T }, el: HTMLElement): void {
    el.setText(this.getItemText(value.item));
  }
  onChooseSuggestion(value: { item: T }, evt: MouseEvent | KeyboardEvent): void {
    this.onChooseItem(value.item, evt);
  }
  abstract getItems(): T[];
  abstract getItemText(item: T): string;
  abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export class ConfirmationModal extends Modal {
  buttonContainerEl: HTMLElement = this.modalEl.createDiv('modal-button-container');
  addClass(cls: string): this {
    this.modalEl.addClass(cls);
    return this;
  }
  addCheckbox(): this {
    return this;
  }
  addButton(cb: (button: ButtonComponent) => any): this {
    cb(new ButtonComponent(this.buttonContainerEl));
    return this;
  }
  addCancelButton(text = 'Cancel'): this {
    new ButtonComponent(this.buttonContainerEl).setButtonText(text).onClick(() => this.close());
    return this;
  }
}

// --- ui/notice -------------------------------------------------------------------------------------

export class Notice {
  /** Every notice text shown since the last `Notice.reset()`. */
  static messages: string[] = [];
  static reset(): void {
    Notice.messages = [];
  }

  noticeEl: HTMLElement;
  containerEl: HTMLElement;
  messageEl: HTMLElement;

  constructor(message: string | DocumentFragment, _duration?: number) {
    this.containerEl = createDiv('notice');
    this.messageEl = this.noticeEl = this.containerEl.createDiv('notice-message');
    this.setMessage(message);
    Notice.messages.push(this.messageEl.textContent ?? '');
    let host = document.body.querySelector<HTMLElement>(':scope > .notice-container');
    if (!host) host = document.body.createDiv('notice-container');
    host.appendChild(this.containerEl);
  }

  setMessage(message: string | DocumentFragment): this {
    this.messageEl.empty();
    if (typeof message === 'string') this.messageEl.setText(message);
    else this.messageEl.appendChild(message);
    return this;
  }

  hide(): void {
    this.containerEl.remove();
  }
}

// --- ui/components and ui/setting ------------------------------------------------------------------

class BaseComponent {
  disabled = false;
  then(cb: (component: this) => any): this {
    cb(this);
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }
}

export class ToggleComponent extends BaseComponent {
  toggleEl: HTMLElement;
  inputEl: HTMLInputElement;
  private changeCallback: ((value: boolean) => any) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.toggleEl = containerEl.createEl('label', { cls: 'checkbox-container', attr: { tabindex: '0' } });
    this.inputEl = this.toggleEl.createEl('input', { attr: { type: 'checkbox', tabindex: '-1' } });
    this.toggleEl.addEventListener('click', (evt) => {
      evt.preventDefault();
      if (this.disabled) return;
      this.setValue(!this.getValue());
      void this.changeCallback?.(this.getValue());
    });
  }
  getValue(): boolean {
    return this.toggleEl.hasClass('is-enabled');
  }
  setValue(on: boolean): this {
    this.toggleEl.toggleClass('is-enabled', !!on);
    this.inputEl.checked = !!on;
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.toggleEl.toggleClass('is-disabled', disabled);
    return super.setDisabled(disabled);
  }
  setTooltip(tooltip: string): this {
    this.toggleEl.setAttr('aria-label', tooltip);
    return this;
  }
  onChange(cb: (value: boolean) => any): this {
    this.changeCallback = cb;
    return this;
  }
  onClick(): void {}
}

export class TextComponent extends BaseComponent {
  inputEl: HTMLInputElement;
  protected changeCallback: ((value: string) => any) | null = null;

  constructor(containerEl: HTMLElement, tag: 'input' | 'textarea' = 'input') {
    super();
    this.inputEl = containerEl.createEl(tag, tag === 'input' ? { attr: { type: 'text', spellcheck: 'false' } } : { attr: { spellcheck: 'false' } }) as HTMLInputElement;
    this.inputEl.addEventListener('input', () => void this.changeCallback?.(this.inputEl.value));
  }
  getValue(): string {
    return this.inputEl.value;
  }
  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }
  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return super.setDisabled(disabled);
  }
  onChange(cb: (value: string) => any): this {
    this.changeCallback = cb;
    return this;
  }
  onChanged(): void {
    void this.changeCallback?.(this.inputEl.value);
  }
}

export class TextAreaComponent extends TextComponent {
  constructor(containerEl: HTMLElement) {
    super(containerEl, 'textarea');
  }
}

export class SearchComponent extends TextComponent {
  clearButtonEl: HTMLElement;
  constructor(containerEl: HTMLElement) {
    const container = containerEl.createDiv('search-input-container');
    super(container);
    this.inputEl.type = 'search';
    this.clearButtonEl = container.createDiv('search-input-clear-button');
    this.clearButtonEl.addEventListener('click', () => {
      this.setValue('');
      this.onChanged();
    });
  }
}

export class DropdownComponent extends BaseComponent {
  selectEl: HTMLSelectElement;
  private changeCallback: ((value: string) => any) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.selectEl = containerEl.createEl('select', { cls: 'dropdown' });
    this.selectEl.addEventListener('change', () => void this.changeCallback?.(this.selectEl.value));
  }
  addOption(value: string, display: string): this {
    this.selectEl.createEl('option', { text: display, attr: { value } });
    return this;
  }
  addOptions(options: Record<string, string>): this {
    for (const [value, display] of Object.entries(options)) this.addOption(value, display);
    return this;
  }
  getValue(): string {
    return this.selectEl.value;
  }
  setValue(value: string): this {
    this.selectEl.value = value;
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.selectEl.disabled = disabled;
    return super.setDisabled(disabled);
  }
  onChange(cb: (value: string) => any): this {
    this.changeCallback = cb;
    return this;
  }
}

export class SliderComponent extends BaseComponent {
  sliderEl: HTMLInputElement;
  private changeCallback: ((value: number) => any) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.sliderEl = containerEl.createEl('input', { cls: 'slider', attr: { type: 'range' } });
    this.sliderEl.addEventListener('input', () => void this.changeCallback?.(this.getValue()));
  }
  setLimits(min: number | null, max: number | null, step: number | 'any'): this {
    if (min !== null) this.sliderEl.min = String(min);
    if (max !== null) this.sliderEl.max = String(max);
    this.sliderEl.step = String(step);
    return this;
  }
  getValue(): number {
    return Number(this.sliderEl.value);
  }
  setValue(value: number): this {
    this.sliderEl.value = String(value);
    return this;
  }
  setDynamicTooltip(): this {
    return this;
  }
  setInstant(): this {
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.sliderEl.disabled = disabled;
    return super.setDisabled(disabled);
  }
  onChange(cb: (value: number) => any): this {
    this.changeCallback = cb;
    return this;
  }
}

export class ColorComponent extends BaseComponent {
  colorPickerEl: HTMLInputElement;
  private changeCallback: ((value: string) => any) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.colorPickerEl = containerEl.createEl('input', { attr: { type: 'color' } });
    this.colorPickerEl.addEventListener('input', () => void this.changeCallback?.(this.colorPickerEl.value));
  }
  getValue(): string {
    return this.colorPickerEl.value;
  }
  setValue(value: string): this {
    this.colorPickerEl.value = value;
    return this;
  }
  onChange(cb: (value: string) => any): this {
    this.changeCallback = cb;
    return this;
  }
}

export class ButtonComponent extends BaseComponent {
  buttonEl: HTMLButtonElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.buttonEl = containerEl.createEl('button', { attr: { type: 'button' } });
  }
  setButtonText(text: string): this {
    this.buttonEl.setText(text);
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
    this.buttonEl.addClass('mod-destructive', 'mod-cta');
    return this;
  }
  setDestructive(): this {
    this.buttonEl.addClass('mod-destructive');
    return this;
  }
  setIcon(icon: string): this {
    setIcon(this.buttonEl, icon);
    return this;
  }
  setTooltip(tooltip: string): this {
    this.buttonEl.setAttr('aria-label', tooltip);
    return this;
  }
  setClass(cls: string): this {
    this.buttonEl.addClass(cls);
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.buttonEl.disabled = disabled;
    return super.setDisabled(disabled);
  }
  onClick(cb: (evt: MouseEvent) => any): this {
    this.buttonEl.addEventListener('click', (evt) => void cb(evt));
    return this;
  }
}

export class ExtraButtonComponent extends BaseComponent {
  extraSettingsEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.extraSettingsEl = containerEl.createDiv({ cls: 'clickable-icon extra-setting-button', attr: { tabindex: '0', role: 'button' } });
  }
  setIcon(icon: string): this {
    setIcon(this.extraSettingsEl, icon);
    return this;
  }
  setTooltip(tooltip: string): this {
    this.extraSettingsEl.setAttr('aria-label', tooltip);
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.extraSettingsEl.toggleClass('is-disabled', disabled);
    return super.setDisabled(disabled);
  }
  onClick(cb: () => any): this {
    this.extraSettingsEl.addEventListener('click', () => {
      if (!this.disabled) void cb();
    });
    return this;
  }
}

export class Setting {
  settingEl: HTMLElement;
  infoEl: HTMLElement;
  nameEl: HTMLElement;
  descEl: HTMLElement;
  controlEl: HTMLElement;
  components: any[] = [];
  errorEl: HTMLElement | null = null;

  constructor(containerEl: HTMLElement) {
    this.settingEl = containerEl.createDiv({ cls: 'setting-item', attr: { tabindex: '-1' } });
    this.infoEl = this.settingEl.createDiv('setting-item-info');
    this.nameEl = this.infoEl.createDiv('setting-item-name');
    this.descEl = this.infoEl.createDiv('setting-item-description');
    this.controlEl = this.settingEl.createDiv('setting-item-control');
  }

  private add<T>(component: T, cb?: (component: T) => any): this {
    this.components.push(component);
    cb?.(component);
    return this;
  }

  setName(name: string | DocumentFragment): this {
    this.nameEl.empty();
    if (typeof name === 'string') this.nameEl.setText(name);
    else this.nameEl.appendChild(name);
    return this;
  }
  setDesc(desc: string | DocumentFragment): this {
    this.descEl.empty();
    if (typeof desc === 'string') this.descEl.setText(desc);
    else this.descEl.appendChild(desc);
    return this;
  }
  setClass(cls: string): this {
    this.settingEl.addClass(cls);
    return this;
  }
  setTooltip(tooltip: string): this {
    this.nameEl.setAttr('aria-label', tooltip);
    return this;
  }
  setHeading(): this {
    this.settingEl.addClass('setting-item-heading');
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.settingEl.toggleClass('is-disabled', disabled);
    for (const component of this.components) component.setDisabled?.(disabled);
    return this;
  }
  setErrorMessage(message: string | null): this {
    this.settingEl.toggleClass('is-invalid', !!message);
    if (!message) {
      this.errorEl?.remove();
      this.errorEl = null;
      return this;
    }
    this.errorEl ??= this.infoEl.createDiv('setting-item-error');
    this.errorEl.setText(message);
    return this;
  }
  addDisplayValue(): this {
    return this;
  }
  addButton(cb: (component: ButtonComponent) => any): this {
    return this.add(new ButtonComponent(this.controlEl), cb);
  }
  addExtraButton(cb: (component: ExtraButtonComponent) => any): this {
    return this.add(new ExtraButtonComponent(this.controlEl), cb);
  }
  addToggle(cb: (component: ToggleComponent) => any): this {
    this.settingEl.addClass('mod-toggle');
    return this.add(new ToggleComponent(this.controlEl), cb);
  }
  addText(cb: (component: TextComponent) => any): this {
    return this.add(new TextComponent(this.controlEl), cb);
  }
  addComponent<T>(cb: (el: HTMLElement) => T): this {
    this.components.push(cb(this.controlEl));
    return this;
  }
  addSearch(cb: (component: SearchComponent) => any): this {
    return this.add(new SearchComponent(this.controlEl), cb);
  }
  addTextArea(cb: (component: TextAreaComponent) => any): this {
    return this.add(new TextAreaComponent(this.controlEl), cb);
  }
  addMomentFormat(cb: (component: TextComponent) => any): this {
    return this.add(new TextComponent(this.controlEl), cb);
  }
  addDropdown(cb: (component: DropdownComponent) => any): this {
    return this.add(new DropdownComponent(this.controlEl), cb);
  }
  addColorPicker(cb: (component: ColorComponent) => any): this {
    return this.add(new ColorComponent(this.controlEl), cb);
  }
  addProgressBar(): this {
    return this;
  }
  addSlider(cb: (component: SliderComponent) => any): this {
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
}

export class SettingGroup {
  groupEl: HTMLElement;
  headingEl: HTMLElement | null = null;
  listEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.groupEl = containerEl.createDiv('setting-group');
    this.listEl = this.groupEl.createDiv('setting-items');
  }

  private heading(): Setting {
    const setting = new Setting(this.groupEl).setHeading();
    this.groupEl.insertBefore(setting.settingEl, this.listEl);
    this.headingEl = setting.settingEl;
    (this as any).headingSetting = setting;
    return setting;
  }

  setHeading(text: string | DocumentFragment): this {
    ((this as any).headingSetting ?? this.heading()).setName(text);
    return this;
  }
  addClass(...classes: string[]): this {
    this.groupEl.addClass(...classes);
    return this;
  }
  addSetting(cb: (setting: Setting) => void): this {
    cb(new Setting(this.listEl));
    return this;
  }
  addSearch(cb: (component: SearchComponent) => any): this {
    ((this as any).headingSetting ?? this.heading()).addSearch(cb);
    return this;
  }
  addExtraButton(cb: (component: ExtraButtonComponent) => any): this {
    ((this as any).headingSetting ?? this.heading()).addExtraButton(cb);
    return this;
  }
}

// --- markdown/renderer -----------------------------------------------------------------------------

export class MarkdownRenderer {
  /** `[markdown, sourcePath]` of every call since the last reset. */
  static calls: Array<[string, string]> = [];

  static async render(_app: AnyApp, markdown: string, el: HTMLElement, sourcePath: string): Promise<void> {
    MarkdownRenderer.calls.push([markdown, sourcePath]);
    el.createEl('p', { text: markdown });
  }

  static renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string): Promise<void> {
    return MarkdownRenderer.render(null, markdown, el, sourcePath);
  }
}

type PostProcessor = ((el: HTMLElement, ctx: any) => any) & { sortOrder?: number };
type CodeBlockHandler = (source: string, el: HTMLElement, ctx: any) => any;

export class MarkdownPreviewRenderer {
  static postProcessors: PostProcessor[] = [];
  static codeBlockPostProcessors: Record<string, CodeBlockHandler> = {};
  static recyclers: unknown[] = [];

  static reset(): void {
    MarkdownPreviewRenderer.postProcessors = [];
    MarkdownPreviewRenderer.codeBlockPostProcessors = {};
  }

  static registerPostProcessor(postProcessor: PostProcessor, sortOrder?: number): void {
    postProcessor.sortOrder = sortOrder;
    MarkdownPreviewRenderer.postProcessors.push(postProcessor);
    MarkdownPreviewRenderer.postProcessors.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  }

  static unregisterPostProcessor(postProcessor: PostProcessor): void {
    MarkdownPreviewRenderer.postProcessors = MarkdownPreviewRenderer.postProcessors.filter((other) => other !== postProcessor);
  }

  static registerCodeBlockPostProcessor(language: string, handler: CodeBlockHandler): void {
    if (MarkdownPreviewRenderer.codeBlockPostProcessors[language]) {
      throw new Error(`Code block postprocessor for language ${language} is already registered`);
    }
    MarkdownPreviewRenderer.codeBlockPostProcessors[language] = handler;
  }

  static unregisterCodeBlockPostProcessor(language: string): void {
    delete MarkdownPreviewRenderer.codeBlockPostProcessors[language];
  }

  static createCodeBlockPostProcessor(language: string, handler: CodeBlockHandler): PostProcessor {
    return (el, ctx) => {
      for (const code of Array.from(el.querySelectorAll(`code.language-${language}`))) {
        const div = createDiv(`block-language-${language}`);
        code.parentElement?.replaceWith(div);
        handler((code.textContent ?? '').replace(/\n$/, ''), div, ctx);
      }
    };
  }
}
