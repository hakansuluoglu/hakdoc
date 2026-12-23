// The built-in property widgets: what `app.metadataTypeManager.registeredTypeWidgets` holds.
//
// `render(containerEl, value, ctx)` fills the value cell of one property row with its editor. The
// caller (the properties editor of the Markdown view) owns the row and creates the cell as
// `div.metadata-property-value[data-property-type]`; the elements built here are the ones of
// design/compat/dom-and-css.md §5.3. No CSS is written here.
//
// Every editor reports a committed change through `ctx.onChange(value)` and nothing else: it never
// writes the note itself. The context may be missing or partial; a widget then still renders.
import type * as O from 'obsidian';
import { internalLinkFromUrl, parseWikilinkInner } from '@shared/markdown/links.ts';
import { Keymap } from '../base/keymap';
import { moment } from '../base/moment';
import { setIcon } from '../icons/icons';
import { AbstractInputSuggest } from '../ui/suggest';
import type * as I from '../internal';

// User-visible strings, in one place so they can be localised.
const strings = {
  text: 'Text',
  multitext: 'List',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  datetime: 'Date & time',
  aliases: 'Aliases',
  tags: 'Tags',
  file: 'File',
  folder: 'Folder',
  property: 'Property',
  empty: 'Empty',
  remove: 'Remove',
  editLink: 'Edit link',
  openDailyNote: 'Open daily note',
  addItem: 'Add item',
};

function t(key: keyof typeof strings): string {
  return strings[key];
}

type Ctx = I.PropertyRenderContext;
type FocusMode = 'start' | 'end' | 'both';

function label(ctx: Ctx, fallback: string): string {
  return ctx.key ? ctx.key : fallback;
}

/** Puts the caret at the start or the end of an editable element, or selects all of it. */
function placeCaret(el: HTMLElement, mode: FocusMode = 'end'): void {
  el.focus();
  const selection = el.ownerDocument.defaultView?.getSelection?.();
  if (!selection || typeof el.ownerDocument.createRange !== 'function') return;
  try {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    if (mode !== 'both') range.collapse(mode === 'start');
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // Selection is a nicety; an environment without it still has focus.
  }
}

const BLOCK_ELEMENT = /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE)$/;

/**
 * The text of an editable element as the user sees it. Browsers put line breaks in as elements
 * (`<br>`, or a `<div>` per line), which `textContent` drops, and write runs of spaces with
 * no-break spaces so they survive HTML's white-space collapsing.
 */
function readEditable(el: HTMLElement): string {
  let out = '';
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        out += child.nodeValue ?? '';
      } else if (child.nodeName === 'BR') {
        out += '\n';
      } else if (child.nodeType === 1) {
        if (BLOCK_ELEMENT.test(child.nodeName) && out !== '' && !out.endsWith('\n')) out += '\n';
        walk(child);
      }
    }
  };
  walk(el);
  // The last line break is the one browsers keep at the end of an editable element.
  return out.replace(/\u00a0/g, ' ').replace(/\n$/, '');
}

/** Shows `text` in an editable element, line breaks as `<br>` so no style sheet is needed to see them. */
function writeEditable(el: HTMLElement, text: string): void {
  el.textContent = '';
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (index > 0) el.appendChild(el.ownerDocument.createElement('br'));
    if (line !== '') el.appendChild(el.ownerDocument.createTextNode(line));
  });
}

/** Plain text from the clipboard, never markup, into an editable element. */
function pastePlain(el: HTMLElement): void {
  el.addEventListener('paste', (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData('text/plain');
    if (text === undefined) return;
    event.preventDefault();
    const selection = el.ownerDocument.defaultView?.getSelection?.();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      range.insertNode(el.ownerDocument.createTextNode(text));
      range.collapse(false);
    } else {
      el.textContent = (el.textContent ?? '') + text;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

interface SingleLink {
  /** Link target with subpath. */
  href: string;
  display: string;
}

/** A value that is exactly one wikilink or one internal Markdown link (markdown.md §2.7). */
export function parseSingleLink(value: string): SingleLink | null {
  const wiki = /^\[\[([^\[\]]+)\]\]$/.exec(value);
  if (wiki) {
    const parsed = parseWikilinkInner(wiki[1]!);
    return parsed.link === '' ? null : { href: parsed.link, display: parsed.displayText };
  }
  const markdown = /^\[([^\[\]]*)\]\(([^()\s]+)\)$/.exec(value);
  if (markdown) {
    const href = internalLinkFromUrl(markdown[2]!);
    return href === null || href === '' ? null : { href, display: markdown[1] || href };
  }
  return null;
}

function linkpathOf(href: string): string {
  const hash = href.indexOf('#');
  return hash === -1 ? href : href.slice(0, hash);
}

/** Builds the clickable form of a link value: opens on click, previews on hover, drags as a link. */
function renderLink(parent: HTMLElement, link: SingleLink, ctx: Ctx): HTMLElement {
  const inner = parent.createDiv({ cls: 'metadata-link-inner internal-link', text: link.display });
  inner.setAttribute('data-href', link.href);
  inner.setAttribute('draggable', 'true');
  inner.setAttribute('role', 'link');
  inner.setAttribute('tabindex', '0');
  const app = ctx.app as I.AppInternal | undefined;
  const sourcePath = ctx.sourcePath ?? '';
  if (app?.metadataCache && !app.metadataCache.getFirstLinkpathDest(linkpathOf(link.href), sourcePath)) inner.addClass('is-unresolved');
  const open = (event: MouseEvent | KeyboardEvent): void => {
    event.preventDefault();
    void app?.workspace?.openLinkText(link.href, sourcePath, Keymap.isModEvent(event));
  };
  inner.addEventListener('click', open);
  inner.addEventListener('auxclick', (event) => {
    if (event.button === 1) open(event);
  });
  inner.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') open(event);
  });
  inner.addEventListener('mouseover', (event) => {
    app?.workspace?.trigger('hover-link', { event, source: 'properties', hoverParent: parent, targetEl: inner, linktext: link.href, sourcePath });
  });
  inner.addEventListener('dragstart', (event) => {
    app?.dragManager?.dragLink?.(event, link.href);
  });
  return inner;
}

abstract class Widget implements I.PropertyWidgetComponent {
  constructor(
    readonly type: string,
    readonly containerEl: HTMLElement,
    protected readonly ctx: Ctx,
  ) {}

  abstract focus(mode?: FocusMode): void;
  abstract setValue(value: unknown): void;

  protected change(value: unknown): void {
    this.ctx.onChange?.(value);
  }

  protected blur(): void {
    this.ctx.blur?.();
  }
}

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Completes a value from a list of candidates, where the host has an input suggest. */
function attachSuggest(app: O.App | undefined, inputEl: HTMLElement, candidates: () => string[], onPick: (value: string) => void): void {
  if (!app) return;
  try {
    class ValueSuggest extends AbstractInputSuggest<string> {
      protected getSuggestions(query: string): string[] {
        const needle = query.trim().toLowerCase();
        const out: string[] = [];
        for (const candidate of candidates()) {
          if (needle === '' || candidate.toLowerCase().includes(needle)) out.push(candidate);
          if (out.length >= 50) break;
        }
        return out;
      }

      renderSuggestion(value: string, el: HTMLElement): void {
        el.setText(value);
      }

      selectSuggestion(value: string): void {
        onPick(value);
        this.close();
      }
    }
    new ValueSuggest(app, inputEl as HTMLDivElement);
  } catch {
    // No suggestions on a host without the suggest popup; typing works all the same.
  }
}

class TextWidget extends Widget {
  inputEl: HTMLDivElement;
  private linkEl: HTMLElement | null = null;
  private committed = '';

  constructor(type: string, containerEl: HTMLElement, value: unknown, ctx: Ctx, suggest: boolean) {
    super(type, containerEl, ctx);
    this.inputEl = containerEl.createDiv({ cls: 'metadata-input-longtext' });
    const input = this.inputEl;
    input.setAttribute('contenteditable', 'true');
    input.setAttribute('placeholder', t('empty'));
    input.setAttribute('tabindex', '0');
    input.setAttribute('role', 'textbox');
    input.setAttribute('aria-multiline', 'true');
    input.setAttribute('aria-label', label(ctx, t('text')));
    input.setAttribute('enterkeyhint', 'done');
    pastePlain(input);
    let lineBreakWanted = false;
    input.addEventListener('keydown', (event) => {
      // A key the suggestion popup already took (choosing an entry, closing it) is not ours.
      if (event.isComposing || event.defaultPrevented) return;
      lineBreakWanted = event.key === 'Enter' && event.shiftKey;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        this.commit();
        this.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        writeEditable(input, this.committed);
        input.blur();
        this.blur();
      }
    });
    // On-screen keyboards do not always report Enter as a key; the input event names the intent.
    input.addEventListener('beforeinput', (event) => {
      if (event.inputType !== 'insertParagraph') {
        // The key press was answered some other way (Chrome: a line break of its own): it must not
        // colour a later Enter that arrives without a key event, as on-screen keyboards send it.
        lineBreakWanted = false;
        return;
      }
      event.preventDefault();
      // Safari can report Shift+Enter as a paragraph too; the key that was pressed decides.
      if (lineBreakWanted) {
        lineBreakWanted = false;
        input.ownerDocument.execCommand('insertLineBreak');
        return;
      }
      this.commit();
      this.blur();
    });
    input.addEventListener('blur', () => this.commit());
    if (suggest) {
      const cache = (ctx.app as I.AppInternal | undefined)?.metadataCache;
      attachSuggest(
        ctx.app,
        input,
        () => (ctx.key && cache ? cache.getFrontmatterPropertyValuesForKey(ctx.key) : []),
        (picked) => {
          writeEditable(input, picked);
          this.commit();
        },
      );
    }
    this.setValue(value);
  }

  setValue(value: unknown): void {
    this.committed = asText(value);
    writeEditable(this.inputEl, this.committed);
    this.showLink();
  }

  focus(mode?: FocusMode): void {
    this.showEditor();
    placeCaret(this.inputEl, mode);
  }

  private commit(): void {
    const text = readEditable(this.inputEl);
    if (text !== this.committed) {
      this.committed = text;
      this.change(text);
    }
    this.showLink();
  }

  /** A value that is a single link is shown as that link; the pencil brings the text back. */
  private showLink(): void {
    this.linkEl?.remove();
    this.linkEl = null;
    const link = parseSingleLink(this.committed);
    if (!link || this.inputEl.ownerDocument.activeElement === this.inputEl) {
      this.inputEl.show();
      return;
    }
    const wrapper = this.containerEl.createDiv({ cls: 'metadata-link' });
    renderLink(wrapper, link, this.ctx);
    const flair = wrapper.createDiv({ cls: 'metadata-link-flair' });
    flair.setAttribute('role', 'button');
    flair.setAttribute('tabindex', '0');
    flair.setAttribute('aria-label', t('editLink'));
    setIcon(flair, 'lucide-pencil');
    flair.addEventListener('click', () => this.focus('end'));
    flair.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.focus('end');
      }
    });
    this.linkEl = wrapper;
    this.inputEl.hide();
  }

  private showEditor(): void {
    this.linkEl?.remove();
    this.linkEl = null;
    this.inputEl.show();
  }
}

// ---------------------------------------------------------------------------------------------
// Number, checkbox, date, date and time
// ---------------------------------------------------------------------------------------------

class NumberWidget extends Widget {
  inputEl: HTMLInputElement;
  private committed: number | null = null;

  constructor(containerEl: HTMLElement, value: unknown, ctx: Ctx) {
    super('number', containerEl, ctx);
    this.inputEl = containerEl.createEl('input', { cls: 'metadata-input metadata-input-number', type: 'number' });
    const input = this.inputEl;
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('step', 'any');
    input.setAttribute('placeholder', t('empty'));
    input.setAttribute('aria-label', label(ctx, t('number')));
    input.setAttribute('enterkeyhint', 'done');
    input.addEventListener('change', () => this.commit());
    input.addEventListener('blur', () => this.commit());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commit();
        this.blur();
      } else if (event.key === 'Escape') {
        this.show();
        this.blur();
      }
    });
    this.setValue(value);
  }

  setValue(value: unknown): void {
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    this.committed = Number.isFinite(number) ? number : null;
    this.show();
  }

  focus(): void {
    this.inputEl.focus();
    this.inputEl.select?.();
  }

  private show(): void {
    this.inputEl.value = this.committed === null ? '' : String(this.committed);
  }

  private commit(): void {
    const raw = this.inputEl.value.trim();
    const next = raw === '' ? null : Number(raw);
    if (next !== null && !Number.isFinite(next)) return;
    if (next === this.committed) return;
    this.committed = next;
    this.change(next);
  }
}

class CheckboxWidget extends Widget {
  inputEl: HTMLInputElement;

  constructor(containerEl: HTMLElement, value: unknown, ctx: Ctx) {
    super('checkbox', containerEl, ctx);
    this.inputEl = containerEl.createEl('input', { cls: 'metadata-input-checkbox', type: 'checkbox' });
    this.inputEl.setAttribute('aria-label', label(ctx, t('checkbox')));
    this.inputEl.addEventListener('change', () => {
      this.inputEl.setAttribute('data-indeterminate', 'false');
      this.inputEl.indeterminate = false;
      this.change(this.inputEl.checked);
    });
    this.setValue(value);
  }

  setValue(value: unknown): void {
    // Neither true nor false (an empty property): shown as undecided until the first tap.
    const undecided = typeof value !== 'boolean';
    this.inputEl.checked = value === true;
    this.inputEl.indeterminate = undecided;
    this.inputEl.setAttribute('data-indeterminate', String(undecided));
  }

  focus(): void {
    this.inputEl.focus();
  }
}

const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;
const DATETIME_PREFIX = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/;

class DateWidget extends Widget {
  inputEl: HTMLInputElement;
  linkEl: HTMLElement;
  private committed = '';

  constructor(
    containerEl: HTMLElement,
    value: unknown,
    ctx: Ctx,
    private readonly withTime: boolean,
  ) {
    super(withTime ? 'datetime' : 'date', containerEl, ctx);
    this.inputEl = containerEl.createEl('input', {
      cls: `metadata-input metadata-input-text ${withTime ? 'mod-datetime' : 'mod-date'}`,
      type: withTime ? 'datetime-local' : 'date',
    });
    const input = this.inputEl;
    // Dates up to the year 9999, as the reference allows; browsers default to six-digit years.
    input.setAttribute('max', withTime ? '9999-12-31T23:59' : '9999-12-31');
    if (withTime) input.setAttribute('step', '1');
    input.setAttribute('placeholder', t('empty'));
    input.setAttribute('aria-label', label(ctx, t(withTime ? 'datetime' : 'date')));
    input.addEventListener('change', () => this.commit());
    input.addEventListener('blur', () => this.commit());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commit();
        this.blur();
      }
    });

    // Opens the daily note of that day, when daily notes are in use.
    this.linkEl = containerEl.createDiv({ cls: 'clickable-icon' });
    this.linkEl.setAttribute('aria-label', t('openDailyNote'));
    this.linkEl.setAttribute('role', 'button');
    this.linkEl.setAttribute('tabindex', '0');
    setIcon(this.linkEl, 'lucide-link');
    const open = (event: MouseEvent | KeyboardEvent): void => {
      const target = this.dailyNotePath();
      if (!target) return;
      event.preventDefault();
      void (ctx.app as I.AppInternal | undefined)?.workspace?.openLinkText(target, ctx.sourcePath ?? '', Keymap.isModEvent(event));
    };
    this.linkEl.addEventListener('click', open);
    this.linkEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') open(event);
    });
    this.setValue(value);
  }

  setValue(value: unknown): void {
    this.committed = this.normalise(typeof value === 'string' ? value.trim() : '');
    this.inputEl.value = this.committed;
    this.linkEl.toggle(this.dailyNotePath() !== null);
  }

  focus(): void {
    this.inputEl.focus();
  }

  /** `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm:ss` for a date-time (seconds as the reference writes them); `''` for anything else. */
  private normalise(text: string): string {
    if (!this.withTime) return DATE_PREFIX.test(text) ? text.slice(0, 10) : '';
    const match = DATETIME_PREFIX.exec(text);
    if (match) return match[0].replace(' ', 'T') + (match[1] ? '' : ':00');
    return DATE_PREFIX.test(text) ? `${text.slice(0, 10)}T00:00:00` : '';
  }

  private commit(): void {
    const next = this.normalise(this.inputEl.value);
    if (next === this.committed) return;
    this.committed = next;
    this.change(next === '' ? null : next);
    this.linkEl.toggle(this.dailyNotePath() !== null);
  }

  /** Link text of the day's daily note, or `null` when there is no date or no daily-notes plugin. */
  private dailyNotePath(): string | null {
    if (this.committed === '') return null;
    const app = this.ctx.app as I.AppInternal | undefined;
    const daily = app?.internalPlugins?.getEnabledPluginById?.('daily-notes') as { options?: { format?: string; folder?: string } } | null | undefined;
    if (!daily) return null;
    const day = moment(this.committed.slice(0, 10), 'YYYY-MM-DD', true);
    if (!day.isValid()) return null;
    const name = day.format(daily.options?.format || 'YYYY-MM-DD');
    const folder = (daily.options?.folder ?? '').replace(/^\/+|\/+$/g, '');
    return folder ? `${folder}/${name}` : name;
  }
}

// ---------------------------------------------------------------------------------------------
// Lists: multitext, aliases, tags
// ---------------------------------------------------------------------------------------------

function asList(value: unknown): string[] {
  const out: string[] = [];
  const add = (item: unknown): void => {
    if (item === null || item === undefined) return;
    const text = asText(item);
    if (text !== '') out.push(text);
  };
  if (Array.isArray(value)) value.forEach(add);
  else add(value);
  return out;
}

interface ListOptions {
  type: string;
  /** Turns typed text into a stored item; `''` means "nothing to add". */
  normalize(text: string): string;
  /** Whether an item is one the cache will honour (markdown.md §2.7). */
  valid(item: string): boolean;
  /** Characters that end an item while typing, besides Enter. */
  separators: string[];
  candidates(ctx: Ctx): string[];
}

class ListWidget extends Widget {
  listEl: HTMLElement;
  inputEl: HTMLDivElement;
  private items: string[] = [];

  constructor(
    containerEl: HTMLElement,
    value: unknown,
    ctx: Ctx,
    private readonly options: ListOptions,
  ) {
    super(options.type, containerEl, ctx);
    this.listEl = containerEl.createDiv({ cls: 'multi-select-container' });
    this.listEl.setAttribute('tabindex', '-1');
    this.listEl.setAttribute('role', 'list');
    this.listEl.setAttribute('aria-label', label(ctx, t('multitext')));
    this.inputEl = this.listEl.createDiv({ cls: 'multi-select-input' });
    const input = this.inputEl;
    input.setAttribute('contenteditable', 'true');
    input.setAttribute('tabindex', '0');
    input.setAttribute('role', 'textbox');
    input.setAttribute('aria-label', t('addItem'));
    input.setAttribute('enterkeyhint', 'done');
    pastePlain(input);

    // A tap on the empty part of the cell goes to the input.
    this.listEl.addEventListener('click', (event) => {
      if (event.target === this.listEl) placeCaret(input, 'end');
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.defaultPrevented) return;
      const text = readEditable(input);
      if (event.key === 'Enter' || this.options.separators.includes(event.key)) {
        event.preventDefault();
        if (!this.addTyped() && event.key === 'Enter') this.blur();
      } else if (event.key === 'Backspace' && text === '') {
        event.preventDefault();
        this.pillAt(this.items.length - 1)?.focus();
      } else if (event.key === 'ArrowLeft' && text === '') {
        event.preventDefault();
        this.pillAt(this.items.length - 1)?.focus();
      } else if (event.key === 'Escape') {
        input.textContent = '';
        input.blur();
        this.blur();
      }
    });
    input.addEventListener('beforeinput', (event) => {
      if (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak') return;
      event.preventDefault();
      this.addTyped();
    });
    input.addEventListener('input', () => {
      // Pasted or dictated text can carry several items at once.
      const text = readEditable(input);
      if (/\n/.test(text) || this.options.separators.some((separator) => separator !== ' ' && text.includes(separator))) this.addTyped();
    });
    input.addEventListener('blur', () => this.addTyped());
    attachSuggest(
      ctx.app,
      input,
      () => this.options.candidates(ctx).filter((candidate) => !this.has(candidate)),
      (picked) => {
        input.textContent = picked;
        this.addTyped();
      },
    );
    this.setValue(value);
  }

  setValue(value: unknown): void {
    this.items = asList(value);
    this.renderPills();
  }

  focus(): void {
    placeCaret(this.inputEl, 'end');
  }

  private has(item: string): boolean {
    const wanted = item.toLowerCase();
    return this.items.some((existing) => existing.toLowerCase() === wanted);
  }

  /** Adds what is typed in the input, split at separators. Returns whether anything was typed. */
  private addTyped(): boolean {
    const raw = readEditable(this.inputEl);
    if (raw.trim() === '') {
      if (this.inputEl.childNodes.length > 0) this.inputEl.textContent = '';
      return false;
    }
    this.inputEl.textContent = '';
    const hard = this.options.separators.filter((separator) => separator !== ' ');
    let parts = [raw];
    for (const separator of ['\n', ...hard]) parts = parts.flatMap((part) => part.split(separator));
    let added = false;
    for (const part of parts) {
      const item = this.options.normalize(part);
      if (item === '' || this.has(item)) continue;
      this.items.push(item);
      added = true;
    }
    if (added) {
      this.renderPills();
      this.change([...this.items]);
    }
    return true;
  }

  private removeAt(index: number): void {
    if (index < 0 || index >= this.items.length) return;
    this.items.splice(index, 1);
    this.renderPills();
    this.change([...this.items]);
    // Focus stays in the list: the neighbour, or the input when the list is empty.
    (this.pillAt(Math.min(index, this.items.length - 1)) ?? this.inputEl).focus();
  }

  private pillAt(index: number): HTMLElement | null {
    return index < 0 ? null : ((this.listEl.children[index] as HTMLElement | undefined) ?? null);
  }

  private renderPills(): void {
    for (const pill of Array.from(this.listEl.querySelectorAll(':scope > .multi-select-pill'))) pill.remove();
    this.items.forEach((item, index) => {
      const pill = createDiv({ cls: 'multi-select-pill' });
      pill.setAttribute('tabindex', '0');
      pill.setAttribute('role', 'listitem');
      if (!this.options.valid(item)) pill.addClass('is-invalid');
      const content = pill.createDiv({ cls: 'multi-select-pill-content' });
      const link = parseSingleLink(item);
      if (link) renderLink(content, link, this.ctx);
      else content.createSpan({ text: item });
      const remove = pill.createDiv({ cls: 'multi-select-pill-remove-button' });
      remove.setAttribute('role', 'button');
      remove.setAttribute('aria-label', `${t('remove')}: ${item}`);
      setIcon(remove, 'lucide-x');
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        this.removeAt(index);
      });
      pill.addEventListener('keydown', (event) => {
        if (event.target !== pill) return;
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault();
          this.removeAt(index);
        } else if (event.key === 'ArrowLeft') {
          this.pillAt(index - 1)?.focus();
        } else if (event.key === 'ArrowRight') {
          (this.pillAt(index + 1)?.hasClass('multi-select-pill') ? this.pillAt(index + 1)! : this.inputEl).focus();
        }
      });
      this.listEl.insertBefore(pill, this.inputEl);
    });
  }
}

function tagCandidates(ctx: Ctx): string[] {
  const cache = (ctx.app as I.AppInternal | undefined)?.metadataCache;
  return cache ? Object.keys(cache.getTags()).map((tag) => tag.slice(1)) : [];
}

function valueCandidates(ctx: Ctx): string[] {
  const cache = (ctx.app as I.AppInternal | undefined)?.metadataCache;
  return cache && ctx.key ? cache.getFrontmatterPropertyValuesForKey(ctx.key) : [];
}

const LIST_OPTIONS: Record<'multitext' | 'aliases' | 'tags', ListOptions> = {
  multitext: {
    type: 'multitext',
    normalize: (text) => text.trim(),
    valid: () => true,
    separators: [],
    candidates: valueCandidates,
  },
  aliases: {
    type: 'aliases',
    normalize: (text) => text.trim(),
    valid: () => true,
    separators: [],
    candidates: () => [],
  },
  tags: {
    type: 'tags',
    // The `#` is optional in frontmatter and is not stored.
    normalize: (text) => text.trim().replace(/^#+/, ''),
    // An entry with a blank or a comma is dropped by the cache.
    valid: (item) => item !== '' && !/[\s,]/.test(item),
    separators: [' ', ','],
    candidates: tagCandidates,
  },
};

// ---------------------------------------------------------------------------------------------
// The widget table
// ---------------------------------------------------------------------------------------------

function isStringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' || typeof item === 'number');
}

const empty = (value: unknown): boolean => value === null || value === undefined;

function textWidget(type: string, icon: string, name: keyof typeof strings, suggest: boolean): I.PropertyTypeWidget {
  return {
    type,
    icon,
    name: () => t(name),
    validate: (value) => empty(value) || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean',
    render: (containerEl, value, ctx) => new TextWidget(type, containerEl, value, ctx ?? {}, suggest),
  };
}

function listWidget(kind: 'multitext' | 'aliases' | 'tags', icon: string, reservedKeys: string[]): I.PropertyTypeWidget {
  return {
    type: kind,
    icon,
    name: () => t(kind),
    validate: (value) => empty(value) || typeof value === 'string' || isStringList(value),
    render: (containerEl, value, ctx) => new ListWidget(containerEl, value, ctx ?? {}, LIST_OPTIONS[kind]),
    reservedKeys,
  };
}

/**
 * The eleven registered widget ids (plugin-loader.md §6.8): the eight a user can assign, and
 * `file`, `folder` and `property`, which other parts of the app use and which edit as plain text here.
 */
export function createBuiltinWidgets(): Record<string, I.PropertyTypeWidget> {
  const widgets: I.PropertyTypeWidget[] = [
    listWidget('aliases', 'lucide-forward', ['aliases']),
    {
      type: 'checkbox',
      icon: 'lucide-check-square',
      name: () => t('checkbox'),
      validate: (value) => empty(value) || typeof value === 'boolean',
      render: (containerEl, value, ctx) => new CheckboxWidget(containerEl, value, ctx ?? {}),
    },
    {
      type: 'date',
      icon: 'lucide-calendar',
      name: () => t('date'),
      validate: (value) => empty(value) || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)),
      render: (containerEl, value, ctx) => new DateWidget(containerEl, value, ctx ?? {}, false),
    },
    {
      type: 'datetime',
      icon: 'lucide-clock',
      name: () => t('datetime'),
      validate: (value) => empty(value) || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(value)),
      render: (containerEl, value, ctx) => new DateWidget(containerEl, value, ctx ?? {}, true),
    },
    textWidget('file', 'lucide-file', 'file', false),
    textWidget('folder', 'lucide-folder', 'folder', false),
    // `cssclasses` is a list and stays one.
    listWidget('multitext', 'lucide-list', ['cssclasses']),
    textWidget('property', 'lucide-text', 'property', false),
    {
      type: 'number',
      icon: 'lucide-binary',
      name: () => t('number'),
      validate: (value) => empty(value) || (typeof value === 'number' && Number.isFinite(value)),
      render: (containerEl, value, ctx) => new NumberWidget(containerEl, value, ctx ?? {}),
    },
    listWidget('tags', 'lucide-tags', ['tags']),
    textWidget('text', 'lucide-text', 'text', true),
  ];
  const out: Record<string, I.PropertyTypeWidget> = {};
  for (const widget of widgets) out[widget.type] = widget;
  return out;
}
