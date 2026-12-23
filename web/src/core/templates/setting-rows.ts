// Setting rows shared by the note-creating core plugins: a vault path with suggestions and an
// inline warning, and a Moment.js format with a live sample.
import type { App, Setting } from 'obsidian';
import { PathSuggest, type PathKind } from './path-suggest';

let nextId = 0;

/**
 * Names a field after its row. Through `aria-labelledby` rather than `aria-label`: the app shows
 * every `aria-label` as a tooltip, which would repeat the row's name right next to it.
 */
export function labelByName(setting: Setting, inputEl: HTMLElement): void {
  if (!setting.nameEl.id) setting.nameEl.id = `core-setting-name-${++nextId}`;
  inputEl.setAttribute('aria-labelledby', setting.nameEl.id);
}

export interface PathRowOptions {
  kind: PathKind;
  /** File extensions offered, for `kind: 'file'`. */
  extensions?: string[];
  placeholder?: string;
  value: string;
  onChange(value: string): void;
  /** A message to show under the row for the current value, or `null` when it is fine. */
  validate?(value: string): string | null;
}

/** Adds a text field holding a vault path to `setting`. */
export function addPathField(app: App, setting: Setting, options: PathRowOptions): void {
  setting.addText((text) => {
    const check = (value: string): void => {
      setting.setErrorMessage(options.validate ? options.validate(value) : null);
    };
    labelByName(setting, text.inputEl);
    text.inputEl.setAttribute('dir', 'auto');
    if (options.placeholder) text.setPlaceholder(options.placeholder);
    text.setValue(options.value);
    text.onChange((value) => {
      options.onChange(value);
      check(value);
    });
    new PathSuggest(app, text.inputEl, options.kind, options.extensions ?? null);
    check(options.value);
  });
}

export interface FormatRowOptions {
  defaultFormat: string;
  value: string;
  /** Text before the sample, for example "Today's note would be: ". */
  sampleLabel: string;
  onChange(value: string): void;
  validate?(value: string): string | null;
}

/** Adds a Moment.js format field to `setting`, with a sample of the current moment under the description. */
export function addFormatField(setting: Setting, options: FormatRowOptions): void {
  const sampleLine = setting.descEl.createDiv({ cls: 'setting-item-format-sample' });
  sampleLine.appendText(options.sampleLabel);
  const sampleEl = sampleLine.createEl('b', { cls: 'u-pop' });
  setting.addMomentFormat((format) => {
    const check = (value: string): void => {
      setting.setErrorMessage(options.validate ? options.validate(value) : null);
    };
    labelByName(setting, format.inputEl);
    format.inputEl.setAttribute('autocapitalize', 'off');
    format.inputEl.setAttribute('autocorrect', 'off');
    format.setDefaultFormat(options.defaultFormat).setValue(options.value).setSampleEl(sampleEl);
    format.onChange((value) => {
      options.onChange(value);
      check(value);
    });
    check(options.value);
  });
}
