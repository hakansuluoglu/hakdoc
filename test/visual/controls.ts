// `Setting` rows and the bare form controls of dom-and-css §6 and §7.4.
import { add, afterLayout, div, el, icon, span, type Attrs, type Part } from './dom';

export interface SettingOptions {
  name: string;
  desc?: Part[];
  /** Extra classes on `.setting-item`: `mod-toggle`, `setting-item-heading`, `is-disabled`, ... */
  cls?: string;
}

/** One `.setting-item` with its four fixed children; the caller fills `control`. */
export function setting(parent: Node, options: SettingOptions): { item: HTMLDivElement; info: HTMLDivElement; control: HTMLDivElement } {
  const item = div(parent, `setting-item${options.cls ? ` ${options.cls}` : ''}`, undefined, { tabindex: -1 });
  const info = div(item, 'setting-item-info');
  div(info, 'setting-item-name', options.name);
  add(div(info, 'setting-item-description'), ...(options.desc ?? []));
  const control = div(item, 'setting-item-control');
  return { item, info, control };
}

/** The toggle: a label whose state is the class `is-enabled`, not the checkbox. */
export function toggle(parent: Node, on: boolean, disabled = false): HTMLLabelElement {
  const label = el(parent, 'label', `checkbox-container${on ? ' is-enabled' : ''}${disabled ? ' is-disabled' : ''}`, undefined, { tabindex: 0 });
  const box = label.createEl('input', { type: 'checkbox', attr: { tabindex: -1 } });
  box.checked = on;
  box.disabled = disabled;
  return label;
}

export function settingToggle(parent: Node, name: string, on: boolean, desc?: Part[]): HTMLDivElement {
  const row = setting(parent, { name, desc, cls: 'mod-toggle' });
  toggle(row.control, on);
  return row.item;
}

/** `select.dropdown` plus the hidden measuring twin the app uses to fit the width. */
export function dropdown(parent: Node, options: string[], selected = 0, attr?: Attrs): HTMLSelectElement {
  const select = el(parent, 'select', 'dropdown', undefined, attr);
  options.forEach((label, index) => {
    const option = select.createEl('option', { value: String(index), text: label });
    option.selected = index === selected;
  });
  const twin = el(parent, 'select', 'dropdown is-measuring', undefined, { 'aria-hidden': 'true', tabindex: -1 });
  twin.createEl('option', { text: options[selected] ?? '' });
  afterLayout.push(() => {
    select.style.setProperty('--dropdown-fitted-width', `${Math.ceil(twin.getBoundingClientRect().width)}px`);
  });
  return select;
}

export function slider(parent: Node, value: number, min = 0, max = 100, step = 1, showValue = true): HTMLInputElement {
  if (showValue) span(parent, 'slider-value', String(value));
  const input = parent.createEl('input', { cls: 'slider', type: 'range', attr: { min, max, step, 'data-ignore-swipe': 'true' } });
  input.value = String(value);
  input.style.setProperty('--slider-fill-ratio', String((value - min) / (max - min)));
  return input;
}

export interface SearchOptions {
  cls?: string;
  value?: string;
  placeholder?: string;
  decorator?: { icon: string; label: string; active?: boolean };
}

/** `.search-input-container` > `input[type=search]` + clear button (`SearchComponent`). */
export function searchInput(parent: Node, options: SearchOptions = {}): HTMLDivElement {
  const container = div(parent, `search-input-container${options.cls ? ` ${options.cls}` : ''}`);
  container.createEl('input', { type: 'search', value: options.value ?? '', placeholder: options.placeholder ?? 'Search…', attr: { enterkeyhint: 'search', spellcheck: 'false' } });
  div(container, 'search-input-clear-button', undefined, { 'aria-label': 'Clear search' });
  if (options.decorator) {
    icon(div(container, `input-right-decorator clickable-icon${options.decorator.active ? ' is-active' : ''}`, undefined, { 'aria-label': options.decorator.label }), options.decorator.icon);
  }
  return container;
}

export function textIconButton(parent: Node, iconId: string, label: string, cls = '', attr?: Attrs): HTMLDivElement {
  const button = div(parent, `text-icon-button${cls ? ` ${cls}` : ''}`, undefined, attr);
  icon(span(button, 'text-button-icon'), iconId);
  span(button, 'text-button-label', label);
  return button;
}
