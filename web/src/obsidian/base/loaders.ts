/*
 * Lazily loaded libraries: Prism, MathJax, Mermaid, PDF.js (and PixiJS, which HakDoc does not ship).
 *
 * Each `load*()` is idempotent, resolves with the library, publishes it under the window global
 * plugins expect, and may be called again after a failed load. Everything heavy is behind a dynamic
 * `import()`, so none of it is part of the entry chunk. The official typings declare these results
 * as `any`; the same is done here because the libraries' own types would pull them into every
 * importer's type check.
 */

/** The window properties this module reads and publishes. Not a global augmentation on purpose. */
interface LazyGlobals {
  Prism?: any;
  MathJax?: any;
  mermaid?: any;
  pdfjsLib?: any;
}

function globals(): LazyGlobals {
  return window as unknown as LazyGlobals;
}

/** Runs `load` once and shares its promise; a failure is forgotten so the next call tries again. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

// ---------------------------------------------------------------------------------------------
// Prism
// ---------------------------------------------------------------------------------------------

const prismOnce = once(async (): Promise<any> => {
  const g = globals();
  // Must be set before the library evaluates: without it Prism highlights the whole page by
  // itself as soon as it loads.
  if (g.Prism && typeof g.Prism === 'object') g.Prism.manual = true;
  else g.Prism = { manual: true };
  const module: any = await import('prismjs');
  // In a browser the library publishes itself; elsewhere take the module's export.
  const prism = g.Prism && typeof g.Prism.highlight === 'function' ? g.Prism : (module.default ?? module);
  g.Prism = prism;
  return prism;
});

/** Loads Prism (core plus markup, CSS, C-like and JavaScript) and publishes it as `window.Prism`. */
export function loadPrism(): Promise<any> {
  return prismOnce();
}

/** What `lazy/prism-languages.ts` provides: component files, aliases and prerequisites. */
type PrismCatalog = typeof import('./lazy/prism-languages');

const prismCatalogOnce = once((): Promise<PrismCatalog> => import('./lazy/prism-languages'));

const prismLanguageLoads = new Map<string, Promise<boolean>>();

function hasPrismLanguage(prism: any, id: string): boolean {
  // `languages` also carries helper functions (`extend`, `insertBefore`, `DFS`); a grammar is an object.
  return Object.hasOwn(prism.languages, id) && typeof prism.languages[id] === 'object';
}

function loadPrismLanguageById(prism: any, catalog: PrismCatalog, id: string): Promise<boolean> {
  if (hasPrismLanguage(prism, id)) return Promise.resolve(true);
  let pending = prismLanguageLoads.get(id);
  if (!pending) {
    pending = (async () => {
      const file = catalog.files.get(id);
      if (!file) return false;
      // Components extend the grammars they require, so those must exist first.
      for (const dependency of catalog.requires.get(id) ?? []) {
        await loadPrismLanguageById(prism, catalog, dependency);
      }
      await file();
      return hasPrismLanguage(prism, id);
    })().catch((error: unknown) => {
      prismLanguageLoads.delete(id);
      throw error;
    });
    prismLanguageLoads.set(id, pending);
  }
  return pending;
}

/**
 * Makes sure Prism can highlight `language` (an id or alias such as `python`, `py`, `ts`, `sh`),
 * loading Prism itself and the grammar's prerequisites as needed. Resolves to `false` for a
 * language Prism does not know, and rejects only when a file cannot be fetched.
 *
 * Grammars a language merely *optionally* builds on (for example YAML front matter inside a
 * Markdown block) are used when they happen to be loaded already; they are not fetched for it.
 */
export async function loadPrismLanguage(language: string): Promise<boolean> {
  const name = String(language ?? '').trim().toLowerCase();
  if (!name) return false;
  const prism = await loadPrism();
  if (hasPrismLanguage(prism, name)) return true;
  const catalog = await prismCatalogOnce();
  return loadPrismLanguageById(prism, catalog, catalog.aliases.get(name) ?? name);
}

// ---------------------------------------------------------------------------------------------
// MathJax
// ---------------------------------------------------------------------------------------------

/*
 * MathJax 3's self-contained "tex-chtml-full" component: TeX input with every extension, CommonHTML
 * output (the reference output; design/compat/markdown.md 4.12). It never needs the network apart
 * from its web fonts.
 *
 * Fonts: the output's stylesheet refers to its fonts as `<fontURL>/<file name>`, but the bundler
 * gives every asset a hashed name. So MathJax is configured with a placeholder font URL, and the
 * `@font-face` sources are rewritten to the real asset URLs once, when the stylesheet is created.
 */
const MATHJAX_FONT_PLACEHOLDER = 'https://mathjax-fonts.invalid';

function rewriteMathJaxFontUrls(css: string, fontUrls: Record<string, string>): string {
  const pattern = new RegExp(`${MATHJAX_FONT_PLACEHOLDER.replaceAll('.', '\\.')}/([^"')]+)`, 'g');
  return css.replaceAll(pattern, (whole, file: string) => fontUrls[file] ?? whole);
}

function isLoadedMathJax(value: any): boolean {
  return !!value && typeof value.tex2chtml === 'function' && !!value.startup?.output;
}

/** The loaded library, once `loadMathJax()` has resolved. */
let mathJax: any = null;

/** Addresses of MathJax's font files, known once `loadMathJax()` has resolved. */
let mathJaxFontUrls: Record<string, string> = {};

/**
 * Creates MathJax's stylesheet with the real font URLs and puts it in the document. From then on
 * MathJax adds rules to this element in place (it only emits CSS for characters actually used).
 */
function installMathJaxStyleSheet(library: any): void {
  const sheet: HTMLStyleElement = library.startup.output.styleSheet(library.startup.document);
  sheet.textContent = rewriteMathJaxFontUrls(sheet.textContent ?? '', mathJaxFontUrls);
  document.head.appendChild(sheet);
}

function flushMathJaxStyleSheet(library: any): void {
  const output = library.startup.output;
  const existing: HTMLStyleElement | null = output.chtmlStyles ?? null;
  if (!existing) {
    installMathJaxStyleSheet(library);
    return;
  }
  // New rules are inserted through the element's CSSOM sheet, which only exists while attached.
  if (!existing.isConnected) document.head.appendChild(existing);
  output.styleSheet(library.startup.document);
}

const mathJaxOnce = once(async (): Promise<void> => {
  const g = globals();
  if (isLoadedMathJax(g.MathJax)) {
    // Something else already loaded MathJax (with its own font setup): use it as it is.
    mathJax = g.MathJax;
    rememberStockMathTables(mathJax);
    return;
  }

  // The component reads its configuration from `window.MathJax` and then replaces that object
  // with the library. Settings a plugin put there beforehand are kept, except the ones this
  // loader depends on.
  const given: Record<string, any> = g.MathJax && typeof g.MathJax === 'object' ? g.MathJax : {};
  let fail: (error: Error) => void = () => undefined;
  const failed = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  failed.catch(() => undefined);

  g.MathJax = {
    ...given,
    tex: { inlineMath: [['$', '$'], ['\\(', '\\)']], processEscapes: true, ...given.tex },
    chtml: { ...given.chtml, fontURL: MATHJAX_FONT_PLACEHOLDER },
    // The context menu would fetch further components from a CDN-style path that does not exist here.
    options: { enableMenu: false, ...given.options },
    // Nothing on the page is typeset automatically; callers use `renderMath`.
    startup: { ...given.startup, typeset: false },
    loader: {
      ...given.loader,
      // By default a start-up failure is only logged and the start-up promise never settles.
      failed: (error: { message?: string }) => fail(new Error(`MathJax failed to start: ${error?.message ?? String(error)}`)),
    },
  };

  try {
    const [fonts] = await Promise.all([
      import('./lazy/mathjax-fonts'),
      // @ts-expect-error The component bundle has no typings; it is loaded for its effect on window.MathJax.
      import('mathjax/es5/tex-chtml-full.js'),
    ]);
    mathJaxFontUrls = fonts.fontUrls;
    await Promise.race([g.MathJax?.startup?.promise, failed]);
    if (!isLoadedMathJax(g.MathJax)) throw new Error('MathJax failed to start');
  } catch (error) {
    // Leave no half-configured global behind, so a retry starts clean.
    if (!isLoadedMathJax(g.MathJax)) g.MathJax = Object.keys(given).length > 0 ? given : undefined;
    throw error;
  }

  mathJax = g.MathJax;
  rememberStockMathTables(mathJax);
  installMathJaxStyleSheet(mathJax);
});

// TeX keeps what `\def`, `\newcommand`, `\let`, `\newenvironment`, `\DeclareMathOperator` and the
// like define for every later formula on the page: there is one TeX reader, and nothing resets it.
// The definitions go into symbol tables that are empty when MathJax starts and are looked up before
// the tables that came with it; `\require` adds whole tables later. So a name has kept the meaning
// MathJax started with exactly when no table other than the starting, filled ones knows it.

const MATH_TABLE_KINDS = ['macro', 'delimiter', 'environment'] as const;

/** The tables TeX writes definitions into, by name: never MathJax's own, however full they are found. */
const MATH_DEFINITION_TABLES = /^(?:new-.*|ams-declare-ops|mathtools-paired-delims)$/i;

/**
 * Tables `\require{physics}` adds: fixed, MathJax's own. Physics notes ask for the package, and it
 * takes over everyday names (`\sin`, `\exp`, `\div`), which have not been redefined by anyone.
 */
const MATH_PACKAGE_TABLES = /^Physics-/;

/** The symbol tables that came filled with MathJax; `null` until it has loaded. */
let stockMathTables: WeakSet<object> | null = null;

/** The TeX reader's symbol tables of one kind, in lookup order; `null` when they cannot be read. */
function mathTables(library: any, kind: string): any[] | null {
  const inputs: unknown = library?.startup?.input;
  const tex: any = Array.isArray(inputs) ? inputs.find((jax: any) => jax?.name === 'TeX') : null;
  const list: unknown = tex?.parseOptions?.handlers?.get?.(kind)?._configuration;
  if (!list || typeof (list as Iterable<unknown>)[Symbol.iterator] !== 'function') return null;
  const tables = Array.from(list as Iterable<{ item?: unknown }>, (entry) => entry?.item);
  return tables.every((table: any) => table && typeof table.contains === 'function') ? tables : null;
}

function rememberStockMathTables(library: any): void {
  const stock = new WeakSet<object>();
  for (const kind of MATH_TABLE_KINDS) {
    for (const table of mathTables(library, kind) ?? []) {
      // The tables TeX fills are empty at the start. By name as well: when something else loaded
      // MathJax, formulas may have been typeset before this runs.
      const filled = !(table.map instanceof Map) || table.map.size > 0;
      if (filled && !MATH_DEFINITION_TABLES.test(String(table.name ?? ''))) stock.add(table);
    }
  }
  stockMathTables = stock;
}

/**
 * True when TeX typeset so far on this page has given `name` (a control sequence without its
 * backslash, or an environment's name) a meaning other than the one MathJax started with. Also true
 * when that cannot be told. False while MathJax is not loaded: nothing has been typeset then.
 *
 * For code that typesets text it does not trust and has checked name by name: a note shown earlier
 * may have redefined a harmless name into one that puts an address on the output.
 */
export function isMathNameRedefined(name: string): boolean {
  if (!mathJax) return false;
  if (!stockMathTables) return true;
  for (const kind of MATH_TABLE_KINDS) {
    const tables = mathTables(mathJax, kind);
    if (!tables) return true;
    const symbol = kind === 'delimiter' ? `\\${name}` : name;
    for (const table of tables) {
      if (stockMathTables.has(table) || MATH_PACKAGE_TABLES.test(String(table.name ?? ''))) continue;
      if (table.contains(symbol) === true) return true;
    }
  }
  return false;
}

/** Loads MathJax and publishes it as `window.MathJax`. */
export function loadMathJax(): Promise<void> {
  return mathJaxOnce();
}

function createMathContainer(display: boolean): HTMLElement {
  const container = document.createElement('mjx-container');
  container.className = 'MathJax';
  container.setAttribute('jax', 'CHTML');
  if (display) container.setAttribute('display', 'true');
  return container;
}

/** Attributes whose value is a URL the browser may follow or load. */
const MATH_URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'action', 'formaction']);
/** Characters a browser ignores inside a URL scheme, so `java\tscript:` is still a script URL. */
const URL_PADDING = /[\u0000-\u0020\u00A0\u1680\u180E\u2000-\u2029\u205F\u3000]/g;
/** Same test as the HTML sanitiser: script and data URLs are out, unknown protocols stay. */
const SCRIPT_OR_DATA_URL = /^(?:\w+script|data):/i;

/**
 * Math is typeset from note text and inserted as it is: nothing downstream sanitises it. TeX can
 * put links on the output (`\href{url}{...}`, `\mmlToken{mi}[href=...]{...}`), so the element is
 * held to the rules the HTML sanitiser applies (design/compat/markdown.md 2.15): no script or data
 * URLs, no event handlers, and anchors open in a new browsing context without an opener.
 */
function hardenMath(root: HTMLElement): HTMLElement {
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const name of el.getAttributeNames()) {
      const lower = name.toLowerCase();
      if (lower.startsWith('on')) {
        el.removeAttribute(name);
      } else if (MATH_URL_ATTRIBUTES.has(lower)) {
        const url = (el.getAttribute(name) ?? '').replace(URL_PADDING, '');
        if (SCRIPT_OR_DATA_URL.test(url)) el.removeAttribute(name);
      }
    }
    if (el.localName === 'a') {
      el.setAttribute('target', '_blank');
      if (!el.hasAttribute('rel')) el.setAttribute('rel', 'noopener nofollow');
    }
  }
  return root;
}

function typesetMath(library: any, source: string, display: boolean): HTMLElement {
  try {
    return hardenMath(library.tex2chtml(source, { display }) as HTMLElement);
  } catch (error) {
    // TeX errors come back as rendered error boxes; an exception here means MathJax wanted to
    // load something it cannot (an extension outside the bundle). Show the source instead.
    const container = createMathContainer(display);
    const box = document.createElement('mjx-merror');
    box.setAttribute('title', error instanceof Error ? error.message : 'MathJax could not typeset this');
    box.textContent = source;
    container.appendChild(box);
    return container;
  }
}

/**
 * Typesets LaTeX and returns the `mjx-container` element. Call `finishRenderMath()` after a batch
 * so the stylesheet covers what was typeset.
 *
 * MathJax should be loaded first (`await loadMathJax()`). When it is not, loading starts now and
 * the returned element shows the source text until it is replaced, in place, by the typeset math.
 */
export function renderMath(source: string, display: boolean): HTMLElement {
  source = String(source ?? '');
  if (mathJax) return typesetMath(mathJax, source, !!display);

  const placeholder = createMathContainer(!!display);
  placeholder.textContent = source;
  const upgrade = loadMathJax().then(
    () => {
      if (!mathJax) return;
      const rendered = typesetMath(mathJax, source, !!display);
      for (const name of rendered.getAttributeNames()) placeholder.setAttribute(name, rendered.getAttribute(name) ?? '');
      placeholder.replaceChildren(...Array.from(rendered.childNodes));
      // Nobody may call finishRenderMath for a render that predates the library.
      flushMathJaxStyleSheet(mathJax);
    },
    () => undefined, // The placeholder keeps showing the source.
  );
  pendingMath.add(upgrade);
  void upgrade.then(() => pendingMath.delete(upgrade));
  return placeholder;
}

/** Placeholders handed out by `renderMath` before MathJax was loaded, still waiting for it. */
const pendingMath = new Set<Promise<void>>();

/**
 * Brings MathJax's stylesheet up to date with everything typeset since the last call. Also waits
 * for math that `renderMath` returned as a placeholder, so after this resolves it is typeset.
 */
export async function finishRenderMath(): Promise<void> {
  if (pendingMath.size > 0) await Promise.all(Array.from(pendingMath));
  if (mathJax) flushMathJaxStyleSheet(mathJax);
}

// ---------------------------------------------------------------------------------------------
// Mermaid
// ---------------------------------------------------------------------------------------------

type MermaidConfig = Record<string, unknown>;

function mermaidThemeFromBody(): 'dark' | 'default' {
  return document.body.classList.contains('theme-dark') ? 'dark' : 'default';
}

const mermaidOnce = once(async (): Promise<any> => {
  const module: any = await import('mermaid');
  // Our own instance rather than the package's shared default, which other code could reconfigure.
  const mermaid: any = typeof module.createMermaid === 'function' ? module.createMermaid() : (module.default ?? module);
  const initialize: (config: MermaidConfig) => void = mermaid.initialize.bind(mermaid);

  // What callers asked for. Neutral start: nothing renders by itself, diagram text is untrusted.
  let requested: MermaidConfig = { startOnLoad: false, securityLevel: 'strict' };
  // Diagrams follow the app theme for as long as no caller has picked a theme of their own.
  const followsBodyTheme = (): boolean => requested.theme === undefined || requested.theme === null;
  const effective = (): MermaidConfig => (followsBodyTheme() ? { ...requested, theme: mermaidThemeFromBody() } : { ...requested });
  const apply = (): void => initialize(effective());

  // Callers keep calling `mermaid.initialize`; routing it through here keeps `getConfig` truthful
  // and lets the theme keep following the app when the caller's config does not name one.
  mermaid.initialize = (config?: MermaidConfig): void => {
    requested = { ...(config ?? {}) };
    apply();
  };

  // Mermaid itself no longer has `mermaidAPI`, but it is part of the surface plugins were given
  // (design/compat/globals-and-dom.md section 10).
  if (!mermaid.mermaidAPI) {
    mermaid.mermaidAPI = {
      getConfig: (): MermaidConfig => effective(),
      setConfig: (config: MermaidConfig): MermaidConfig => {
        requested = { ...requested, ...config };
        apply();
        return effective();
      },
      initialize: (config?: MermaidConfig): void => mermaid.initialize(config),
      parse: (text: string, options?: unknown): Promise<unknown> => mermaid.parse(text, options),
      // Third argument: the old `(svg, bindFunctions)` callback, or a container element.
      render: async (id: string, text: string, callbackOrContainer?: unknown, container?: Element): Promise<unknown> => {
        const callback =
          typeof callbackOrContainer === 'function' ? (callbackOrContainer as (svg: string, bind?: unknown) => void) : null;
        const result = await mermaid.render(id, text, callback ? container : callbackOrContainer);
        callback?.(result.svg, result.bindFunctions);
        return result;
      },
    };
  }

  apply();

  let lastTheme = mermaidThemeFromBody();
  new MutationObserver(() => {
    const theme = mermaidThemeFromBody();
    if (theme === lastTheme) return;
    lastTheme = theme;
    if (followsBodyTheme()) apply();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const g = globals();
  // An existing value is kept (a plugin may have brought its own build).
  if (g.mermaid === null || g.mermaid === undefined) g.mermaid = mermaid;
  return mermaid;
});

/**
 * Loads Mermaid and resolves with its API object (`initialize`, `render`, `parse`, plus a
 * `mermaidAPI` compatibility object). `window.mermaid` is set unless something is already there.
 * The initial theme is `dark` or `default` after the body's `theme-dark` / `theme-light` class and
 * follows later changes of it; diagrams already drawn are not redrawn.
 */
export function loadMermaid(): Promise<any> {
  return mermaidOnce();
}

// ---------------------------------------------------------------------------------------------
// PDF.js
// ---------------------------------------------------------------------------------------------

const pdfJsOnce = once(async (): Promise<any> => {
  // The "legacy" build is the one that still runs on the Safari versions of older iPhones and iPads.
  const [library, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    // `?url` makes the bundler emit the worker as its own file and hand back its address.
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  library.GlobalWorkerOptions.workerSrc = worker.default;
  // Observed behaviour: once loaded, the global cannot be replaced (assignments are ignored).
  Object.defineProperty(window, 'pdfjsLib', {
    configurable: true,
    enumerable: true,
    get: () => library,
    set: () => undefined,
  });
  return library;
});

/** Loads PDF.js with its worker configured and publishes it as `window.pdfjsLib`. */
export function loadPdfJs(): Promise<any> {
  return pdfJsOnce();
}

// ---------------------------------------------------------------------------------------------
// PixiJS
// ---------------------------------------------------------------------------------------------

/** HakDoc does not bundle PixiJS (the reference app uses it for its graph view only). */
export function loadPixi(): Promise<any> {
  return Promise.reject(new Error('PixiJS is not available in HakDoc: loadPixi() has nothing to load'));
}
