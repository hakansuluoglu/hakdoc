import type * as O from 'obsidian';
import { setTooltip } from '../tooltip';
import { ValueComponent } from './base';

export class ToggleComponent extends ValueComponent<boolean> implements O.ToggleComponent {
  toggleEl: HTMLElement;
  /** The native checkbox inside the label; the visible state is the label's `is-enabled` class [DC §7.4]. */
  checkboxEl: HTMLInputElement;
  changeCallback: ((value: boolean) => unknown) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.toggleEl = containerEl.createEl('label', { cls: 'checkbox-container', attr: { tabindex: '0' } });
    this.checkboxEl = this.toggleEl.createEl('input', { type: 'checkbox', attr: { tabindex: '-1' } });
    this.toggleEl.setAttribute('role', 'switch');
    this.toggleEl.setAttribute('aria-checked', 'false');
    this.toggleEl.addEventListener('click', (evt) => {
      // A click on the label would be repeated on the checkbox and toggle twice. A click on the
      // checkbox itself must keep its default, or the browser reverts `checked` afterwards.
      if (evt.target !== this.checkboxEl) evt.preventDefault();
      this.onClick();
    });
    this.toggleEl.addEventListener('keydown', (evt) => {
      if (evt.target !== this.toggleEl || evt.isComposing) return;
      if (evt.key === ' ' || evt.key === 'Enter') {
        evt.preventDefault();
        this.onClick();
      }
    });
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.toggleEl.toggleClass('is-disabled', disabled);
    this.checkboxEl.disabled = disabled;
    if (disabled) this.toggleEl.setAttribute('aria-disabled', 'true');
    else this.toggleEl.removeAttribute('aria-disabled');
    return this;
  }

  getValue(): boolean {
    return this.toggleEl.hasClass('is-enabled');
  }

  setValue(on: boolean): this {
    const value = Boolean(on);
    this.toggleEl.toggleClass('is-enabled', value);
    this.toggleEl.setAttribute('aria-checked', String(value));
    this.checkboxEl.checked = value;
    return this;
  }

  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    setTooltip(this.toggleEl, tooltip, options);
    return this;
  }

  onClick(): void {
    if (this.disabled) {
      // Keeps the native checkbox in step when the click reached it directly.
      this.checkboxEl.checked = this.getValue();
      return;
    }
    this.setValue(!this.getValue());
    void this.changeCallback?.(this.getValue());
  }

  onChange(callback: (value: boolean) => any): this {
    this.changeCallback = callback;
    return this;
  }
}

export class DropdownComponent extends ValueComponent<string> implements O.DropdownComponent {
  selectEl: HTMLSelectElement;
  changeCallback: ((value: string) => unknown) | null = null;
  private fitScheduled: boolean = false;

  constructor(containerEl: HTMLElement) {
    super();
    this.selectEl = containerEl.createEl('select', { cls: 'dropdown' });
    this.selectEl.addEventListener('change', () => {
      this.fitWidth();
      void this.changeCallback?.(this.getValue());
    });
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.selectEl.disabled = disabled;
    return this;
  }

  addOption(value: string, display: string): this {
    this.selectEl.createEl('option', { value, text: display });
    this.scheduleFit();
    return this;
  }

  addOptions(options: Record<string, string>): this {
    for (const value of Object.keys(options)) this.addOption(value, options[value] as string);
    return this;
  }

  getValue(): string {
    return this.selectEl.value;
  }

  setValue(value: string): this {
    this.selectEl.value = value;
    this.scheduleFit();
    return this;
  }

  onChange(callback: (value: string) => any): this {
    this.changeCallback = callback;
    return this;
  }

  private scheduleFit(): void {
    if (this.fitScheduled) return;
    this.fitScheduled = true;
    const run = (): void => {
      this.fitScheduled = false;
      this.fitWidth();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  /**
   * Publishes the width the select needs for its current option as `--dropdown-fitted-width`
   * [DC §7.4, §11.2]. The measuring twin of the reference stays in the DOM; ours lives for one
   * measurement, so a stylesheet that does not hide `.is-measuring` never shows a second select.
   */
  private fitWidth(): void {
    const select = this.selectEl;
    if (!select.isConnected || select.getClientRects().length === 0) return;
    const twin = select.ownerDocument.createElement('select');
    twin.className = `${select.className} is-measuring`;
    twin.setAttribute('aria-hidden', 'true');
    twin.tabIndex = -1;
    twin.style.setProperty('position', 'absolute');
    twin.style.setProperty('visibility', 'hidden');
    twin.style.setProperty('pointer-events', 'none');
    twin.style.setProperty('width', 'auto');
    twin.style.setProperty('--dropdown-fitted-width', 'auto');
    const option = select.selectedOptions[0];
    twin.createEl('option', { text: option ? option.text : '' });
    select.after(twin);
    const width = twin.getBoundingClientRect().width;
    twin.remove();
    if (width > 0) select.style.setProperty('--dropdown-fitted-width', `${Math.ceil(width)}px`);
  }
}

export class SliderComponent extends ValueComponent<number> implements O.SliderComponent {
  sliderEl: HTMLInputElement;
  /** `span.slider-value` in front of the slider: the current value, always shown since 1.13 [DC §7.4]. */
  valueEl: HTMLElement;
  changeCallback: ((value: number) => unknown) | null = null;
  private instant: boolean = false;
  private displayFormat: ((value: number) => string) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.valueEl = containerEl.createSpan('slider-value');
    this.sliderEl = containerEl.createEl('input', { cls: 'slider', type: 'range', attr: { 'data-ignore-swipe': 'true' } });
    this.sliderEl.addEventListener('input', () => {
      this.refresh();
      if (this.instant) void this.changeCallback?.(this.getValue());
    });
    this.sliderEl.addEventListener('change', () => {
      this.refresh();
      if (!this.instant) void this.changeCallback?.(this.getValue());
    });
    this.refresh();
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.sliderEl.disabled = disabled;
    return this;
  }

  setInstant(instant: boolean): this {
    this.instant = instant;
    return this;
  }

  setLimits(min: number | null, max: number | null, step: number | 'any'): this {
    const set = (name: string, value: number | string | null): void => {
      if (value === null || value === undefined) this.sliderEl.removeAttribute(name);
      else this.sliderEl.setAttribute(name, String(value));
    };
    // The value is re-applied because the browser clamps it against the limits of the moment.
    const value = this.sliderEl.value;
    set('min', min);
    set('max', max);
    set('step', step);
    this.sliderEl.value = value;
    this.refresh();
    return this;
  }

  getValue(): number {
    return Number(this.sliderEl.value);
  }

  setValue(value: number): this {
    this.sliderEl.value = String(value);
    this.refresh();
    return this;
  }

  getValuePretty(): string {
    const value = this.getValue();
    return this.displayFormat ? this.displayFormat(value) : String(value);
  }

  setDisplayFormat(format: (value: number) => string): this {
    this.displayFormat = format;
    this.refresh();
    return this;
  }

  setDynamicTooltip(): this {
    // Deprecated upstream: the value is always shown inline (`valueEl`).
    return this;
  }

  onChange(callback: (value: number) => any): this {
    this.changeCallback = callback;
    return this;
  }

  /** Updates the inline value and the fill ratio the track is painted from. */
  private refresh(): void {
    const value = this.getValue();
    const min = this.sliderEl.min === '' ? 0 : Number(this.sliderEl.min);
    const max = this.sliderEl.max === '' ? 100 : Number(this.sliderEl.max);
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
    this.sliderEl.style.setProperty('--slider-fill-ratio', String(Number(ratio.toFixed(4))));
    let text: string;
    try {
      text = this.getValuePretty();
    } catch (error) {
      console.error(error);
      text = String(value);
    }
    this.valueEl.setText(text);
    this.sliderEl.setAttribute('aria-valuetext', text);
  }
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
}

function rgbToHex(rgb: O.RGB): string {
  return '#' + [rgb.r, rgb.g, rgb.b].map((part) => clampByte(part).toString(16).padStart(2, '0')).join('');
}

function hexToRgb(hex: string): O.RGB {
  let digits = String(hex ?? '').trim().replace(/^#/, '');
  if (digits.length === 3 || digits.length === 4) digits = Array.from(digits.slice(0, 3), (digit) => digit + digit).join('');
  const match = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(digits);
  if (!match) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(match[1] as string, 16), g: parseInt(match[2] as string, 16), b: parseInt(match[3] as string, 16) };
}

function rgbToHsl(rgb: O.RGB): O.HSL {
  const r = clampByte(rgb.r) / 255;
  const g = clampByte(rgb.g) / 255;
  const b = clampByte(rgb.b) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToRgb(hsl: O.HSL): O.RGB {
  const h = (((Number(hsl.h) || 0) % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, Number(hsl.s) || 0)) / 100;
  const l = Math.max(0, Math.min(100, Number(hsl.l) || 0)) / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - chroma / 2;
  const [r, g, b] =
    h < 60 ? [chroma, x, 0] : h < 120 ? [x, chroma, 0] : h < 180 ? [0, chroma, x] : h < 240 ? [0, x, chroma] : h < 300 ? [x, 0, chroma] : [chroma, 0, x];
  return { r: clampByte((r + m) * 255), g: clampByte((g + m) * 255), b: clampByte((b + m) * 255) };
}

export class ColorComponent extends ValueComponent<string> implements O.ColorComponent {
  colorPickerEl: HTMLInputElement;
  changeCallback: ((value: string) => unknown) | null = null;

  constructor(containerEl: HTMLElement) {
    super();
    this.colorPickerEl = containerEl.createEl('input', { type: 'color' });
    // `change` fires once when the picker is dismissed; `input` would call back for every shade
    // the user drags through, and plugins save their data file from this callback.
    this.colorPickerEl.addEventListener('change', () => void this.changeCallback?.(this.getValue()));
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.colorPickerEl.disabled = disabled;
    return this;
  }

  getValue(): O.HexString {
    return this.colorPickerEl.value;
  }

  getValueRgb(): O.RGB {
    return hexToRgb(this.getValue());
  }

  getValueHsl(): O.HSL {
    return rgbToHsl(this.getValueRgb());
  }

  setValue(value: O.HexString): this {
    // A colour input only accepts `#rrggbb`; shorthand and alpha forms are normalised to it.
    this.colorPickerEl.value = rgbToHex(hexToRgb(value));
    return this;
  }

  setValueRgb(rgb: O.RGB): this {
    this.colorPickerEl.value = rgbToHex(rgb);
    return this;
  }

  setValueHsl(hsl: O.HSL): this {
    return this.setValueRgb(hslToRgb(hsl));
  }

  onChange(callback: (value: string) => any): this {
    this.changeCallback = callback;
    return this;
  }
}

export class ProgressBarComponent extends ValueComponent<number> implements O.ProgressBarComponent {
  progressBar: HTMLElement;
  lineEl: HTMLElement;
  private value: number = 0;

  constructor(containerEl: HTMLElement) {
    super();
    this.progressBar = containerEl.createDiv({
      cls: 'setting-progress-bar',
      attr: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' },
    });
    this.lineEl = this.progressBar.createDiv('setting-progress-bar-inner');
    this.setValue(0);
  }

  getValue(): number {
    return this.value;
  }

  setValue(value: number): this {
    this.value = Math.max(0, Math.min(100, Number(value) || 0));
    this.lineEl.style.width = `${this.value}%`;
    this.progressBar.setAttribute('aria-valuenow', String(this.value));
    return this;
  }
}

export class DisplayValueComponent implements O.DisplayValueComponent {
  valueEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.valueEl = containerEl.createDiv('setting-item-display-value');
  }

  setValue(value: string | null): this {
    this.valueEl.setText(value ?? '');
    return this;
  }

  setStatus(status: 'warning' | null): this {
    this.valueEl.toggleClass('mod-warning', status === 'warning');
    return this;
  }
}
