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

/** One module per Prism language component; each becomes its own small chunk, fetched on demand. */
const prismLanguageFiles = import.meta.glob([
  '../../../../node_modules/prismjs/components/prism-*.js',
  '!../../../../node_modules/prismjs/components/prism-*.min.js',
]);

interface PrismCatalog {
  /** language id -> loader of its component file */
  files: Map<string, () => Promise<unknown>>;
  /** alias -> language id (`js` -> `javascript`, `py` -> `python`) */
  aliases: Map<string, string>;
  /** language id -> ids that must be loaded before it */
  requires: Map<string, string[]>;
}

function toList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

const prismCatalogOnce = once(async (): Promise<PrismCatalog> => {
  const module: any = await import('prismjs/components.json');
  const languages: Record<string, { alias?: unknown; require?: unknown }> = (module.default ?? module).languages ?? {};
  const catalog: PrismCatalog = { files: new Map(), aliases: new Map(), requires: new Map() };
  for (const [path, load] of Object.entries(prismLanguageFiles)) {
    const id = /prism-([^/]+)\.js$/.exec(path)?.[1];
    if (id && id !== 'core') catalog.files.set(id, load);
  }
  for (const [id, meta] of Object.entries(languages)) {
    if (id === 'meta') continue;
    for (const alias of toList(meta.alias)) catalog.aliases.set(alias, id);
    catalog.requires.set(id, toList(meta.require));
  }
  return catalog;
});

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

const mathJaxFontUrls: Record<string, string> = {};
for (const [path, url] of Object.entries(
  import.meta.glob('../../../../node_modules/mathjax/es5/output/chtml/fonts/woff-v2/*.woff', {
    query: '?url',
    import: 'default',
    eager: true,
  }) as Record<string, string>,
)) {
  mathJaxFontUrls[path.slice(path.lastIndexOf('/') + 1)] = url;
}

function rewriteMathJaxFontUrls(css: string): string {
  return css.replaceAll(new RegExp(`${MATHJAX_FONT_PLACEHOLDER.replaceAll('.', '\\.')}/([^"')]+)`, 'g'), (whole, file: string) => {
    return mathJaxFontUrls[file] ?? whole;
  });
}

function isLoadedMathJax(value: any): boolean {
  return !!value && typeof value.tex2chtml === 'function' && !!value.startup?.output;
}

/** The loaded library, once `loadMathJax()` has resolved. */
let mathJax: any = null;

/**
 * Creates MathJax's stylesheet with the real font URLs and puts it in the document. From then on
 * MathJax adds rules to this element in place (it only emits CSS for characters actually used).
 */
function installMathJaxStyleSheet(library: any): void {
  const sheet: HTMLStyleElement = library.startup.output.styleSheet(library.startup.document);
  sheet.textContent = rewriteMathJaxFontUrls(sheet.textContent ?? '');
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
    mathJax = g.MathJax;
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
    // @ts-expect-error The component bundle has no typings; it is loaded for its effect on window.MathJax.
    await import('mathjax/es5/tex-chtml-full.js');
    await Promise.race([g.MathJax?.startup?.promise, failed]);
    if (!isLoadedMathJax(g.MathJax)) throw new Error('MathJax failed to start');
  } catch (error) {
    // Leave no half-configured global behind, so a retry starts clean.
    if (!isLoadedMathJax(g.MathJax)) g.MathJax = Object.keys(given).length > 0 ? given : undefined;
    throw error;
  }

  mathJax = g.MathJax;
  installMathJaxStyleSheet(mathJax);
});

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

function typesetMath(library: any, source: string, display: boolean): HTMLElement {
  try {
    return library.tex2chtml(source, { display }) as HTMLElement;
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
