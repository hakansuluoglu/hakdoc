import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notice } from './notice';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.empty();
});

const container = (): HTMLElement | null => document.body.querySelector(':scope > .notice-container');
/** Lets the exit animation (or, where animations stand still, its fallback timer) run out. */
const settle = (): void => {
  vi.advanceTimersByTime(300);
};

describe('Notice', () => {
  it('shows itself in the shared container with the DOM of DC §7.6', () => {
    const notice = new Notice('Saved');
    expect(container()?.innerHTML).toBe('<div class="notice"><div class="notice-message">Saved</div></div>');
    expect(notice.containerEl.className).toBe('notice');
    expect(notice.messageEl.className).toBe('notice-message');
    // The deprecated alias is the same element.
    expect(notice.noticeEl).toBe(notice.messageEl);
    const second = new Notice('Again');
    expect(document.body.querySelectorAll('.notice-container').length).toBe(1);
    expect(container()?.children.length).toBe(2);
    expect(second.containerEl.parentElement).toBe(notice.containerEl.parentElement);
  });

  it('takes a fragment as is and replaces the message with setMessage', () => {
    const notice = new Notice(createFragment((f) => f.createEl('strong', { text: 'bar' })));
    expect(notice.messageEl.innerHTML).toBe('<strong>bar</strong>');
    expect(notice.setMessage('<i>text</i>')).toBe(notice);
    expect(notice.messageEl.textContent).toBe('<i>text</i>');
    expect(notice.messageEl.children.length).toBe(0);
    notice.setMessage(createFragment((f) => f.createSpan({ text: 'x' })));
    expect(notice.messageEl.innerHTML).toBe('<span>x</span>');
  });

  it('goes after its duration; the container goes with the last notice', () => {
    const short = new Notice('short', 1000);
    const normal = new Notice('default');
    vi.advanceTimersByTime(999);
    expect(short.messageEl.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    settle();
    expect(short.messageEl.isConnected).toBe(false);
    expect(normal.messageEl.isConnected).toBe(true);
    expect(container()).not.toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(normal.messageEl.isConnected).toBe(false);
    expect(container()).toBeNull();
  });

  it('duration 0 stays until hide() or a click', () => {
    const sticky = new Notice('sticky', 0);
    vi.advanceTimersByTime(3_600_000);
    expect(sticky.messageEl.isConnected).toBe(true);
    sticky.hide();
    settle();
    expect(sticky.messageEl.isConnected).toBe(false);
    // Hiding twice is harmless.
    expect(() => sticky.hide()).not.toThrow();

    const clicked = new Notice('click me', 0);
    clicked.containerEl.click();
    settle();
    expect(clicked.messageEl.isConnected).toBe(false);
    expect(container()).toBeNull();
  });

  it('does not expire while the pointer rests on it', () => {
    const notice = new Notice('hover', 1000);
    notice.containerEl.dispatchEvent(new Event('pointerenter'));
    vi.advanceTimersByTime(5000);
    expect(notice.messageEl.isConnected).toBe(true);
    notice.containerEl.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(1000);
    settle();
    expect(notice.messageEl.isConnected).toBe(false);
  });

  it('plugins can append their own action row; addButton builds the same shape', () => {
    // What Tasks does by hand.
    const manual = new Notice('Reload required', 0);
    manual.containerEl.createDiv('notice-button-container').createDiv({ cls: 'notice-cta', text: 'Reload' });
    expect(manual.containerEl.querySelector('.notice-button-container .notice-cta')?.textContent).toBe('Reload');

    const onClick = vi.fn();
    const notice = new Notice('Conflict', 0).addButton('Keep mine', onClick).addButton('Take theirs', () => {});
    const buttons = Array.from(notice.containerEl.querySelectorAll('.notice-button-container > .notice-cta'));
    expect(buttons.map((button) => button.textContent)).toEqual(['Keep mine', 'Take theirs']);
    expect(buttons[0]?.getAttribute('role')).toBe('button');
    expect(buttons[0]?.getAttribute('tabindex')).toBe('0');
    (buttons[0] as HTMLElement).click();
    expect(onClick).toHaveBeenCalledTimes(1);
    settle();
    expect(notice.messageEl.isConnected).toBe(false);
  });
});
