// Long press opens the context menu. iOS Safari dispatches no `contextmenu` event for a touch, so
// one is synthesised: a finger that stays down for LONG_PRESS_MS without moving produces a
// `contextmenu` mouse event at that point, on the element that was pressed. Everything that opens
// a menu on right click then works by touch without knowing about it.
//
// Browsers that do send their own event for a long touch (Chrome on Android) are left to it:
// whichever of the two comes first is the one the page sees.
import { isNativeTextField } from './context-menu';

/** How long the finger rests before the menu opens: the long-press time of iOS and Android. */
export const LONG_PRESS_MS = 500;
/** Movement beyond this is a scroll or a drag, not a press. */
export const LONG_PRESS_SLOP_PX = 10;
/** After release, a click the browser still produces for the same touch is dropped for this long. */
const CLICK_GUARD_MS = 400;

interface Press {
  id: number;
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  target: Element;
  timer: ReturnType<typeof setTimeout> | null;
  /** The synthesised event went out. */
  fired: boolean;
  /** An app handler took it (a menu is open now). */
  handled: boolean;
}

/** Marks events made here, so tests and handlers can tell them from the browser's own. */
export const SYNTHETIC_FLAG = 'hakdocLongPress';

function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) {
    const touch = list[i] as Touch;
    if (touch.identifier === id) return touch;
  }
  return null;
}

/** Starts synthesising `contextmenu` for long touches. Returns the function that stops it. */
export function installLongPress(win: Window = window): () => void {
  const doc = win.document;
  let press: Press | null = null;
  let dropClickUntil = 0;

  const cancel = (): void => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  };

  const fire = (current: Press): void => {
    current.timer = null;
    if (press !== current || !current.target.isConnected) return;
    current.fired = true;
    const evt = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: current.x,
      clientY: current.y,
      screenX: current.screenX,
      screenY: current.screenY,
      button: 2,
      buttons: 0,
    });
    Object.defineProperty(evt, SYNTHETIC_FLAG, { value: true });
    current.target.dispatchEvent(evt);
    current.handled = evt.defaultPrevented;
    if (!current.handled) return;
    // The press may have started a text selection under the finger; the menu replaces it.
    const selection = win.getSelection();
    if (selection && !selection.isCollapsed && !isNativeTextField(selection.anchorNode?.parentElement ?? null)) selection.removeAllRanges();
  };

  const onTouchStart = (evt: TouchEvent): void => {
    cancel();
    if (evt.touches.length !== 1) return;
    const target = evt.target;
    // In text fields and the editor a long press belongs to the system: caret, selection, magnifier.
    if (!(target instanceof Element) || isNativeTextField(target)) return;
    const touch = evt.touches[0] as Touch;
    const current: Press = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      screenX: touch.screenX,
      screenY: touch.screenY,
      target,
      timer: null,
      fired: false,
      handled: false,
    };
    current.timer = setTimeout(() => fire(current), LONG_PRESS_MS);
    press = current;
  };

  const onTouchMove = (evt: TouchEvent): void => {
    if (!press || press.fired) return;
    const touch = findTouch(evt.touches, press.id);
    if (!touch || evt.touches.length !== 1 || Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > LONG_PRESS_SLOP_PX) cancel();
  };

  const onTouchEnd = (evt: TouchEvent): void => {
    const current = press;
    if (!current || findTouch(evt.touches, current.id)) return;
    cancel();
    if (!current.handled || evt.type === 'touchcancel') return;
    // Lifting the finger must not click what is under it now: the first row of the menu that just
    // opened there, or the backdrop that would close it again.
    if (evt.cancelable) evt.preventDefault();
    if (!evt.defaultPrevented) dropClickUntil = performance.now() + CLICK_GUARD_MS;
  };

  const onScroll = (): void => {
    if (press && !press.fired) cancel();
  };

  const onContextMenu = (evt: MouseEvent): void => {
    if (!evt.isTrusted || !press) return;
    if (press.fired) {
      // The browser's own event for the same touch: the page has had one already.
      evt.preventDefault();
      evt.stopImmediatePropagation();
      return;
    }
    // The browser was first; it is the one the page sees.
    if (press.timer) clearTimeout(press.timer);
    press.timer = null;
    press.fired = true;
  };

  const onClick = (evt: MouseEvent): void => {
    if (dropClickUntil === 0) return;
    const drop = performance.now() < dropClickUntil;
    dropClickUntil = 0;
    if (!drop) return;
    evt.preventDefault();
    evt.stopImmediatePropagation();
  };

  win.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  win.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
  win.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
  win.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
  win.addEventListener('scroll', onScroll, { capture: true, passive: true });
  win.addEventListener('contextmenu', onContextMenu, { capture: true });
  win.addEventListener('click', onClick, { capture: true });
  doc.addEventListener('visibilitychange', cancel);
  return () => {
    cancel();
    win.removeEventListener('touchstart', onTouchStart, { capture: true });
    win.removeEventListener('touchmove', onTouchMove, { capture: true });
    win.removeEventListener('touchend', onTouchEnd, { capture: true });
    win.removeEventListener('touchcancel', onTouchEnd, { capture: true });
    win.removeEventListener('scroll', onScroll, { capture: true });
    win.removeEventListener('contextmenu', onContextMenu, { capture: true });
    win.removeEventListener('click', onClick, { capture: true });
    doc.removeEventListener('visibilitychange', cancel);
  };
}
