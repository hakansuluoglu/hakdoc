// Whether the page runs as an installed app (its own window, no browser toolbar) or in a tab.

const QUERIES = ['(display-mode: standalone)', '(display-mode: window-controls-overlay)', '(display-mode: minimal-ui)', '(display-mode: fullscreen)'];

/** `true` when installed: "Add to Dock" / "Install" on a computer, "Add to Home Screen" on a phone. */
export function isStandalone(win: Window = window): boolean {
  // Safari on iOS reports the home-screen app through this flag only.
  if ((win.navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  if (typeof win.matchMedia !== 'function') return false;
  return QUERIES.some((query) => win.matchMedia(query).matches);
}

/**
 * Keeps `body.is-standalone` in step with the display mode (it changes when a tab is moved into an
 * app window and back) and calls `onChange` on every switch. Returns the function that stops it.
 */
export function watchDisplayMode(win: Window, onChange: (standalone: boolean) => void): () => void {
  const lists = typeof win.matchMedia === 'function' ? QUERIES.map((query) => win.matchMedia(query)) : [];
  let last: boolean | null = null;
  const update = (): void => {
    const standalone = isStandalone(win);
    win.document.body.classList.toggle('is-standalone', standalone);
    if (standalone === last) return;
    last = standalone;
    onChange(standalone);
  };
  for (const list of lists) list.addEventListener('change', update);
  update();
  return () => {
    for (const list of lists) list.removeEventListener('change', update);
  };
}
