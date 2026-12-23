// Touch input shared by the tree panes: holding a row opens its menu.
//
// A phone has no right button and iOS sends no `contextmenu`, so the hold is timed here. The menu
// then opens under the finger that is still down; lifting the finger must not count as a tap on the
// menu item that happens to be there.

export const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;

/** Takes the click that follows the release of a held finger out before anything sees it. */
export function swallowReleaseClick(doc: Document): void {
  const swallow = (evt: Event): void => {
    evt.stopPropagation();
    evt.preventDefault();
  };
  const clicks = ['click', 'mousedown', 'mouseup'] as const;
  const releases = ['pointerup', 'pointercancel', 'touchend', 'touchcancel'] as const;
  let stopTimer: number | null = null;
  const stop = (): void => {
    for (const type of clicks) doc.removeEventListener(type, swallow, true);
    for (const type of releases) doc.removeEventListener(type, released, true);
    if (stopTimer !== null) window.clearTimeout(stopTimer);
  };
  // The click comes right after the release, if it comes at all.
  const released = (): void => {
    if (stopTimer === null) stopTimer = window.setTimeout(stop, 350);
  };
  for (const type of clicks) doc.addEventListener(type, swallow, true);
  for (const type of releases) doc.addEventListener(type, released, true);
}

/**
 * Watches `el` for a finger (or pen) held on something. `find` says what the finger is on, `open`
 * is called once the hold is long enough. Returns the handle the owner asks before it handles a
 * click or a `contextmenu` of its own.
 */
export class LongPress<T> {
  /** Set after a hold opened a menu, until the next press: the click and the `contextmenu` that some systems send afterwards are not news. */
  fired = false;
  private pending: { timer: number; x: number; y: number; pointerId: number } | null = null;
  private stops: Array<() => void> = [];
  private el: HTMLElement;

  constructor(el: HTMLElement, find: (target: EventTarget | null) => T | null, open: (hit: T, position: { x: number; y: number }) => void) {
    this.el = el;
    const listen = <K extends keyof HTMLElementEventMap>(type: K, handler: (evt: HTMLElementEventMap[K]) => void): void => {
      el.addEventListener(type, handler);
      this.stops.push(() => el.removeEventListener(type, handler));
    };
    listen('pointerdown', (evt) => {
      this.fired = false;
      this.cancel();
      if (evt.pointerType === 'mouse') return;
      const hit = find(evt.target);
      if (hit === null) return;
      const { clientX: x, clientY: y, pointerId } = evt;
      const timer = window.setTimeout(() => {
        this.pending = null;
        this.fired = true;
        swallowReleaseClick(el.ownerDocument);
        open(hit, { x, y });
      }, LONG_PRESS_MS);
      this.pending = { timer, x, y, pointerId };
    });
    listen('pointermove', (evt) => {
      const press = this.pending;
      if (press && evt.pointerId === press.pointerId && Math.hypot(evt.clientX - press.x, evt.clientY - press.y) > LONG_PRESS_SLOP_PX) this.cancel();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) listen(type, () => this.cancel());
  }

  /**
   * For the owner's `contextmenu` handler: `true` means the hold already opened the menu and the
   * event is to be ignored. A `contextmenu` that arrives first wins and stops the timer.
   */
  claimContextMenu(): boolean {
    if (this.fired) return true;
    if (this.pending) {
      // The system's own long press: its menu opens under the finger just the same.
      this.cancel();
      this.fired = true;
      swallowReleaseClick(this.el.ownerDocument);
    }
    return false;
  }

  cancel(): void {
    if (!this.pending) return;
    window.clearTimeout(this.pending.timer);
    this.pending = null;
  }

  destroy(): void {
    this.cancel();
    for (const stop of this.stops.splice(0)) stop();
  }
}
