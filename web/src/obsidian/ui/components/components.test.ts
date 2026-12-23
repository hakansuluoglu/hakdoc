import { afterEach, describe, expect, it, vi } from 'vitest';
import { moment } from '../../base/moment';
import { fakeApp, tree } from '../testing';
import { BaseComponent, ValueComponent } from './base';
import { ButtonComponent, ConfirmationButton, ExtraButtonComponent } from './buttons';
import { ColorComponent, DisplayValueComponent, DropdownComponent, ProgressBarComponent, SliderComponent, ToggleComponent } from './controls';
import { AbstractTextComponent, MomentFormatComponent, SearchComponent, SecretComponent, TextAreaComponent, TextComponent } from './text';

let host: HTMLElement;
function mount(): HTMLElement {
  host = document.body.createDiv();
  return host;
}
afterEach(() => {
  document.body.empty();
});

function input(el: HTMLElement, value: string, type: string = 'input'): void {
  (el as HTMLInputElement).value = value;
  el.dispatchEvent(new Event(type, { bubbles: type !== 'input' }));
}

describe('BaseComponent and ValueComponent', () => {
  it('then() calls back with the component and chains', () => {
    const button = new ButtonComponent(mount());
    const seen: unknown[] = [];
    expect(button.then((c) => seen.push(c))).toBe(button);
    expect(seen).toEqual([button]);
    expect(button).toBeInstanceOf(BaseComponent);
    expect(button.disabled).toBe(false);
  });

  it('registerOptionListener exposes a getter that also sets', () => {
    const text = new TextComponent(mount());
    const listeners: Record<string, (value?: string) => string> = {};
    expect(text.registerOptionListener(listeners, 'foo')).toBe(text);
    expect(listeners.foo?.('bar')).toBe('bar');
    expect(text.getValue()).toBe('bar');
    expect(listeners.foo?.()).toBe('bar');
    expect(text).toBeInstanceOf(ValueComponent);
  });
});

describe('ButtonComponent', () => {
  it('creates a plain button and applies the role classes', () => {
    const button = new ButtonComponent(mount());
    expect(host.innerHTML).toBe('<button></button>');
    button.setButtonText('Save').setCta();
    expect(button.buttonEl.textContent).toBe('Save');
    expect(button.buttonEl.className).toBe('mod-cta');
    button.removeCta();
    expect(button.buttonEl.className).toBe('');
    // 1.15: a warning is a destructive call to action; the old class stays for themes.
    button.setWarning();
    expect(button.buttonEl.classList.contains('mod-warning')).toBe(true);
    expect(button.buttonEl.classList.contains('mod-destructive')).toBe(true);
    expect(button.buttonEl.classList.contains('mod-cta')).toBe(true);
    button.removeDestructive();
    expect(button.buttonEl.classList.contains('mod-destructive')).toBe(false);
    button.setDestructive().setClass('one two');
    expect(button.buttonEl.classList.contains('mod-destructive')).toBe(true);
    expect(button.buttonEl.classList.contains('one')).toBe(true);
    expect(button.buttonEl.classList.contains('two')).toBe(true);
  });

  it('click, tooltip, icon and disabled', () => {
    const button = new ButtonComponent(mount());
    const onClick = vi.fn();
    button.onClick(onClick).setTooltip('Do it', { placement: 'top' }).setIcon('lucide-plus');
    expect(button.buttonEl.getAttribute('aria-label')).toBe('Do it');
    expect(button.buttonEl.getAttribute('data-tooltip-position')).toBe('top');
    expect(button.buttonEl.querySelector('svg.svg-icon')).not.toBeNull();
    button.buttonEl.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0]).toBeInstanceOf(MouseEvent);
    button.setDisabled(true);
    expect(button.disabled).toBe(true);
    expect(button.buttonEl.disabled).toBe(true);
    button.buttonEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('ExtraButtonComponent', () => {
  it('is a keyboard-reachable clickable icon', () => {
    const extra = new ExtraButtonComponent(mount());
    const el = extra.extraSettingsEl;
    expect(el.className).toBe('clickable-icon extra-setting-button');
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(el.querySelector('svg')).not.toBeNull();
    const onClick = vi.fn();
    extra.onClick(onClick).setTooltip('More').setIcon('lucide-plus');
    expect(el.getAttribute('aria-label')).toBe('More');
    expect(el.querySelectorAll('svg').length).toBe(1);
    el.click();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(onClick).toHaveBeenCalledTimes(3);
    extra.setDisabled(true);
    expect(el.classList.contains('is-disabled')).toBe(true);
    el.click();
    expect(onClick).toHaveBeenCalledTimes(3);
  });
});

describe('ToggleComponent', () => {
  it('is a label whose state is the is-enabled class', () => {
    const toggle = new ToggleComponent(mount());
    expect(tree(host.firstElementChild as Element)).toBe('label.checkbox-container\n  input');
    expect(toggle.toggleEl.getAttribute('tabindex')).toBe('0');
    expect(toggle.checkboxEl.getAttribute('tabindex')).toBe('-1');
    expect(toggle.checkboxEl.type).toBe('checkbox');
    expect(toggle.getValue()).toBe(false);
  });

  it('setValue changes the state without calling back; a click calls back once', () => {
    const toggle = new ToggleComponent(mount());
    const onChange = vi.fn();
    toggle.onChange(onChange);
    expect(toggle.setValue(true)).toBe(toggle);
    expect(toggle.toggleEl.classList.contains('is-enabled')).toBe(true);
    expect(toggle.checkboxEl.checked).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    toggle.toggleEl.click();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(toggle.getValue()).toBe(false);
    toggle.onClick();
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it('answers Space and Enter, and ignores everything while disabled', () => {
    const toggle = new ToggleComponent(mount());
    const onChange = vi.fn();
    toggle.onChange(onChange);
    toggle.toggleEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    toggle.toggleEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(onChange.mock.calls.map((call) => call[0])).toEqual([true, false]);
    toggle.setDisabled(true);
    expect(toggle.toggleEl.classList.contains('is-disabled')).toBe(true);
    toggle.toggleEl.click();
    toggle.onClick();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(toggle.getValue()).toBe(false);
  });
});

describe('text components', () => {
  it('TextComponent: input[type=text][spellcheck=false], onChange on input only', () => {
    const text = new TextComponent(mount());
    expect(text.inputEl.tagName).toBe('INPUT');
    expect(text.inputEl.type).toBe('text');
    expect(text.inputEl.getAttribute('spellcheck')).toBe('false');
    const onChange = vi.fn();
    text.onChange(onChange).setPlaceholder('Type').setValue('abc');
    expect(text.inputEl.placeholder).toBe('Type');
    expect(text.getValue()).toBe('abc');
    expect(onChange).not.toHaveBeenCalled();
    // What plugins dispatch themselves: a non-bubbling InputEvent on the element.
    text.inputEl.value = 'abcd';
    text.inputEl.dispatchEvent(new InputEvent('input'));
    expect(onChange).toHaveBeenCalledWith('abcd');
    text.onChanged();
    expect(onChange).toHaveBeenCalledTimes(2);
    text.setDisabled(true);
    expect(text.inputEl.disabled).toBe(true);
    expect(text).toBeInstanceOf(AbstractTextComponent);
  });

  it('TextAreaComponent wraps a textarea', () => {
    const area = new TextAreaComponent(mount());
    expect(area.inputEl.tagName).toBe('TEXTAREA');
    expect(area.inputEl.getAttribute('spellcheck')).toBe('false');
    const onChange = vi.fn();
    area.onChange(onChange);
    input(area.inputEl, 'x');
    expect(onChange).toHaveBeenCalledWith('x');
  });

  it('SearchComponent: container, search input, clear button', () => {
    const search = new SearchComponent(mount());
    expect(tree(host.firstElementChild as Element)).toBe('div.search-input-container\n  input\n  div.search-input-clear-button');
    expect(search.inputEl.type).toBe('search');
    expect(search.clearButtonEl.getAttribute('aria-label')).toBeTruthy();
    const onChange = vi.fn();
    search.onChange(onChange);
    input(search.inputEl, 'needle');
    expect(onChange).toHaveBeenLastCalledWith('needle');
    search.clearButtonEl.click();
    expect(search.getValue()).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('MomentFormatComponent keeps a sample in step and falls back to the default format', () => {
    const format = new MomentFormatComponent(mount());
    const sample = host.createSpan();
    format.setDefaultFormat('YYYY-MM-DD').setSampleEl(sample);
    expect(format.inputEl.placeholder).toBe('YYYY-MM-DD');
    expect(sample.textContent).toBe(moment().format('YYYY-MM-DD'));
    format.setValue('YYYY');
    expect(sample.textContent).toBe(moment().format('YYYY'));
    const onChange = vi.fn();
    format.onChange(onChange);
    input(format.inputEl, '[x]');
    expect(sample.textContent).toBe('x');
    expect(onChange).toHaveBeenCalledWith('[x]');
    // No sample element yet: nothing to update, nothing thrown.
    expect(() => new MomentFormatComponent(host).setValue('YYYY')).not.toThrow();
  });
});

describe('DropdownComponent', () => {
  it('select.dropdown with options; change calls back, setValue does not', () => {
    const dropdown = new DropdownComponent(mount());
    expect(dropdown.selectEl.className).toBe('dropdown');
    dropdown.addOption('a', 'Alpha').addOptions({ b: 'Beta', c: 'Gamma' });
    expect(Array.from(dropdown.selectEl.options, (o) => [o.value, o.text])).toEqual([
      ['a', 'Alpha'],
      ['b', 'Beta'],
      ['c', 'Gamma'],
    ]);
    const onChange = vi.fn();
    dropdown.onChange(onChange).setValue('b');
    expect(dropdown.getValue()).toBe('b');
    expect(onChange).not.toHaveBeenCalled();
    input(dropdown.selectEl, 'c', 'change');
    expect(onChange).toHaveBeenCalledWith('c');
    dropdown.setDisabled(true);
    expect(dropdown.selectEl.disabled).toBe(true);
    // The measuring twin never stays behind.
    expect(host.querySelectorAll('select').length).toBe(1);
  });
});

describe('SliderComponent', () => {
  it('value label, range input, fill ratio', () => {
    const slider = new SliderComponent(mount());
    expect(tree(host)).toBe('div\n  span.slider-value\n  input.slider');
    expect(slider.sliderEl.type).toBe('range');
    expect(slider.sliderEl.hasAttribute('data-ignore-swipe')).toBe(true);
    slider.setLimits(0, 10, 0.5).setValue(2.5);
    expect(slider.sliderEl.getAttribute('min')).toBe('0');
    expect(slider.sliderEl.getAttribute('max')).toBe('10');
    expect(slider.sliderEl.getAttribute('step')).toBe('0.5');
    expect(slider.getValue()).toBe(2.5);
    expect(slider.getValuePretty()).toBe('2.5');
    expect(slider.valueEl.textContent).toBe('2.5');
    expect(slider.sliderEl.style.getPropertyValue('--slider-fill-ratio')).toBe('0.25');
    slider.setDisplayFormat((value) => `${value * 10}%`);
    expect(slider.valueEl.textContent).toBe('25%');
    expect(slider.setDynamicTooltip()).toBe(slider);
  });

  it('calls back on release by default and while dragging when instant', () => {
    const slider = new SliderComponent(mount());
    const onChange = vi.fn();
    slider.setLimits(0, 100, 1).onChange(onChange).setValue(10);
    expect(onChange).not.toHaveBeenCalled();
    input(slider.sliderEl, '20');
    expect(onChange).not.toHaveBeenCalled();
    expect(slider.valueEl.textContent).toBe('20');
    input(slider.sliderEl, '30', 'change');
    expect(onChange.mock.calls).toEqual([[30]]);
    slider.setInstant(true);
    input(slider.sliderEl, '40');
    input(slider.sliderEl, '40', 'change');
    expect(onChange.mock.calls).toEqual([[30], [40]]);
  });
});

describe('ColorComponent', () => {
  it('converts between hex, RGB and HSL', () => {
    const color = new ColorComponent(mount());
    expect(color.colorPickerEl.type).toBe('color');
    color.setValue('#ff0000');
    expect(color.getValue()).toBe('#ff0000');
    expect(color.getValueRgb()).toEqual({ r: 255, g: 0, b: 0 });
    expect(color.getValueHsl()).toEqual({ h: 0, s: 100, l: 50 });
    color.setValueRgb({ r: 0, g: 128, b: 255 });
    expect(color.getValue()).toBe('#0080ff');
    color.setValueHsl({ h: 120, s: 100, l: 25 });
    expect(color.getValue()).toBe('#008000');
    expect(color.getValueHsl()).toEqual({ h: 120, s: 100, l: 25 });
    color.setValue('#abc');
    expect(color.getValue()).toBe('#aabbcc');
    const onChange = vi.fn();
    color.onChange(onChange);
    input(color.colorPickerEl, '#123456', 'change');
    expect(onChange).toHaveBeenCalledWith('#123456');
  });
});

describe('ProgressBarComponent and DisplayValueComponent', () => {
  it('progress bar: inner width follows the clamped value', () => {
    const bar = new ProgressBarComponent(mount());
    expect(tree(host.firstElementChild as Element)).toBe('div.setting-progress-bar\n  div.setting-progress-bar-inner');
    bar.setValue(40);
    expect(bar.getValue()).toBe(40);
    expect((host.querySelector('.setting-progress-bar-inner') as HTMLElement).style.width).toBe('40%');
    bar.setValue(400);
    expect(bar.getValue()).toBe(100);
  });

  it('display value: text and warning status', () => {
    const value = new DisplayValueComponent(mount());
    value.setValue('On').setStatus('warning');
    expect(value.valueEl.textContent).toBe('On');
    expect(value.valueEl.classList.contains('mod-warning')).toBe(true);
    value.setValue(null).setStatus(null);
    expect(value.valueEl.textContent).toBe('');
    expect(value.valueEl.classList.contains('mod-warning')).toBe(false);
  });
});

describe('ConfirmationButton', () => {
  it('closes its owner after the handler unless the result is truthy', async () => {
    const owner = { close: vi.fn(), initialFocusEl: null as HTMLElement | null };
    const button = new ConfirmationButton(mount(), owner);
    button.buttonEl.click();
    expect(owner.close).toHaveBeenCalledTimes(1);
    button.onClick(() => true);
    button.buttonEl.click();
    expect(owner.close).toHaveBeenCalledTimes(1);
    button.onClick(async () => false);
    button.buttonEl.click();
    expect(owner.close).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(owner.close).toHaveBeenCalledTimes(2);
    button.setInitialFocus().setCancel().setSecondary();
    expect(owner.initialFocusEl).toBe(button.buttonEl);
    expect(button.buttonEl.classList.contains('mod-cancel')).toBe(true);
  });
});

describe('SecretComponent', () => {
  it('lists the stored secrets and reports the chosen name', () => {
    const secrets = new Map([['api-key', 'x']]);
    const secretStorage = {
      listSecrets: () => [...secrets.keys()],
      getSecret: (id: string) => secrets.get(id) ?? null,
      setSecret: (id: string, value: string) => void secrets.set(id, value),
    };
    const { app, stop } = fakeApp({ secretStorage });
    const secret = new SecretComponent(app, mount());
    const select = host.querySelector('select') as HTMLSelectElement;
    expect(Array.from(select.options, (o) => o.value)).toEqual(['', 'api-key']);
    const onChange = vi.fn();
    secret.onChange(onChange).setValue('api-key');
    expect(select.value).toBe('api-key');
    expect(onChange).not.toHaveBeenCalled();
    input(select, '', 'change');
    expect(onChange).toHaveBeenLastCalledWith(null);
    // A name that is not stored stays selectable, so the choice is not silently lost.
    secret.setValue('other');
    expect(select.value).toBe('other');

    // Adding a secret through the dialog stores it and selects it.
    (host.querySelector('.extra-setting-button') as HTMLElement).click();
    const modal = document.body.querySelector('.modal') as HTMLElement;
    const [idInput, valueInput] = Array.from(modal.querySelectorAll('input'));
    input(idInput as HTMLElement, 'Bad Name');
    (modal.querySelector('button.mod-cta') as HTMLElement).click();
    expect(modal.querySelector('.setting-item.is-invalid')).not.toBeNull();
    expect(document.body.contains(modal)).toBe(true);
    input(idInput as HTMLElement, 'new-key');
    input(valueInput as HTMLElement, 's3cret');
    (modal.querySelector('button.mod-cta') as HTMLElement).click();
    expect(document.body.contains(modal)).toBe(false);
    expect(secrets.get('new-key')).toBe('s3cret');
    expect(select.value).toBe('new-key');
    expect(onChange).toHaveBeenLastCalledWith('new-key');
    stop();
  });
});
