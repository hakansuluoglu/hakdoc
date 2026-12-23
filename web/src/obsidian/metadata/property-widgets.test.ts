import { beforeEach, describe, expect, it } from 'vitest';
import type * as I from '../internal';
import { createBuiltinWidgets, parseSingleLink } from './property-widgets';

const widgets = createBuiltinWidgets();

interface Harness {
  el: HTMLElement;
  component: I.PropertyWidgetComponent;
  changes: unknown[];
  blurs: number;
  opened: Array<[string, string]>;
}

/** Renders a widget into a value cell the way the properties editor does. */
function render(type: string, value: unknown, extra: Partial<I.PropertyRenderContext> & { daily?: { format?: string; folder?: string } | null; missing?: string[] } = {}): Harness {
  const el = document.body.createDiv({ cls: 'metadata-property-value' });
  el.setAttribute('data-property-type', type);
  const harness: Harness = { el, component: undefined as never, changes: [], blurs: 0, opened: [] };
  const app = {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => (extra.missing?.includes(linkpath) ? null : { path: `${linkpath}.md` }),
      getFrontmatterPropertyValuesForKey: () => ['alpha', 'beta'],
      getTags: () => ({ '#one': 1, '#two/three': 2 }),
    },
    workspace: {
      openLinkText: async (linktext: string, sourcePath: string) => void harness.opened.push([linktext, sourcePath]),
      trigger: () => {},
    },
    internalPlugins: { getEnabledPluginById: (id: string) => (id === 'daily-notes' && extra.daily ? { options: extra.daily } : null) },
  };
  const ctx: I.PropertyRenderContext = {
    app: app as never,
    key: 'prop',
    sourcePath: 'Notes/Source.md',
    onChange: (next) => void harness.changes.push(next),
    blur: () => void (harness.blurs += 1),
    ...extra,
  };
  harness.component = widgets[type]!.render(el, value, ctx) as I.PropertyWidgetComponent;
  return harness;
}

function key(target: Element, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function type(target: HTMLElement, text: string): void {
  target.textContent = text;
  target.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  document.body.empty();
});

describe('text', () => {
  it('builds the editable element of the contract and commits on blur', () => {
    const { el, component, changes } = render('text', 'hello');
    const input = el.querySelector<HTMLElement>('.metadata-input-longtext')!;
    expect(el.children).toHaveLength(1);
    expect(input.getAttribute('contenteditable')).toBe('true');
    expect(input.getAttribute('tabindex')).toBe('0');
    expect(input.hasAttribute('placeholder')).toBe(true);
    expect(input.getAttribute('aria-label')).toBe('prop');
    expect(input.textContent).toBe('hello');
    expect(component.type).toBe('text');
    expect(component.containerEl).toBe(el);

    input.dispatchEvent(new Event('blur'));
    expect(changes).toEqual([]);
    type(input, 'hello world');
    input.dispatchEvent(new Event('blur'));
    expect(changes).toEqual(['hello world']);
    type(input, '');
    input.dispatchEvent(new Event('blur'));
    expect(changes).toEqual(['hello world', '']);
  });

  it('Enter commits and gives focus back, Shift+Enter does not, Escape reverts', () => {
    const h = render('text', 'one');
    const input = h.el.querySelector<HTMLElement>('.metadata-input-longtext')!;
    type(input, 'two');
    expect(key(input, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(h.changes).toEqual([]);
    expect(key(input, 'Enter').defaultPrevented).toBe(true);
    expect(h.changes).toEqual(['two']);
    expect(h.blurs).toBe(1);
    type(input, 'three');
    key(input, 'Escape');
    expect(input.textContent).toBe('two');
    expect(h.changes).toEqual(['two']);
  });

  it('shows other scalars as text and nothing for an empty value', () => {
    expect(render('text', 42).el.textContent).toBe('42');
    expect(render('text', false).el.textContent).toBe('false');
    expect(render('text', null).el.querySelector('.metadata-input-longtext')!.textContent).toBe('');
    expect(render('text', { a: 1 }).el.textContent).toBe('{"a":1}');
  });

  it('a value that is one link renders as that link and opens it', () => {
    const h = render('text', '[[Target Note#Part|Shown]]', { missing: ['Gone'] });
    const link = h.el.querySelector<HTMLElement>('.metadata-link > .metadata-link-inner.internal-link')!;
    expect(link.textContent).toBe('Shown');
    expect(link.getAttribute('data-href')).toBe('Target Note#Part');
    expect(link.getAttribute('draggable')).toBe('true');
    expect(link.hasClass('is-unresolved')).toBe(false);
    expect(h.el.querySelector('.metadata-link > .metadata-link-flair')!.getAttribute('aria-label')).toBeTruthy();
    expect(h.el.querySelector<HTMLElement>('.metadata-input-longtext')!.style.display).toBe('none');
    link.click();
    expect(h.opened).toEqual([['Target Note#Part', 'Notes/Source.md']]);

    const missing = render('text', '[[Gone]]', { missing: ['Gone'] });
    expect(missing.el.querySelector('.metadata-link-inner')!.hasClass('is-unresolved')).toBe(true);
  });

  it('the pencil brings the raw text back; leaving it shows the link again', () => {
    const h = render('text', '[[A]]');
    h.el.querySelector<HTMLElement>('.metadata-link-flair')!.click();
    const input = h.el.querySelector<HTMLElement>('.metadata-input-longtext')!;
    expect(h.el.querySelector('.metadata-link')).toBeNull();
    expect(input.style.display).not.toBe('none');
    expect(input.textContent).toBe('[[A]]');
    type(input, '[[B|bee]]');
    input.blur();
    input.dispatchEvent(new Event('blur'));
    expect(h.changes).toEqual(['[[B|bee]]']);
    expect(h.el.querySelector('.metadata-link-inner')!.textContent).toBe('bee');
  });

  it('setValue shows another value without reporting a change', () => {
    const h = render('text', 'a');
    h.component.setValue('b');
    expect(h.el.querySelector('.metadata-input-longtext')!.textContent).toBe('b');
    h.component.setValue('[[L]]');
    expect(h.el.querySelector('.metadata-link-inner')!.textContent).toBe('L');
    expect(h.changes).toEqual([]);
  });

  it('renders without a context', () => {
    const el = document.body.createDiv();
    const component = widgets.text!.render(el, '[[A]]', undefined as never) as I.PropertyWidgetComponent;
    expect(el.querySelector('.metadata-link-inner')).not.toBeNull();
    el.querySelector<HTMLElement>('.metadata-link-inner')!.click();
    component.focus();
    const input = el.querySelector<HTMLElement>('.metadata-input-longtext')!;
    type(input, 'x');
    input.dispatchEvent(new Event('blur'));
  });
});

describe('parseSingleLink', () => {
  it('accepts exactly one wikilink or internal Markdown link', () => {
    expect(parseSingleLink('[[A#B]]')).toEqual({ href: 'A#B', display: 'A > B' });
    expect(parseSingleLink('[[A|x]]')).toEqual({ href: 'A', display: 'x' });
    expect(parseSingleLink('[text](Some%20Note.md)')).toEqual({ href: 'Some Note.md', display: 'text' });
    expect(parseSingleLink('[text](https://example.com)')).toBeNull();
    expect(parseSingleLink('see [[A]]')).toBeNull();
    expect(parseSingleLink('[[A]] [[B]]')).toBeNull();
    expect(parseSingleLink('plain')).toBeNull();
  });
});

describe('number', () => {
  it('builds the number input and reports numbers, or null when emptied', () => {
    const h = render('number', 3);
    const input = h.el.querySelector<HTMLInputElement>('input.metadata-input.metadata-input-number')!;
    expect(input.type).toBe('number');
    expect(input.getAttribute('inputmode')).toBe('decimal');
    expect(input.getAttribute('step')).toBe('any');
    expect(input.value).toBe('3');
    input.value = '4.5';
    input.dispatchEvent(new Event('change'));
    input.dispatchEvent(new Event('blur'));
    expect(h.changes).toEqual([4.5]);
    input.value = '';
    key(input, 'Enter');
    expect(h.changes).toEqual([4.5, null]);
    expect(h.blurs).toBe(1);
  });

  it('shows nothing for a value that is not a number', () => {
    expect(render('number', 'abc').el.querySelector<HTMLInputElement>('input')!.value).toBe('');
    expect(render('number', '12').el.querySelector<HTMLInputElement>('input')!.value).toBe('12');
    expect(render('number', null).el.querySelector<HTMLInputElement>('input')!.value).toBe('');
  });
});

describe('checkbox', () => {
  it('builds the checkbox with its indeterminate marker', () => {
    const on = render('checkbox', true);
    const input = on.el.querySelector<HTMLInputElement>('input.metadata-input-checkbox')!;
    expect(input.type).toBe('checkbox');
    expect(input.checked).toBe(true);
    expect(input.getAttribute('data-indeterminate')).toBe('false');
    input.checked = false;
    input.dispatchEvent(new Event('change'));
    expect(on.changes).toEqual([false]);

    const unset = render('checkbox', null);
    const undecided = unset.el.querySelector<HTMLInputElement>('input')!;
    expect(undecided.getAttribute('data-indeterminate')).toBe('true');
    expect(undecided.checked).toBe(false);
    undecided.checked = true;
    undecided.dispatchEvent(new Event('change'));
    expect(unset.changes).toEqual([true]);
    expect(undecided.getAttribute('data-indeterminate')).toBe('false');
  });
});

describe('date and date-time', () => {
  it('builds the date input followed by the daily-note icon', () => {
    const h = render('date', '2026-01-02', { daily: { format: 'YYYY/MM-DD', folder: 'Journal/' } });
    const input = h.el.querySelector<HTMLInputElement>('input.metadata-input.metadata-input-text.mod-date')!;
    expect(input.type).toBe('date');
    expect(input.value).toBe('2026-01-02');
    const icon = input.nextElementSibling as HTMLElement;
    expect(icon.hasClass('clickable-icon')).toBe(true);
    expect(icon.getAttribute('aria-label')).toBeTruthy();
    expect(icon.querySelector('svg')).not.toBeNull();
    icon.click();
    expect(h.opened).toEqual([['Journal/2026/01-02', 'Notes/Source.md']]);

    input.value = '2026-03-04';
    input.dispatchEvent(new Event('change'));
    expect(h.changes).toEqual(['2026-03-04']);
    input.value = '';
    input.dispatchEvent(new Event('change'));
    expect(h.changes).toEqual(['2026-03-04', null]);
    expect(icon.style.display).toBe('none');
  });

  it('hides the icon without daily notes and shows nothing for a value that is not a date', () => {
    const h = render('date', '2026-01-02');
    expect((h.el.querySelector('.clickable-icon') as HTMLElement).style.display).toBe('none');
    expect(render('date', 'soon').el.querySelector<HTMLInputElement>('input')!.value).toBe('');
    expect(render('date', '2026-01-02T10:00:00').el.querySelector<HTMLInputElement>('input')!.value).toBe('2026-01-02');
  });

  it('date-time is stored with seconds', () => {
    const h = render('datetime', '2026-01-02T10:30:00');
    const input = h.el.querySelector<HTMLInputElement>('input.metadata-input.metadata-input-text.mod-datetime')!;
    expect(input.type).toBe('datetime-local');
    // Browsers leave zero seconds out of the control's value; what is stored keeps them.
    expect(input.value.startsWith('2026-01-02T10:30')).toBe(true);
    input.dispatchEvent(new Event('change'));
    expect(h.changes).toEqual([]);
    input.value = '2026-01-02T11:45';
    input.dispatchEvent(new Event('change'));
    expect(h.changes).toEqual(['2026-01-02T11:45:00']);
    expect(render('datetime', '2026-01-02').el.querySelector<HTMLInputElement>('input')!.value.startsWith('2026-01-02T00:00')).toBe(true);
    expect(render('datetime', 'now').el.querySelector<HTMLInputElement>('input')!.value).toBe('');
  });
});

describe('lists', () => {
  it('builds pills and the input of the contract', () => {
    const h = render('multitext', ['one', 'two']);
    const container = h.el.querySelector<HTMLElement>('.multi-select-container')!;
    expect(container.getAttribute('tabindex')).toBe('-1');
    const pills = container.querySelectorAll<HTMLElement>(':scope > .multi-select-pill');
    expect(pills).toHaveLength(2);
    expect(pills[0]!.getAttribute('tabindex')).toBe('0');
    expect(pills[0]!.querySelector('.multi-select-pill-content')!.textContent).toBe('one');
    const remove = pills[0]!.querySelector<HTMLElement>('.multi-select-pill-remove-button')!;
    expect(remove.querySelector('svg')).not.toBeNull();
    expect(remove.getAttribute('aria-label')).toContain('one');
    const input = container.lastElementChild as HTMLElement;
    expect(input.hasClass('multi-select-input')).toBe(true);
    expect(input.getAttribute('contenteditable')).toBe('true');
    expect(input.getAttribute('tabindex')).toBe('0');
    expect(input.getAttribute('aria-label')).toBeTruthy();
  });

  it('Enter adds an item, duplicates are ignored, blur adds what was typed', () => {
    const h = render('multitext', ['one']);
    const input = h.el.querySelector<HTMLElement>('.multi-select-input')!;
    type(input, ' two ');
    key(input, 'Enter');
    expect(h.changes).toEqual([['one', 'two']]);
    expect(input.textContent).toBe('');
    type(input, 'ONE');
    key(input, 'Enter');
    expect(h.changes).toHaveLength(1);
    type(input, 'three');
    input.dispatchEvent(new Event('blur'));
    expect(h.changes[1]).toEqual(['one', 'two', 'three']);
    // Enter on an empty input gives focus back instead.
    key(input, 'Enter');
    expect(h.blurs).toBe(1);
    expect(h.el.querySelectorAll('.multi-select-pill')).toHaveLength(3);
  });

  it('removes with the button and with Backspace on a pill; Backspace in the empty input goes to the last pill', () => {
    const h = render('multitext', ['a', 'b', 'c']);
    const input = h.el.querySelector<HTMLElement>('.multi-select-input')!;
    h.el.querySelectorAll<HTMLElement>('.multi-select-pill-remove-button')[1]!.click();
    expect(h.changes).toEqual([['a', 'c']]);
    key(input, 'Backspace');
    const last = h.el.querySelectorAll<HTMLElement>('.multi-select-pill')[1]!;
    expect(document.activeElement).toBe(last);
    key(last, 'Backspace');
    expect(h.changes[1]).toEqual(['a']);
    key(h.el.querySelector<HTMLElement>('.multi-select-pill')!, 'Delete');
    expect(h.changes[2]).toEqual([]);
    expect(document.activeElement).toBe(input);
  });

  it('a single string is one item; an empty value is an empty list', () => {
    expect(render('multitext', 'solo').el.querySelectorAll('.multi-select-pill')).toHaveLength(1);
    expect(render('multitext', null).el.querySelectorAll('.multi-select-pill')).toHaveLength(0);
    expect(render('aliases', ['A', 7]).el.querySelectorAll('.multi-select-pill')).toHaveLength(2);
  });

  it('tags: space and comma end a tag, the # is dropped, bad entries are marked', () => {
    const h = render('tags', ['ok', 'has space']);
    const pills = h.el.querySelectorAll<HTMLElement>('.multi-select-pill');
    expect(pills[0]!.hasClass('is-invalid')).toBe(false);
    expect(pills[1]!.hasClass('is-invalid')).toBe(true);
    const input = h.el.querySelector<HTMLElement>('.multi-select-input')!;
    type(input, '#new/tag');
    expect(key(input, ' ').defaultPrevented).toBe(true);
    expect(h.changes).toEqual([['ok', 'has space', 'new/tag']]);
    type(input, 'a,b\nc');
    expect(h.changes[1]).toEqual(['ok', 'has space', 'new/tag', 'a', 'b', 'c']);
  });

  it('multitext keeps blanks and commas inside an item', () => {
    const h = render('multitext', []);
    const input = h.el.querySelector<HTMLElement>('.multi-select-input')!;
    type(input, 'New York, NY');
    expect(key(input, ' ').defaultPrevented).toBe(false);
    expect(h.changes).toEqual([]);
    key(input, 'Enter');
    expect(h.changes).toEqual([['New York, NY']]);
  });

  it('a link item is shown as a link', () => {
    const h = render('multitext', ['[[Person A]]', 'plain']);
    const link = h.el.querySelector<HTMLElement>('.multi-select-pill-content .internal-link')!;
    expect(link.getAttribute('data-href')).toBe('Person A');
    link.click();
    expect(h.opened).toEqual([['Person A', 'Notes/Source.md']]);
  });

  it('setValue redraws without reporting a change', () => {
    const h = render('tags', ['a']);
    h.component.setValue(['x', 'y']);
    expect(Array.from(h.el.querySelectorAll('.multi-select-pill-content')).map((el) => el.textContent)).toEqual(['x', 'y']);
    expect(h.changes).toEqual([]);
  });
});

describe('internal widget ids', () => {
  it('file, folder and property edit as text', () => {
    for (const id of ['file', 'folder', 'property']) {
      const h = render(id, 'value');
      expect(h.component.type).toBe(id);
      expect(h.el.querySelector('.metadata-input-longtext')!.textContent).toBe('value');
    }
  });
});
