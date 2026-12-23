import type * as O from 'obsidian';
import { moment } from '../../base/moment';
import { t } from '../strings';
import { ValueComponent } from './base';

export class AbstractTextComponent<T extends HTMLInputElement | HTMLTextAreaElement> extends ValueComponent<string> implements O.AbstractTextComponent<T> {
  inputEl: T;
  changeCallback: ((value: string) => unknown) | null = null;

  constructor(inputEl: T) {
    super();
    this.inputEl = inputEl;
    // Directly on the element: plugins dispatch non-bubbling `input` events on it themselves.
    inputEl.addEventListener('input', () => this.onChanged());
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.inputEl.disabled = disabled;
    return this;
  }

  getValue(): string {
    return this.inputEl.value;
  }

  setValue(value: string): this {
    this.inputEl.value = value ?? '';
    return this;
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }

  onChanged(): void {
    void this.changeCallback?.(this.getValue());
  }

  onChange(callback: (value: string) => any): this {
    this.changeCallback = callback;
    return this;
  }
}

export class TextComponent extends AbstractTextComponent<HTMLInputElement> implements O.TextComponent {
  constructor(containerEl: HTMLElement) {
    super(containerEl.createEl('input', { type: 'text', attr: { spellcheck: 'false' } }));
  }
}

export class TextAreaComponent extends AbstractTextComponent<HTMLTextAreaElement> implements O.TextAreaComponent {
  constructor(containerEl: HTMLElement) {
    super(containerEl.createEl('textarea', { attr: { spellcheck: 'false' } }));
  }
}

export class SearchComponent extends AbstractTextComponent<HTMLInputElement> implements O.SearchComponent {
  /** `div.search-input-container` around the input and its clear button [DC §6]. */
  containerEl: HTMLElement;
  clearButtonEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    const wrapper = containerEl.createDiv('search-input-container');
    super(wrapper.createEl('input', { type: 'search', attr: { spellcheck: 'false', enterkeyhint: 'search', placeholder: t('search') } }));
    this.containerEl = wrapper;
    this.clearButtonEl = wrapper.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': t('clearSearch') } });
    this.clearButtonEl.addEventListener('click', () => {
      if (this.disabled) return;
      this.setValue('');
      this.onChanged();
      this.inputEl.focus();
    });
  }

  onChanged(): void {
    super.onChanged();
  }
}

export class MomentFormatComponent extends TextComponent implements O.MomentFormatComponent {
  sampleEl!: HTMLElement;
  defaultFormat: string = '';

  setDefaultFormat(defaultFormat: string): this {
    this.defaultFormat = defaultFormat;
    this.setPlaceholder(defaultFormat);
    this.updateSample();
    return this;
  }

  setSampleEl(sampleEl: HTMLElement): this {
    this.sampleEl = sampleEl;
    this.updateSample();
    return this;
  }

  setValue(value: string): this {
    super.setValue(value);
    this.updateSample();
    return this;
  }

  onChanged(): void {
    super.onChanged();
    this.updateSample();
  }

  updateSample(): void {
    if (!this.sampleEl) return;
    const format = this.getValue() || this.defaultFormat;
    this.sampleEl.setText(moment().format(format));
  }
}

// In its own file because it opens a dialog built from `Modal` and `Setting`; exported from here
// because this is the module the public index takes it from.
export { SecretComponent } from './secret';
