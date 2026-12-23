// Long press on touch screens. iOS Safari fires no `contextmenu` for a long press, so anything that
// opens on right-click needs this as its touch counterpart.

export interface LongPressOptions {
  /** How long the finger must rest, in ms. */
  delay?: number;
  /** Movement that cancels the press, in px. */
  slop?: number;
}

const DEFAULT_DELAY = 500;
const DEFAULT_SLOP = 10;

/**
 * Calls `handler` with the closest ancestor matching `selector` (inside `root`) once a single
 * finger has rested on it. The mouse events, the click and the context menu that would follow the
 * press are swallowed. Mouse and pen are left alone: they have a right button. Returns the cleanup.
 */
export function onLongPress(
  root: HTMLElement | Document,
  selector: string,
  handler: (target: HTMLElement, point: { x: number; y: number }, evt: TouchEvent) => void,
  options: LongPressOptions = {},
): () => void {
  const delay = options.delay ?? DEFAULT_DELAY;
  const slop = options.slop ?? DEFAULT_SLOP;
  // A document has no owner document.
  const doc = (root as Node).ownerDocument ?? (root as Document);
  let timer: number | null = null;
  let start: { x: number; y: number } | null = null;
  /** The handler ran and the finger is still down. */
  let fired = false;
  let swallowUntil = 0;

  const cancel = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    start = null;
  };

  const onStart = (evt: TouchEvent): void => {
    cancel();
    fired = false;
    if (evt.touches.length !== 1 || !(evt.target instanceof Element)) return;
    const target = evt.target.closest<HTMLElement>(selector);
    if (!target || !root.contains(target)) return;
    const touch = evt.touches[0] as Touch;
    const point = { x: touch.clientX, y: touch.clientY };
    start = point;
    timer = window.setTimeout(() => {
      timer = null;
      start = null;
      if (!target.isConnected) return;
      fired = true;
      handler(target, point, evt);
    }, delay);
  };
  const onMove = (evt: TouchEvent): void => {
    if (!start) return;
    const touch = evt.touches[0];
    if (!touch || Math.abs(touch.clientX - start.x) > slop || Math.abs(touch.clientY - start.y) > slop) cancel();
  };
  const onEnd = (evt: TouchEvent): void => {
    cancel();
    if (!fired) return;
    fired = false;
    // Lifting the finger would be followed by mouse events and a click on whatever is under it
    // by now (the menu or sheet the press opened, which would close again). Cancelling the touch
    // end keeps the browser from producing them; the short guard below covers a browser that does
    // anyway. Short, because the next deliberate tap may follow quickly.
    if (evt.cancelable) evt.preventDefault();
    swallowUntil = Date.now() + 100;
  };
  const onCancel = (): void => {
    cancel();
    fired = false;
  };
  const swallow = (evt: Event): void => {
    if (!fired && Date.now() > swallowUntil) return;
    if (evt.type === 'click') swallowUntil = 0;
    evt.preventDefault();
    evt.stopPropagation();
  };

  const target = root as HTMLElement;
  target.addEventListener('touchstart', onStart, { passive: true });
  target.addEventListener('touchmove', onMove, { passive: true });
  target.addEventListener('touchend', onEnd, { passive: false });
  target.addEventListener('touchcancel', onCancel);
  const guarded = ['mousedown', 'mouseup', 'click', 'contextmenu'] as const;
  for (const type of guarded) doc.addEventListener(type, swallow, true);
  return () => {
    cancel();
    target.removeEventListener('touchstart', onStart);
    target.removeEventListener('touchmove', onMove);
    target.removeEventListener('touchend', onEnd);
    target.removeEventListener('touchcancel', onCancel);
    for (const type of guarded) doc.removeEventListener(type, swallow, true);
  };
}
