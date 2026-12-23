// The twelve built-in post-processors, in the order of design/compat/markdown.md §5.1. They are
// ordinary entries of the global registry: eleven without a sort order, then the syntax highlighter
// at 100, so a plugin processor at the default order runs between them.
import type * as O from 'obsidian';
import type * as I from '../internal';
import { getSanitizer, sanitizeHTMLToDom } from '../base/html';
import { finishRenderMath, loadMermaid, loadPrismLanguage, renderMath } from '../base/loaders';
import { setIcon } from '../icons/icons';
import { getRenderHooks } from './context';
import { MarkdownPreviewRenderer } from './registry';
import { t } from './strings';

type Context = I.MarkdownPostProcessorContextInternal;
type BuiltinProcessor = (el: HTMLElement, ctx: Context) => void;

function pushPromise(ctx: Context, promise: Promise<unknown>): void {
  // A plugin may call a built-in with a context of its own making.
  if (Array.isArray(ctx.promises)) ctx.promises.push(promise);
}

// 1 ---------------------------------------------------------------------------------------------

function frontmatter(el: HTMLElement): void {
  for (const block of Array.from(el.querySelectorAll<HTMLElement>('.frontmatter'))) {
    block.style.display = 'none';
    block.parentElement?.classList.add('mod-frontmatter', 'mod-ui');
  }
}

// 2 ---------------------------------------------------------------------------------------------

function footnoteIds(el: HTMLElement, ctx: Context): void {
  const suffix = `-${ctx.docId}`;
  // `MarkdownRenderer.render` hands over its whole container, which may hold earlier renders:
  // what already carries a document id is left alone.
  for (const target of Array.from(el.querySelectorAll('[data-footnote-id]'))) {
    if (target.hasAttribute('id')) continue;
    const id = `${target.getAttribute('data-footnote-id')}${suffix}`;
    target.setAttribute('data-footnote-id', id);
    target.setAttribute('id', id);
  }
  for (const link of Array.from(el.querySelectorAll('a.footnote-link'))) {
    const href = link.getAttribute('href');
    if (href && /^#fn(?:ref)?-\d+(?:-\d+)?$/.test(href)) link.setAttribute('href', `${href}${suffix}`);
  }
}

// 3 ---------------------------------------------------------------------------------------------

let mermaidCounter = 0;

/** Splits a selector list at its top-level commas (not those inside `:is(…)` and the like). */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index++) {
    const char = list[index];
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) {
      out.push(list.slice(start, index));
      start = index + 1;
    }
  }
  out.push(list.slice(start));
  return out.map((selector) => selector.trim());
}

/**
 * The part of a diagram's stylesheet that can only ever style that diagram: rules whose every
 * selector starts at the diagram's own id, and keyframes. `null` when the text cannot be checked.
 *
 * A `<style>` element applies to the whole document wherever it sits, and a diagram's text can set
 * the library's theme CSS, so the stylesheet is note-controlled text like any other.
 */
export function scopeDiagramCss(css: string, id: string): string | null {
  if (typeof CSSStyleSheet !== 'function') return null;
  let sheet: CSSStyleSheet;
  try {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
  } catch {
    return null;
  }
  const scope = `#${typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id}`;
  const scoped = (selector: string): boolean => {
    if (!selector.startsWith(scope)) return false;
    const next = selector.charAt(scope.length);
    // The id itself, not a longer id that merely begins with it.
    return next === '' || !/[\w-\\]/.test(next);
  };
  const keep = (rules: CSSRuleList): string => {
    let out = '';
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        // A nested rule can refer back to its parent from anywhere in a selector (`:root:has(&)`).
        const nested = (rule as CSSStyleRule & { cssRules?: CSSRuleList }).cssRules;
        if (nested && nested.length > 0) continue;
        if (splitSelectors(rule.selectorText).every(scoped)) out += `${rule.cssText}\n`;
      } else if (rule instanceof CSSKeyframesRule) {
        out += `${rule.cssText}\n`;
      } else if (rule instanceof CSSMediaRule) {
        const inner = keep(rule.cssRules);
        if (inner) out += `@media ${rule.conditionText} {\n${inner}}\n`;
      }
      // `@import`, `@font-face`, `@namespace` and anything else: dropped.
    }
    return out;
  };
  return keep(sheet.cssRules);
}

/**
 * Mermaid sanitises its own output in strict mode; it goes through our sanitiser once more so that
 * the result does not depend on that. Same allowances as the library's: its labels are HTML inside
 * `foreignObject`, and the diagram's own `<style>` carries its look, cut down to the rules that are
 * scoped to the diagram (`id` is the id the diagram was rendered under).
 */
export function sanitizeDiagram(svg: string, id: string): DocumentFragment {
  const sanitised = getSanitizer().sanitize(svg, {
    ADD_TAGS: ['foreignObject'],
    ADD_ATTR: ['dominant-baseline'],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment | null;
  const fragment = sanitised ? document.adoptNode(sanitised) : document.createDocumentFragment();
  for (const style of Array.from(fragment.querySelectorAll('style'))) {
    const css = scopeDiagramCss(style.textContent ?? '', id);
    if (css === null) style.remove();
    else style.textContent = css;
  }
  return fragment;
}

async function drawMermaid(host: HTMLElement, source: string): Promise<void> {
  try {
    const mermaid = await loadMermaid();
    const id = `mermaid-${Date.now().toString(36)}-${mermaidCounter++}`;
    const result = await mermaid.render(id, source);
    host.replaceChildren(sanitizeDiagram(String(result?.svg ?? ''), id));
  } catch (error) {
    // Show what was written, so a typo in a diagram is fixable from the reading view.
    host.empty();
    host.createDiv({ cls: 'mermaid-error', text: `${t('mermaid.failed')} ${error instanceof Error ? error.message : ''}`.trim() });
    host.createEl('pre').createEl('code', { text: source });
  }
}

function mermaid(el: HTMLElement, ctx: Context): void {
  for (const code of Array.from(el.querySelectorAll('code.language-mermaid'))) {
    const pre = code.parentElement;
    if (!pre || pre.nodeName !== 'PRE') continue;
    const host = createDiv({ cls: 'mermaid' });
    pre.replaceWith(host);
    pushPromise(ctx, drawMermaid(host, code.textContent ?? ''));
  }
}

// 4 ---------------------------------------------------------------------------------------------

function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  return Promise.reject(new Error('The clipboard is not available'));
}

function copyButtons(el: HTMLElement): void {
  for (const code of Array.from(el.querySelectorAll('pre > code'))) {
    const pre = code.parentElement as HTMLElement;
    if (pre.querySelector(':scope > button.copy-code-button')) continue;
    const button = pre.createEl('button', { cls: 'copy-code-button', attr: { type: 'button', 'aria-label': t('code.copy') } });
    setIcon(button, 'lucide-copy');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const value = (pre.querySelector(':scope > code')?.textContent ?? '').replace(/\n$/, '');
      copyText(value).then(
        () => {
          setIcon(button, 'lucide-check');
          button.setAttribute('aria-label', t('code.copied'));
          window.setTimeout(() => {
            setIcon(button, 'lucide-copy');
            button.setAttribute('aria-label', t('code.copy'));
          }, 1500);
        },
        (error: unknown) => console.error(error),
      );
    });
  }
}

// 5 ---------------------------------------------------------------------------------------------

function math(el: HTMLElement, ctx: Context): void {
  const targets = Array.from(el.querySelectorAll<HTMLElement>('.math:not(.is-loaded)'));
  if (targets.length === 0) return;
  for (const target of targets) {
    const source = target.textContent ?? '';
    // Typeset in place when MathJax is loaded; otherwise a placeholder that upgrades itself.
    target.replaceChildren(renderMath(source, target.classList.contains('math-block')));
    target.classList.add('is-loaded');
  }
  pushPromise(ctx, finishRenderMath());
}

// 6 ---------------------------------------------------------------------------------------------

const IMAGE_WAIT_MS = 10_000;
const DEFAULT_IFRAME_SANDBOX = 'allow-forms allow-presentation allow-same-origin allow-scripts allow-modals';

/** A video or post URL written in image position → the address of its embeddable player. */
export function externalEmbedUrl(src: string): string | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^(?:www|m|mobile)\./, '');
  const id = /^[\w-]{6,20}$/;
  if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'youtu.be') {
    let video: string | null = null;
    if (host === 'youtu.be') video = url.pathname.slice(1).split('/')[0] ?? null;
    else if (url.pathname === '/watch') video = url.searchParams.get('v');
    else video = /^\/(?:embed|shorts|live)\/([^/]+)/.exec(url.pathname)?.[1] ?? null;
    if (!video || !id.test(video)) return null;
    const start = /^(\d+)s?$/.exec(url.searchParams.get('t') ?? url.searchParams.get('start') ?? '')?.[1];
    return `https://www.youtube.com/embed/${video}${start ? `?start=${start}` : ''}`;
  }
  if (host === 'twitter.com' || host === 'x.com') {
    const status = /^\/[^/]+\/status(?:es)?\/(\d+)/.exec(url.pathname)?.[1];
    if (!status) return null;
    const theme = document.body.classList.contains('theme-dark') ? 'dark' : 'light';
    return `https://platform.twitter.com/embed/Tweet.html?id=${status}&theme=${theme}`;
  }
  return null;
}

function whenImageSettles(image: HTMLImageElement): Promise<void> {
  if (image.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer);
      image.removeEventListener('load', done);
      image.removeEventListener('error', done);
      resolve();
    };
    // An image that never answers must not keep "render complete" waiting for ever.
    const timer = window.setTimeout(done, IMAGE_WAIT_MS);
    image.addEventListener('load', done);
    image.addEventListener('error', done);
  });
}

function images(el: HTMLElement, ctx: Context): void {
  for (const image of Array.from(el.querySelectorAll('img'))) {
    const src = image.getAttribute('src') ?? '';
    const player = externalEmbedUrl(src);
    if (player) {
      const frame = createEl('iframe', {
        cls: 'external-embed mod-receives-events',
        attr: { src: player, sandbox: DEFAULT_IFRAME_SANDBOX, allow: 'fullscreen', allowfullscreen: '', frameborder: '0' },
      });
      const alt = image.getAttribute('alt');
      if (alt) frame.setAttribute('title', alt);
      for (const name of ['width', 'height']) {
        const value = image.getAttribute(name);
        if (value) frame.setAttribute(name, value);
      }
      image.replaceWith(frame);
      continue;
    }
    image.setAttribute('referrerpolicy', 'no-referrer');
    if (src) pushPromise(ctx, whenImageSettles(image));
  }
}

// 7 ---------------------------------------------------------------------------------------------

// The stylesheet names the icon per type in `--callout-icon` (markdown.md §2.5). This table is the
// same mapping, used while the callout has no computed style yet (a detached section) or no
// stylesheet answers.
const CALLOUT_ICONS: Record<string, string> = {
  note: 'lucide-pencil',
  abstract: 'lucide-clipboard-list',
  summary: 'lucide-clipboard-list',
  tldr: 'lucide-clipboard-list',
  info: 'lucide-info',
  todo: 'lucide-check-circle-2',
  important: 'lucide-flame',
  tip: 'lucide-flame',
  hint: 'lucide-flame',
  success: 'lucide-check',
  check: 'lucide-check',
  done: 'lucide-check',
  question: 'help-circle',
  help: 'help-circle',
  faq: 'help-circle',
  warning: 'lucide-alert-triangle',
  caution: 'lucide-alert-triangle',
  attention: 'lucide-alert-triangle',
  failure: 'lucide-x',
  fail: 'lucide-x',
  missing: 'lucide-x',
  danger: 'lucide-zap',
  error: 'lucide-zap',
  bug: 'lucide-bug',
  example: 'lucide-list',
  quote: 'quote-glyph',
  cite: 'quote-glyph',
};
const DEFAULT_CALLOUT_ICON = 'lucide-pencil';

/** `--callout-icon` is an icon id or a quoted string of inline SVG. Returns whether an icon was set. */
function applyCalloutIcon(iconEl: HTMLElement, value: string): boolean {
  let icon = value.trim();
  if (!icon) return false;
  const quote = icon[0];
  if ((quote === '"' || quote === "'") && icon.endsWith(quote) && icon.length >= 2) {
    icon = icon.slice(1, -1).replace(/\\(.)/g, '$1').trim();
  }
  if (icon.startsWith('<')) {
    // Markup from a stylesheet (a snippet, a theme) is as untrusted as markup from a note.
    const svg = sanitizeHTMLToDom(icon).querySelector('svg');
    if (!svg) return false;
    svg.classList.add('svg-icon');
    iconEl.replaceChildren(svg);
    return true;
  }
  iconEl.empty();
  setIcon(iconEl, icon);
  return iconEl.firstChild !== null;
}

function setCalloutIcon(callout: HTMLElement, iconEl: HTMLElement): void {
  const explicit = callout.getAttribute('data-callout-icon');
  if (explicit && applyCalloutIcon(iconEl, explicit)) return;
  if (callout.isConnected) {
    const computed = getComputedStyle(callout).getPropertyValue('--callout-icon');
    if (applyCalloutIcon(iconEl, computed)) return;
  }
  // Keep what a previous pass put there when the stylesheet has nothing to say.
  if (iconEl.firstChild) return;
  const type = callout.getAttribute('data-callout') ?? '';
  applyCalloutIcon(iconEl, CALLOUT_ICONS[type] ?? DEFAULT_CALLOUT_ICON);
}

/**
 * Re-reads `--callout-icon` for the callouts under `root` now that they are in the document: a
 * detached element has no computed style, so custom callout types defined in CSS only get their
 * icon here. The reading view calls it when a section is attached for the first time.
 */
export function refreshCalloutIcons(root: HTMLElement): void {
  for (const callout of Array.from(root.querySelectorAll<HTMLElement>('.callout'))) {
    const iconEl = callout.querySelector<HTMLElement>(':scope > .callout-title > .callout-icon');
    if (iconEl) setCalloutIcon(callout, iconEl);
  }
}

function setCalloutCollapsed(callout: HTMLElement, collapsed: boolean): void {
  const title = callout.querySelector<HTMLElement>(':scope > .callout-title');
  const content = callout.querySelector<HTMLElement>(':scope > .callout-content');
  callout.classList.toggle('is-collapsed', collapsed);
  title?.querySelector(':scope > .callout-fold')?.classList.toggle('is-collapsed', collapsed);
  title?.setAttribute('aria-expanded', String(!collapsed));
  if (content) content.style.display = collapsed ? 'none' : '';
}

function callouts(el: HTMLElement): void {
  for (const callout of Array.from(el.querySelectorAll<HTMLElement>('.callout'))) {
    const title = callout.querySelector<HTMLElement>(':scope > .callout-title');
    if (!title) continue;
    const iconEl = title.querySelector<HTMLElement>(':scope > .callout-icon');
    if (iconEl) {
      setCalloutIcon(callout, iconEl);
      // Outside a reading view nobody tells us when the element reaches the document.
      if (!callout.isConnected && typeof callout.onNodeInserted === 'function' && !callout.closest('.markdown-preview-section')) {
        callout.onNodeInserted(() => setCalloutIcon(callout, iconEl), true);
      }
    }

    const fold = callout.getAttribute('data-callout-fold');
    if (fold !== '+' && fold !== '-') continue;
    if (title.querySelector(':scope > .callout-fold')) continue;
    callout.classList.add('is-collapsible');
    setIcon(title.createDiv({ cls: 'callout-fold' }), 'lucide-chevron-down');
    // The title is the control: reachable by keyboard, announced as a disclosure.
    title.setAttribute('role', 'button');
    title.setAttribute('tabindex', '0');
    setCalloutCollapsed(callout, fold === '-');
    const toggle = (event: Event): void => {
      // A link or a control inside the title keeps its own behaviour.
      const target = event.target as Element | null;
      if (target?.closest('a, button, input, select, textarea') && target.closest('.callout-title') === title) return;
      event.preventDefault();
      setCalloutCollapsed(callout, !callout.classList.contains('is-collapsed'));
    };
    title.addEventListener('click', toggle);
    title.addEventListener('keydown', (event) => {
      if (event.target !== title || (event.key !== 'Enter' && event.key !== ' ')) return;
      toggle(event);
    });
  }
}

// 8 ---------------------------------------------------------------------------------------------

const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;
const LTR_CHAR = /[A-Za-zÀ-ɏͰ-ϿЀ-ԯḀ-῿぀-ヿ㐀-鿿가-힯]/;

/** Direction of the first strongly directional character; `auto` when there is none. */
export function textDirection(value: string): 'ltr' | 'rtl' | 'auto' {
  for (const char of value) {
    if (RTL_CHAR.test(char)) return 'rtl';
    if (LTR_CHAR.test(char)) return 'ltr';
  }
  return 'auto';
}

function cellDirection(cell: Element): 'ltr' | 'rtl' | 'auto' {
  // Math and embeds say nothing about the direction of the cell's text.
  let value = '';
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('.math, .internal-embed')) continue;
    value += node.nodeValue ?? '';
  }
  return textDirection(value);
}

function tables(el: HTMLElement): void {
  // Only for a table that is a reading-view section; `MarkdownRenderer.render` output is left alone.
  if (!el.classList.contains('el-table')) return;
  const table = el.firstElementChild;
  if (!table || table.nodeName !== 'TABLE') return;
  let first: string | null = null;
  for (const cell of Array.from(table.querySelectorAll('th, td'))) {
    const direction = cellDirection(cell);
    cell.setAttribute('dir', direction);
    first ??= direction;
  }
  el.setAttribute('dir', first ?? 'auto');
  el.style.overflowX = 'auto';
}

// 9 ---------------------------------------------------------------------------------------------

function textDirections(el: HTMLElement): void {
  for (const block of Array.from(el.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, .callout-title'))) {
    // A paragraph directly inside a quote or a list item follows its container.
    if (block.nodeName === 'P' && (block.parentElement?.nodeName === 'BLOCKQUOTE' || block.parentElement?.nodeName === 'LI')) continue;
    if (!block.hasAttribute('dir')) block.setAttribute('dir', 'auto');
  }
}

// 10 --------------------------------------------------------------------------------------------

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function mediaSources(el: HTMLElement, ctx: Context): void {
  const app = getRenderHooks(ctx)?.app;
  if (!app) return;
  for (const media of Array.from(el.querySelectorAll('img[src], audio[src], video[src], source[src]'))) {
    if (media.closest('.internal-embed')) continue;
    const src = media.getAttribute('src') ?? '';
    if (!src || HAS_SCHEME.test(src) || src.startsWith('//') || src.startsWith('#')) continue;
    let linkpath: string;
    try {
      linkpath = decodeURIComponent(src.replace(/[?#].*$/, ''));
    } catch {
      continue;
    }
    const file = app.metadataCache.getFirstLinkpathDest(linkpath, ctx.sourcePath);
    if (file) media.setAttribute('src', app.vault.getResourcePath(file));
  }
}

// 11 --------------------------------------------------------------------------------------------

/**
 * The reference registers its `base` code block here (markdown.md §5.1). Bases are out of scope
 * for this release, so the slot is held by a processor that leaves the block as plain code.
 */
function basesCodeBlock(): void {}

// 12 --------------------------------------------------------------------------------------------

/** Above this size highlighting costs more than it helps (one long task per block). */
const MAX_HIGHLIGHT_LENGTH = 200_000;

function languageOf(code: Element): string | null {
  for (const name of Array.from(code.classList)) {
    if (name.startsWith('language-') && name.length > 'language-'.length) return name.slice('language-'.length);
  }
  return null;
}

function prismGrammar(language: string): { prism: any; grammar: unknown } | null {
  const prism = (window as unknown as { Prism?: any }).Prism;
  if (!prism || typeof prism.highlight !== 'function' || !prism.languages) return null;
  if (!Object.hasOwn(prism.languages, language)) return null;
  const grammar = prism.languages[language];
  return grammar && typeof grammar === 'object' ? { prism, grammar } : null;
}

function applyHighlight(code: Element, language: string, source: string): boolean {
  const found = prismGrammar(language);
  if (!found) return false;
  // The block may have been rewritten by a later processor while the grammar was loading.
  if (code.textContent !== source) return true;
  const html = String(found.prism.highlight(source, found.grammar, language));
  // Prism escapes what it wraps; the sanitiser makes sure of it.
  code.replaceChildren(sanitizeHTMLToDom(html));
  // Sanitising must never change what the block says.
  if (code.textContent !== source) code.textContent = source;
  return true;
}

function highlight(el: HTMLElement, ctx: Context): void {
  for (const code of Array.from(el.querySelectorAll('code[class*="language-"]:not(.is-loaded)'))) {
    const language = languageOf(code);
    if (!language) continue;
    code.classList.add('is-loaded');
    const pre = code.parentElement;
    if (pre && pre.nodeName === 'PRE') pre.classList.add(`language-${language}`);
    const source = code.textContent ?? '';
    if (source.length > MAX_HIGHLIGHT_LENGTH) continue;
    // Synchronous once the grammar is there, so a processor at sort order 100 or later sees tokens.
    if (applyHighlight(code, language, source)) continue;
    pushPromise(
      ctx,
      loadPrismLanguage(language).then(
        (known) => {
          if (known) applyHighlight(code, language, source);
        },
        (error: unknown) => console.error(error),
      ),
    );
  }
}

// -----------------------------------------------------------------------------------------------

const BUILTINS: Array<[processor: BuiltinProcessor, sortOrder?: number]> = [
  [frontmatter],
  [footnoteIds],
  [mermaid],
  [copyButtons],
  [math],
  [images],
  [callouts],
  [tables],
  [textDirections],
  [mediaSources],
  [basesCodeBlock],
  [highlight, 100],
];

/**
 * Puts the built-in processors into the registry, once, in order. Called when the renderer module
 * is evaluated, so they precede every plugin entry of the same sort order.
 */
export function registerBuiltinPostProcessors(): void {
  const list = MarkdownPreviewRenderer.postProcessors;
  const missing: O.MarkdownPostProcessor[] = [];
  for (const [processor, sortOrder] of BUILTINS) {
    if (list.includes(processor as O.MarkdownPostProcessor)) continue;
    // The eleven have no `sortOrder` property at all, as observed; only the highlighter carries one.
    if (sortOrder !== undefined) (processor as O.MarkdownPostProcessor).sortOrder = sortOrder;
    missing.push(processor as O.MarkdownPostProcessor);
  }
  if (missing.length === 0) return;
  // In front, so that the stable sort keeps them ahead of plugin entries of the same order even
  // when the registry was emptied and refilled (tests do that).
  list.unshift(...missing);
  list.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

/** The built-in processors in registration order, for tests and for code that must tell them apart. */
export function builtinPostProcessors(): readonly O.MarkdownPostProcessor[] {
  return BUILTINS.map(([processor]) => processor as O.MarkdownPostProcessor);
}
