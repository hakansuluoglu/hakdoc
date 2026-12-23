// Keeps the browser's chrome in the app's colours: the `theme-color` of the page (the title bar of
// the installed app on a Mac, the toolbar tint in Safari and Chrome on a phone), the ground behind
// the app frame (what shows while a page rubber-bands or the keyboard slides), and the theme the
// splash of the next start uses (index.html reads `hakdoc-theme` before its first frame).
import type { AppInternal } from '../obsidian/internal';

export const THEME_STORAGE_KEY = 'hakdoc-theme';

/** `rgb(23, 26, 34)` / `rgba(…)` to `#171a22`; `null` for anything else, transparent included. */
export function toHexColour(value: string): string | null {
  const match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(value.trim());
  if (!match) return null;
  const alpha = match[4];
  if (alpha !== undefined && parseFloat(alpha) === 0) return null;
  return '#' + [match[1], match[2], match[3]].map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('');
}

/** The colour at the top edge of the app: the tab strip where there is one, else the note's ground. */
function chromeColour(doc: Document): string | null {
  const view = doc.defaultView;
  if (!view) return null;
  const candidates: Array<Element | null> = [
    doc.body.classList.contains('is-tablet') ? doc.querySelector('.workspace-split.mod-root .workspace-tab-header-container') : null,
    doc.body,
  ];
  for (const el of candidates) {
    if (!el) continue;
    const colour = toHexColour(view.getComputedStyle(el).backgroundColor);
    if (colour) return colour;
  }
  return null;
}

/** Applies the colours once and after every theme or layout-profile change. Returns the function that stops it. */
export function installThemeColor(app: AppInternal, doc: Document = document): () => void {
  let frame = 0;
  const apply = (): void => {
    frame = 0;
    const body = doc.body;
    const dark = body.classList.contains('theme-dark');
    try {
      doc.defaultView?.localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
    } catch {
      // Storage can be blocked; the splash then follows the system.
    }
    const ground = doc.defaultView ? toHexColour(doc.defaultView.getComputedStyle(body).backgroundColor) : null;
    if (ground) doc.documentElement.style.backgroundColor = ground;
    const colour = chromeColour(doc) ?? ground;
    if (!colour) return;
    // One tag without a media condition: the app's theme decides, not the system's scheme.
    const metas = Array.from(doc.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
    const meta = metas.shift() ?? doc.head.appendChild(Object.assign(doc.createElement('meta'), { name: 'theme-color' }));
    for (const extra of metas) extra.remove();
    meta.removeAttribute('media');
    if (meta.content !== colour) meta.content = colour;
  };
  // After the style change has been applied; several triggers in one frame collapse into one read.
  const schedule = (): void => {
    const view = doc.defaultView;
    if (!view || frame) return;
    frame = view.requestAnimationFrame(apply);
  };

  const refs = [app.workspace.on('css-change', schedule), app.workspace.on('layout-change', schedule)];
  const observer = new MutationObserver(schedule);
  observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  schedule();
  return () => {
    for (const ref of refs) app.workspace.offref(ref);
    observer.disconnect();
    if (frame) doc.defaultView?.cancelAnimationFrame(frame);
  };
}
