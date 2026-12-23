// The on-screen keyboard. A browser shrinks `visualViewport`, not the layout viewport, when the
// keyboard opens, so fixed layers (modals, sheets, suggestions) would end up underneath it. The
// reference publishes the keyboard's height as `--keyboard-height` on `body` [DC §11.2]; this does
// the same from `visualViewport`, and the stylesheet lifts the layers by that amount.

interface Tracked {
  refresh: () => void;
  stop: () => void;
}

const tracked = new WeakMap<Window, Tracked>();

/** Height the on-screen keyboard (or any other inset at the bottom) takes from the layout viewport, in CSS pixels. */
export function keyboardHeight(win: Window = window): number {
  const visual = win.visualViewport;
  // A pinch-zoomed page also has a small visual viewport; that is not a keyboard.
  if (!visual || visual.scale !== 1) return 0;
  return Math.max(0, Math.round(win.innerHeight - visual.height - visual.offsetTop));
}

/**
 * Keeps `--keyboard-height` on `body` up to date, declares `--safe-area-inset-*` there, and scrolls
 * the focused field of an open overlay back into view when the keyboard covers it. Idempotent per
 * window; returns the function that stops it.
 */
export function trackKeyboardInset(win: Window = window): () => void {
  const existing = tracked.get(win);
  if (existing) return existing.stop;

  const doc = win.document;
  let last = -1;
  const refresh = (): void => {
    const height = keyboardHeight(win);
    if (height === last) return;
    const grew = height > last;
    last = height;
    doc.body.style.setProperty('--keyboard-height', `${height}px`);
    if (!grew || height === 0) return;
    const focused = doc.activeElement;
    if (focused instanceof HTMLElement && focused.closest('.modal-container, .suggestion-container, .menu')) {
      focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };
  // The safe-area insets (notch, home indicator) are published the same way [DC §11.2]. The value
  // is the `env()` expression itself: the browser resolves it wherever the property is used.
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const name = `--safe-area-inset-${side}`;
    if (!doc.body.style.getPropertyValue(name)) doc.body.style.setProperty(name, `env(safe-area-inset-${side}, 0px)`);
  }
  const visual = win.visualViewport;
  visual?.addEventListener('resize', refresh);
  visual?.addEventListener('scroll', refresh);
  win.addEventListener('resize', refresh);
  refresh();
  const stop = (): void => {
    visual?.removeEventListener('resize', refresh);
    visual?.removeEventListener('scroll', refresh);
    win.removeEventListener('resize', refresh);
    tracked.delete(win);
  };
  tracked.set(win, { refresh, stop });
  return stop;
}
