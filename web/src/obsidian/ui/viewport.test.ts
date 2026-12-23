import { afterEach, describe, expect, it } from 'vitest';
import { Modal } from './modal';
import { fakeApp } from './testing';
import { keyboardHeight, trackKeyboardInset } from './viewport';

/** A stand-in for `window.visualViewport` whose size the test changes, as the on-screen keyboard does. */
class FakeVisualViewport extends EventTarget {
  width = window.innerWidth;
  height = window.innerHeight;
  offsetTop = 0;
  scale = 1;
}

const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  if (original) Object.defineProperty(window, 'visualViewport', original);
  else delete (window as unknown as { visualViewport?: unknown }).visualViewport;
  document.body.style.removeProperty('--keyboard-height');
  document.body.empty();
});

function install(): FakeVisualViewport {
  const visual = new FakeVisualViewport();
  Object.defineProperty(window, 'visualViewport', { value: visual, configurable: true });
  return visual;
}

describe('keyboard inset', () => {
  it('is the part of the layout viewport the visual viewport no longer covers', () => {
    const visual = install();
    expect(keyboardHeight(window)).toBe(0);
    visual.height = window.innerHeight - 300;
    expect(keyboardHeight(window)).toBe(300);
    // The page scrolled up under the keyboard: less of it is covered.
    visual.offsetTop = 100;
    expect(keyboardHeight(window)).toBe(200);
    // Pinch zoom also shrinks the visual viewport; that is not a keyboard.
    visual.scale = 2;
    expect(keyboardHeight(window)).toBe(0);
  });

  it('publishes --keyboard-height on body and follows the viewport', () => {
    const visual = install();
    stop = trackKeyboardInset(window);
    expect(document.body.style.getPropertyValue('--keyboard-height')).toBe('0px');
    visual.height = window.innerHeight - 280;
    visual.dispatchEvent(new Event('resize'));
    expect(document.body.style.getPropertyValue('--keyboard-height')).toBe('280px');
    visual.height = window.innerHeight;
    visual.dispatchEvent(new Event('resize'));
    expect(document.body.style.getPropertyValue('--keyboard-height')).toBe('0px');
    // Asking twice gives the same tracker.
    expect(trackKeyboardInset(window)).toBe(stop);
  });

  it('starts with the first modal that opens, without the registrar', () => {
    const visual = install();
    visual.height = window.innerHeight - 120;
    const fake = fakeApp();
    const modal = new Modal(fake.app);
    modal.open();
    expect(document.body.style.getPropertyValue('--keyboard-height')).toBe('120px');
    modal.close();
    fake.stop();
    stop = trackKeyboardInset(window);
  });

  it('brings the focused field of an open dialog back into view when the keyboard opens', () => {
    const visual = install();
    stop = trackKeyboardInset(window);
    const container = document.body.createDiv('modal-container');
    const field = container.createEl('input');
    let scrolled = 0;
    field.scrollIntoView = () => void (scrolled += 1);
    field.focus();
    visual.height = window.innerHeight - 300;
    visual.dispatchEvent(new Event('resize'));
    expect(scrolled).toBe(1);
    // Closing the keyboard scrolls nothing.
    visual.height = window.innerHeight;
    visual.dispatchEvent(new Event('resize'));
    expect(scrolled).toBe(1);
  });
});
