import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBuiltins } from './builtins';
import { displayTooltip, hideTooltip, installTooltipHandler, setTooltip } from './tooltip';

let remove: (() => void) | null = null;
// Every test gets its own hour, so the "a tooltip was showing a moment ago" shortcut of one test
// never carries over into the next.
let clock = Date.UTC(2030, 0, 1);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date((clock += 3_600_000)));
});
afterEach(() => {
  remove?.();
  remove = null;
  hideTooltip();
  vi.useRealTimers();
  document.body.className = '';
  document.body.empty();
});

const tooltip = (): HTMLElement | null => document.body.querySelector(':scope > .tooltip');
function pointer(el: Element, type: 'pointerover' | 'pointerout', init: { pointerType?: string; relatedTarget?: Element | null } = {}): void {
  const evt = new MouseEvent(type, { bubbles: true, relatedTarget: init.relatedTarget ?? null });
  Object.defineProperty(evt, 'pointerType', { value: init.pointerType ?? 'mouse' });
  el.dispatchEvent(evt);
}

describe('setTooltip', () => {
  it('sets aria-label and exactly the four data attributes that were asked for', () => {
    const el = document.body.createDiv();
    setTooltip(el, 'Hello');
    expect(el.getAttributeNames()).toEqual(['aria-label']);
    expect(el.getAttribute('aria-label')).toBe('Hello');
    setTooltip(el, 'Hi', { placement: 'right', delay: 300, classes: ['a', 'b'], gap: 12 });
    expect(el.getAttribute('aria-label')).toBe('Hi');
    expect(el.getAttribute('data-tooltip-position')).toBe('right');
    expect(el.getAttribute('data-tooltip-delay')).toBe('300');
    expect(el.getAttribute('data-tooltip-classes')).toBe('a b');
    expect(el.getAttribute('data-tooltip-gap')).toBe('12');
    setTooltip(el, '');
    expect(el.hasAttribute('aria-label')).toBe(false);
  });
});

describe('displayTooltip', () => {
  it('puts .tooltip on body: text node then .tooltip-arrow, positioned', () => {
    const el = document.body.createDiv();
    displayTooltip(el, 'Copied');
    const tip = tooltip() as HTMLElement;
    expect(tip.className).toBe('tooltip');
    expect(tip.childNodes.length).toBe(2);
    expect(tip.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(tip.firstChild?.textContent).toBe('Copied');
    expect((tip.lastChild as HTMLElement).className).toBe('tooltip-arrow');
    expect(tip.style.left).not.toBe('');
    expect(tip.style.top).not.toBe('');
  });

  it('marks the placement (bottom is the unmarked default) and adds the extra classes', () => {
    const el = document.body.createDiv();
    displayTooltip(el, 'x', { placement: 'right', classes: ['mod-wide', 'two'] });
    expect(tooltip()?.className).toBe('tooltip mod-wide two mod-right');
    displayTooltip(el, createFragment((f) => f.createEl('b', { text: 'rich' })), { placement: 'bottom' });
    expect(document.body.querySelectorAll('.tooltip').length).toBe(1);
    expect(tooltip()?.className).toBe('tooltip');
    expect(tooltip()?.querySelector('b')?.textContent).toBe('rich');
  });

  it('goes when the pointer leaves, on a press, on a key, and when the target leaves the document', async () => {
    const el = document.body.createDiv();
    const child = el.createSpan();
    displayTooltip(el, 'x');
    pointer(child, 'pointerout', { relatedTarget: el });
    expect(tooltip()).not.toBeNull();
    pointer(el, 'pointerout', { relatedTarget: document.body });
    expect(tooltip()).toBeNull();

    displayTooltip(el, 'x');
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(tooltip()).toBeNull();

    displayTooltip(el, 'x');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(tooltip()).toBeNull();

    displayTooltip(el, 'x');
    el.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(tooltip()).toBeNull();
  });
});

describe('the delegated handler', () => {
  it('shows the aria-label of whatever the mouse rests on, after the delay', () => {
    remove = installTooltipHandler(document.body);
    const button = document.body.createDiv({ attr: { 'aria-label': 'Open settings' } });
    const icon = button.createSpan();
    pointer(icon, 'pointerover');
    expect(tooltip()).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(tooltip()?.firstChild?.textContent).toBe('Open settings');
    pointer(button, 'pointerout', { relatedTarget: document.body });
    expect(tooltip()).toBeNull();
  });

  it('honours data-tooltip-delay, -position, -classes', () => {
    remove = installTooltipHandler(document.body);
    const el = document.body.createDiv({
      attr: { 'aria-label': 'Ribbon', 'data-tooltip-position': 'right', 'data-tooltip-delay': '300', 'data-tooltip-classes': 'one two' },
    });
    pointer(el, 'pointerover');
    vi.advanceTimersByTime(299);
    expect(tooltip()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(tooltip()?.className).toBe('tooltip one two mod-right');
  });

  it('leaving before the delay ran out shows nothing; so does a press', () => {
    remove = installTooltipHandler(document.body);
    const el = document.body.createDiv({ attr: { 'aria-label': 'x' } });
    pointer(el, 'pointerover');
    pointer(el, 'pointerout', { relatedTarget: document.body });
    vi.advanceTimersByTime(5000);
    expect(tooltip()).toBeNull();
    pointer(el, 'pointerover');
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    vi.advanceTimersByTime(5000);
    expect(tooltip()).toBeNull();
  });

  it('stays silent while body.is-grabbing, for touch, for an empty label and for --no-tooltip', () => {
    remove = installTooltipHandler(document.body);
    const el = document.body.createDiv({ attr: { 'aria-label': 'x', 'data-tooltip-delay': '0' } });
    document.body.addClass('is-grabbing');
    pointer(el, 'pointerover');
    expect(tooltip()).toBeNull();
    document.body.removeClass('is-grabbing');

    pointer(el, 'pointerover', { pointerType: 'touch' });
    expect(tooltip()).toBeNull();

    const empty = document.body.createDiv({ attr: { 'aria-label': '', 'data-tooltip-delay': '0' } });
    pointer(empty, 'pointerover');
    expect(tooltip()).toBeNull();

    const muted = document.body.createDiv({ attr: { 'aria-label': 'x', 'data-tooltip-delay': '0' } });
    muted.style.setProperty('--no-tooltip', 'true');
    pointer(muted, 'pointerover');
    expect(tooltip()).toBeNull();

    pointer(el, 'pointerover');
    expect(tooltip()).not.toBeNull();
  });

  it('a tooltip that follows another one right away does not wait again', () => {
    remove = installTooltipHandler(document.body);
    const a = document.body.createDiv({ attr: { 'aria-label': 'A' } });
    const b = document.body.createDiv({ attr: { 'aria-label': 'B' } });
    pointer(a, 'pointerover');
    vi.advanceTimersByTime(2000);
    pointer(a, 'pointerout', { relatedTarget: b });
    pointer(b, 'pointerover');
    expect(tooltip()?.firstChild?.textContent).toBe('B');
  });

  it('is installed by registerBuiltins, once, together with --keyboard-height and window.Notice', () => {
    const app = { dom: { appContainerEl: document.body.createDiv() } } as never;
    registerBuiltins(app);
    registerBuiltins(app);
    remove = installTooltipHandler(document.body);
    const el = document.body.createDiv({ attr: { 'aria-label': 'x', 'data-tooltip-delay': '0' } });
    pointer(el, 'pointerover');
    expect(document.body.querySelectorAll('.tooltip').length).toBe(1);
    expect(document.body.style.getPropertyValue('--keyboard-height')).toBe('0px');
    expect(typeof (window as unknown as { Notice: unknown }).Notice).toBe('function');
  });
});
