import { afterEach, describe, expect, it } from 'vitest';
import { enableSheetDrag } from './sheet';

/** A pointer event at a given height and moment, as the grabber receives it. */
function pointer(type: string, y: number, time: number): Event {
  const evt = new MouseEvent(type, { clientY: y, button: 0, bubbles: true });
  Object.defineProperty(evt, 'pointerId', { value: 1 });
  Object.defineProperty(evt, 'pointerType', { value: 'touch' });
  Object.defineProperty(evt, 'timeStamp', { value: time });
  return evt;
}

describe('enableSheetDrag', () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
    document.body.replaceChildren();
  });

  function sheet(): { handle: HTMLElement; el: HTMLElement; dismissed: () => number } {
    const el = document.body.appendChild(document.createElement('div'));
    const handle = el.appendChild(document.createElement('div'));
    let count = 0;
    stop = enableSheetDrag({ sheetEl: el, handleEl: handle, onDismiss: () => count++ });
    return { handle, el, dismissed: () => count };
  }

  it('a quick flick down dismisses, however short', () => {
    const { handle, dismissed } = sheet();
    handle.dispatchEvent(pointer('pointerdown', 100, 0));
    handle.dispatchEvent(pointer('pointermove', 108, 5));
    handle.dispatchEvent(pointer('pointermove', 116, 10));
    handle.dispatchEvent(pointer('pointerup', 116, 14));
    expect(dismissed()).toBe(1);
  });

  it('the same movement followed by a rest is no flick: the sheet snaps back', () => {
    const { handle, el, dismissed } = sheet();
    handle.dispatchEvent(pointer('pointerdown', 100, 0));
    handle.dispatchEvent(pointer('pointermove', 108, 5));
    handle.dispatchEvent(pointer('pointermove', 116, 10));
    expect(el.style.transform).toBe('translateY(16px)');
    // The finger stays where it is for a moment, then lifts.
    handle.dispatchEvent(pointer('pointerup', 116, 130));
    expect(dismissed()).toBe(0);
    expect(el.style.transform).toBe('');
  });

  it('a slow drag dismisses by distance, and an upward one never does', () => {
    const far = sheet();
    far.handle.dispatchEvent(pointer('pointerdown', 100, 0));
    far.handle.dispatchEvent(pointer('pointermove', 200, 1000));
    far.handle.dispatchEvent(pointer('pointermove', 300, 2000));
    far.handle.dispatchEvent(pointer('pointerup', 300, 2300));
    expect(far.dismissed()).toBe(1);
    stop?.();

    const up = sheet();
    up.handle.dispatchEvent(pointer('pointerdown', 100, 0));
    up.handle.dispatchEvent(pointer('pointermove', 40, 5));
    up.handle.dispatchEvent(pointer('pointerup', 40, 8));
    expect(up.dismissed()).toBe(0);
  });
});
