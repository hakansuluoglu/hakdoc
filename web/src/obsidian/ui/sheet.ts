// Bottom sheets (phone profile): dragging a sheet down dismisses it.
import { prefersReducedMotion } from './dom-util';

export interface SheetDragOptions {
  /** The sheet that moves. */
  sheetEl: HTMLElement;
  /** The grabber: a drag that starts here always moves the sheet. */
  handleEl: HTMLElement;
  /** The scrolling part: a downward drag that starts in the content moves the sheet only while this is at its top. */
  scrollEl?: HTMLElement | null;
  onDismiss: () => void;
}

/** Share of the sheet's height (capped) that a drag must cover to dismiss. */
const DISMISS_RATIO = 0.35;
const DISMISS_MAX_DISTANCE = 160;
/** Pixels per millisecond; a quick flick dismisses regardless of distance. */
const DISMISS_VELOCITY = 0.6;
/** A finger that rests this long before lifting is no longer flicking, however fast it moved before. */
const FLICK_MAX_PAUSE_MS = 80;
/** Movement before a touch in the content is read as a drag or a scroll. */
const SLOP = 6;

/** Makes a sheet dismissible by dragging it down. Returns the function that removes the listeners. */
export function enableSheetDrag(options: SheetDragOptions): () => void {
  const { sheetEl, handleEl, onDismiss } = options;
  let startY = 0;
  let offset = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocity = 0;
  let pointerId: number | null = null;
  let touch: { id: number; x: number; y: number; decided: boolean; dragging: boolean } | null = null;

  const begin = (y: number, time: number): void => {
    startY = y;
    lastY = y;
    lastTime = time;
    offset = 0;
    velocity = 0;
  };
  const move = (y: number, time: number): void => {
    const elapsed = time - lastTime;
    if (elapsed > 0) velocity = (y - lastY) / elapsed;
    lastY = y;
    lastTime = time;
    offset = Math.max(0, y - startY);
    sheetEl.style.transform = offset > 0 ? `translateY(${offset}px)` : '';
  };
  const end = (time: number): void => {
    // The speed is that of the last movement: after a pause it says nothing about the release.
    if (time - lastTime > FLICK_MAX_PAUSE_MS) velocity = 0;
    const height = sheetEl.getBoundingClientRect().height;
    const distance = height > 0 ? Math.min(height * DISMISS_RATIO, DISMISS_MAX_DISTANCE) : DISMISS_MAX_DISTANCE;
    const dismiss = offset > 0 && (offset > distance || velocity > DISMISS_VELOCITY);
    const from = offset;
    offset = 0;
    if (dismiss) {
      onDismiss();
      sheetEl.style.transform = '';
      return;
    }
    sheetEl.style.transform = '';
    if (from > 0 && typeof sheetEl.animate === 'function' && !prefersReducedMotion()) {
      sheetEl.animate([{ transform: `translateY(${from}px)` }, { transform: 'translateY(0)' }], { duration: 160, easing: 'ease-out' });
    }
  };
  const cancel = (): void => {
    offset = 0;
    sheetEl.style.transform = '';
  };

  // The grabber: pointer events, with the browser's own panning switched off on it.
  const previousTouchAction = handleEl.style.touchAction;
  handleEl.style.touchAction = 'none';
  const onPointerDown = (evt: PointerEvent): void => {
    if (pointerId !== null || (evt.pointerType === 'mouse' && evt.button !== 0)) return;
    pointerId = evt.pointerId;
    try {
      handleEl.setPointerCapture(evt.pointerId);
    } catch {
      // Synthetic events have no active pointer to capture; the drag still works while over the handle.
    }
    begin(evt.clientY, evt.timeStamp);
  };
  const onPointerMove = (evt: PointerEvent): void => {
    if (evt.pointerId === pointerId) move(evt.clientY, evt.timeStamp);
  };
  const onPointerUp = (evt: PointerEvent): void => {
    if (evt.pointerId !== pointerId) return;
    pointerId = null;
    end(evt.timeStamp);
  };
  const onPointerCancel = (evt: PointerEvent): void => {
    if (evt.pointerId !== pointerId) return;
    pointerId = null;
    cancel();
  };

  // The content: touch events, because only a cancelable `touchmove` can keep the browser from
  // scrolling (or rubber-banding) once the list is at its top.
  const findTouch = (list: TouchList): Touch | null => {
    for (let i = 0; i < list.length; i++) {
      const item = list[i] as Touch;
      if (touch && item.identifier === touch.id) return item;
    }
    return null;
  };
  const onTouchStart = (evt: TouchEvent): void => {
    if (touch || evt.touches.length !== 1) return;
    if (evt.target instanceof Node && handleEl.contains(evt.target)) return;
    const first = evt.touches[0] as Touch;
    touch = { id: first.identifier, x: first.clientX, y: first.clientY, decided: false, dragging: false };
  };
  const onTouchMove = (evt: TouchEvent): void => {
    if (!touch) return;
    const current = findTouch(evt.touches);
    if (!current) return;
    if (!touch.decided) {
      const dx = current.clientX - touch.x;
      const dy = current.clientY - touch.y;
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      touch.decided = true;
      const atTop = !options.scrollEl || options.scrollEl.scrollTop <= 0;
      touch.dragging = dy > 0 && Math.abs(dy) > Math.abs(dx) && atTop;
      if (touch.dragging) begin(current.clientY, evt.timeStamp);
    }
    if (!touch.dragging) return;
    if (evt.cancelable) evt.preventDefault();
    move(current.clientY, evt.timeStamp);
  };
  const onTouchEnd = (evt: TouchEvent): void => {
    if (!touch || findTouch(evt.touches)) return;
    const dragging = touch.dragging;
    touch = null;
    if (!dragging) return;
    if (evt.type === 'touchcancel') cancel();
    else end(evt.timeStamp);
  };

  handleEl.addEventListener('pointerdown', onPointerDown);
  handleEl.addEventListener('pointermove', onPointerMove);
  handleEl.addEventListener('pointerup', onPointerUp);
  handleEl.addEventListener('pointercancel', onPointerCancel);
  sheetEl.addEventListener('touchstart', onTouchStart, { passive: true });
  sheetEl.addEventListener('touchmove', onTouchMove, { passive: false });
  sheetEl.addEventListener('touchend', onTouchEnd);
  sheetEl.addEventListener('touchcancel', onTouchEnd);
  return () => {
    handleEl.style.touchAction = previousTouchAction;
    handleEl.removeEventListener('pointerdown', onPointerDown);
    handleEl.removeEventListener('pointermove', onPointerMove);
    handleEl.removeEventListener('pointerup', onPointerUp);
    handleEl.removeEventListener('pointercancel', onPointerCancel);
    sheetEl.removeEventListener('touchstart', onTouchStart);
    sheetEl.removeEventListener('touchmove', onTouchMove);
    sheetEl.removeEventListener('touchend', onTouchEnd);
    sheetEl.removeEventListener('touchcancel', onTouchEnd);
    cancel();
  };
}
