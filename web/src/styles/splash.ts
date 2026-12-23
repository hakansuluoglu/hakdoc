// The splash that web/index.html paints before any script runs, seen from the app's side.
//
// Nothing has to call this module for the splash to work: a script in index.html watches for the
// status element start-up creates (`.app-splash`, boot.ts), mirrors its messages, leaves when it
// leaves, and records the colour scheme the app puts on `body` for the next start. These functions
// are the explicit form of the same three things, for code that wants to drive them directly:
//   setSplashProgress(0.4, 'Indexing notes')   a progress bar under the mark during a cold start
//   removeSplash()                             take the splash away now
//   rememberTheme('dark' | 'light')            record the scheme and recolour the browser chrome
//
// The storage key is HakDoc's own; the theme setting itself stays in the vault's appearance.json.

export type Scheme = 'dark' | 'light';

export const SPLASH_ID = 'hakdoc-splash';
export const THEME_STORAGE_KEY = 'hakdoc-theme';

/**
 * Colour of the browser's own chrome (`<meta name="theme-color">`): what sits at the top of the
 * window, which is the note on a phone and the tab row otherwise. Kept equal to the stylesheet by
 * splash.test.ts.
 */
export const CHROME_COLORS: Record<Scheme, { phone: string; tablet: string }> = {
  dark: { phone: '#171a22', tablet: '#0f1219' },
  light: { phone: '#fefdfc', tablet: '#f3f1ed' },
};

const TABLET_QUERY = '(min-width: 600px) and (min-height: 600px)';
const LEAVE_MS = 180;

const splashEl = (doc: Document): HTMLElement | null => doc.getElementById(SPLASH_ID);

/**
 * Shows start-up progress. `fraction` is 0 to 1; `null` hides the bar again. `message` replaces
 * the line under it when given.
 */
export function setSplashProgress(fraction: number | null, message?: string, doc: Document = document): void {
  const splash = splashEl(doc);
  if (!splash) return;
  const track = splash.querySelector<HTMLElement>('.hakdoc-splash-progress');
  const bar = splash.querySelector<HTMLElement>('.hakdoc-splash-progress-bar');
  if (track && bar) {
    track.classList.toggle('is-visible', fraction !== null);
    if (fraction !== null) bar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  }
  if (message !== undefined) {
    const line = splash.querySelector<HTMLElement>('.hakdoc-splash-message');
    if (line) line.textContent = message;
  }
}

/** Fades the splash out and removes it. Safe to call more than once, and when there is none. */
export function removeSplash(doc: Document = document): Promise<void> {
  const splash = splashEl(doc);
  if (!splash) return Promise.resolve();
  const view = doc.defaultView;
  const instant = !view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  if (instant) {
    splash.remove();
    return Promise.resolve();
  }
  splash.classList.add('is-leaving');
  return new Promise((resolve) => {
    // A timer, not `transitionend`: the event never fires in a hidden tab, and the splash must go.
    view.setTimeout(() => {
      splash.remove();
      resolve();
    }, LEAVE_MS);
  });
}

/**
 * Records the scheme the app just applied, for the next start, and brings the browser chrome
 * colour in line with it now.
 */
export function rememberTheme(scheme: Scheme, doc: Document = document): void {
  const view = doc.defaultView;
  try {
    view?.localStorage.setItem(THEME_STORAGE_KEY, scheme);
  } catch {
    // Storage can be unavailable (private mode); the next start then follows the system setting.
  }
  doc.documentElement.setAttribute('data-hakdoc-theme', scheme);
  const tablet = view?.matchMedia?.(TABLET_QUERY).matches === true;
  const color = CHROME_COLORS[scheme][tablet ? 'tablet' : 'phone'];
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}
