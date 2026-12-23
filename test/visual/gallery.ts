// Entry of the style gallery: one app state per URL, built as plain DOM from the compat specs.
//   gallery.html?surface=<id>&theme=dark|light&dir=ltr|rtl&vars=0|1&safe=0|1
// Without `surface` it lists every surface. The page never talks to a server.
import './setup';
import '../../web/src/styles/index.css';
import './gallery-harness.css';
import { applyPlatformBodyClasses } from '../../web/src/obsidian/base/platform';
import { afterLayout, div, el, missingIcons } from './dom';
import { SURFACES } from './surfaces';

declare global {
  interface Window {
    /** Resolves once the surface is built, fonts are in and measured positions are written. */
    galleryReady: Promise<void>;
    gallerySurfaces: string[];
    galleryMissingIcons: string[];
  }
}

// What a community theme does: re-declare contract variables after the app stylesheet.
const THEME_VARIABLES = `
body {
  --accent-h: 28;
  --accent-s: 85%;
  --accent-l: 52%;
  --font-text-theme: Georgia, 'Times New Roman', serif;
  --radius-m: 2px;
  --h1-size: 2.4em;
  --tab-radius: 0px;
  --nav-item-size: 15px;
}
.theme-dark {
  --background-primary: #14213d;
  --background-secondary: #0b132b;
  --text-normal: #f1e9da;
  --text-muted: #b8a88f;
}
.theme-light {
  --background-primary: #fff8e7;
  --background-secondary: #f3e3c3;
  --text-normal: #2b2118;
  --text-muted: #7a6650;
}
`;

const params = new URLSearchParams(location.search);
const flag = (name: string): boolean => params.get(name) === '1';

function prepareBody(): void {
  const body = document.body;
  const theme = params.get('theme') === 'light' ? 'theme-light' : 'theme-dark';
  // Order of dom-and-css §2.1; the frameless classes belong to a native window and stay off.
  body.addClass(theme, 'mod-macos', 'is-focused', 'obsidian-app', 'show-inline-title', 'is-floating-nav', 'auto-full-screen', 'show-ribbon', 'show-view-header');
  applyPlatformBodyClasses(document);
  body.style.setProperty('--font-text-size', '16px');
  body.style.setProperty('--indent-size', '4');
  if (params.get('dir') === 'rtl') {
    document.documentElement.dir = 'rtl';
    body.addClass('mod-rtl');
  }
  if (flag('safe')) {
    // Chromium's device emulation reports 0 for env(safe-area-inset-*).
    body.style.setProperty('--safe-area-inset-top', '59px');
    body.style.setProperty('--safe-area-inset-bottom', '34px');
  }
  if (flag('vars')) el(document.head, 'style', '', THEME_VARIABLES, { type: 'text/css' });
}

function buildIndex(): void {
  const page = div(document.body, 'gallery-index');
  el(page, 'h1', 'gallery-index-title', 'HakDoc style gallery');
  el(page, 'p', 'gallery-index-note', 'One state per link. Add &dir=rtl, &vars=1 or &safe=1 to a URL for the other variants.');
  const list = el(page, 'ul', 'gallery-index-list');
  for (const id of Object.keys(SURFACES)) {
    const item = el(list, 'li', 'gallery-index-item');
    el(item, 'span', 'gallery-index-name', id);
    for (const theme of ['dark', 'light']) {
      el(item, 'a', 'gallery-index-link', theme, { href: `?surface=${encodeURIComponent(id)}&theme=${theme}` });
    }
  }
}

async function run(): Promise<void> {
  const id = params.get('surface');
  if (id === null) {
    buildIndex();
    return;
  }
  const surface = SURFACES[id];
  if (!surface) throw new Error(`Unknown surface "${id}"`);
  prepareBody();
  surface();
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  // Positions the app would measure (cursor, selection, hanging indents, menus) need final layout.
  for (const task of afterLayout.splice(0)) task();
  window.galleryMissingIcons = [...missingIcons];
}

window.gallerySurfaces = Object.keys(SURFACES);
window.galleryMissingIcons = [];
window.galleryReady = run().catch((error: unknown) => {
  console.error(error);
  throw error;
});
