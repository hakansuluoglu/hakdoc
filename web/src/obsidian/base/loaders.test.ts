// MathJax cannot start under happy-dom (it does not recognise the document), so its tests live in
// loaders.mathjax.test.ts, which runs under jsdom. Prism, Mermaid and PDF.js are the real libraries here.
import { describe, expect, it } from 'vitest';
import { loadMathJax, loadMermaid, loadPdfJs, loadPixi, loadPrism, loadPrismLanguage } from './loaders';

const g = window as unknown as Record<string, any>;

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('loadPrism', () => {
  it('sets Prism.manual before the library loads and publishes the library as window.Prism', async () => {
    expect(g.Prism).toBeUndefined();
    const pending = loadPrism();
    // Synchronously, before the import resolves.
    expect(g.Prism).toEqual({ manual: true });
    const prism = await pending;
    expect(g.Prism).toBe(prism);
    expect(prism.manual).toBe(true);
    expect(typeof prism.highlight).toBe('function');
    for (const id of ['markup', 'css', 'clike', 'javascript']) expect(typeof prism.languages[id], id).toBe('object');
  });

  it('is idempotent', async () => {
    const first = loadPrism();
    expect(loadPrism()).toBe(first);
    expect(await loadPrism()).toBe(await first);
  });

  it('highlights with the returned object', async () => {
    const prism = await loadPrism();
    expect(prism.highlight('const a = 1;', prism.languages.javascript, 'javascript')).toContain('<span class="token keyword">const</span>');
  });
});

describe('loadPrismLanguage', () => {
  it('loads a grammar on demand', async () => {
    const prism = await loadPrism();
    expect(prism.languages.python).toBeUndefined();
    expect(await loadPrismLanguage('python')).toBe(true);
    expect(prism.highlight('def f(): pass', prism.languages.python, 'python')).toContain('<span class="token keyword">def</span>');
  });

  it('resolves aliases and ignores case and padding', async () => {
    const prism = await loadPrism();
    expect(await loadPrismLanguage('  SH ')).toBe(true);
    expect(typeof prism.languages.bash).toBe('object');
    expect(prism.languages.sh).toBe(prism.languages.bash);
    expect(await loadPrismLanguage('js')).toBe(true);
  });

  it('loads the grammars a language requires first', async () => {
    const prism = await loadPrism();
    expect(prism.languages.typescript).toBeUndefined();
    // tsx requires jsx and typescript.
    expect(await loadPrismLanguage('tsx')).toBe(true);
    for (const id of ['jsx', 'typescript', 'tsx']) expect(typeof prism.languages[id], id).toBe('object');
  });

  it('resolves false for unknown or empty languages, and for the helper names on Prism.languages', async () => {
    expect(await loadPrismLanguage('no-such-language')).toBe(false);
    expect(await loadPrismLanguage('')).toBe(false);
    expect(await loadPrismLanguage('extend')).toBe(false);
    expect(await loadPrismLanguage('insertBefore')).toBe(false);
    expect(await loadPrismLanguage('../prism')).toBe(false);
  });

  it('shares one load between concurrent callers', async () => {
    const [a, b] = await Promise.all([loadPrismLanguage('rust'), loadPrismLanguage('rust')]);
    expect(a).toBe(true);
    expect(b).toBe(true);
  });
});

describe('loadMermaid', () => {
  it('resolves with the API object and publishes it as window.mermaid', async () => {
    document.body.classList.remove('theme-dark');
    document.body.classList.add('theme-light');
    const mermaid = await loadMermaid();
    expect(g.mermaid).toBe(mermaid);
    expect(await loadMermaid()).toBe(mermaid);
    for (const name of ['initialize', 'render', 'parse']) expect(typeof mermaid[name], name).toBe('function');
    for (const name of ['getConfig', 'setConfig', 'render']) expect(typeof mermaid.mermaidAPI[name], name).toBe('function');
  });

  it('starts with a neutral config whose theme follows the body class', async () => {
    const mermaid = await loadMermaid();
    expect(mermaid.mermaidAPI.getConfig()).toMatchObject({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });

    document.body.classList.replace('theme-light', 'theme-dark');
    await nextTask();
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('dark');

    document.body.classList.replace('theme-dark', 'theme-light');
    await nextTask();
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('default');
  });

  it('renders a diagram to { svg, diagramType }', async () => {
    const mermaid = await loadMermaid();
    const result = await mermaid.render('hakdoc-test-1', 'graph TD; A-->B;');
    expect(result.svg).toMatch(/^<svg[\s>]/);
    expect(result.svg).toContain('id="hakdoc-test-1"');
    expect(typeof result.diagramType).toBe('string');
  });

  it('parses, resolving false for invalid text when errors are suppressed', async () => {
    const mermaid = await loadMermaid();
    expect(await mermaid.parse('graph TD; A-->B;')).toMatchObject({ diagramType: expect.any(String) });
    expect(await mermaid.parse('this is not a diagram', { suppressErrors: true })).toBe(false);
    await expect(mermaid.parse('this is not a diagram')).rejects.toBeDefined();
  });

  it('mermaidAPI.render resolves with the result and also feeds the legacy callback', async () => {
    const mermaid = await loadMermaid();
    const seen: string[] = [];
    const result = await mermaid.mermaidAPI.render('hakdoc-test-2', 'graph LR; X-->Y;', (svg: string) => seen.push(svg));
    expect(result.svg).toContain('id="hakdoc-test-2"');
    expect(seen).toEqual([result.svg]);
    expect((await mermaid.mermaidAPI.render('hakdoc-test-3', 'graph LR; X-->Y;')).svg).toContain('<svg');
  });

  it('stops following the body theme once a caller chooses one, and resumes when the choice is dropped', async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({ startOnLoad: false, theme: 'forest' });
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('forest');
    document.body.classList.replace('theme-light', 'theme-dark');
    await nextTask();
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('forest');

    mermaid.mermaidAPI.setConfig({ fontFamily: 'serif' });
    expect(mermaid.mermaidAPI.getConfig()).toMatchObject({ theme: 'forest', fontFamily: 'serif', startOnLoad: false });

    mermaid.initialize({ startOnLoad: false });
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('dark');
    document.body.classList.replace('theme-dark', 'theme-light');
    await nextTask();
    expect(mermaid.mermaidAPI.getConfig().theme).toBe('default');
  });

  it('applies the theme to what it draws', async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({ startOnLoad: false });
    const light = (await mermaid.render('hakdoc-theme-light', 'graph TD; A-->B;')).svg;
    document.body.classList.replace('theme-light', 'theme-dark');
    await nextTask();
    const dark = (await mermaid.render('hakdoc-theme-dark', 'graph TD; A-->B;')).svg;
    document.body.classList.replace('theme-dark', 'theme-light');
    await nextTask();
    expect(dark.replaceAll('hakdoc-theme-dark', 'x')).not.toBe(light.replaceAll('hakdoc-theme-light', 'x'));
  });
});

describe('loadPdfJs', () => {
  it('resolves with PDF.js, sets the worker source and publishes a locked window.pdfjsLib', async () => {
    const pdfjs = await loadPdfJs();
    expect(typeof pdfjs.getDocument).toBe('function');
    expect(typeof pdfjs.version).toBe('string');
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toMatch(/pdf\.worker.*\.mjs/);
    expect(g.pdfjsLib).toBe(pdfjs);
    expect(await loadPdfJs()).toBe(pdfjs);
    // Assignments are ignored once it is loaded.
    g.pdfjsLib = { replaced: true };
    expect(g.pdfjsLib).toBe(pdfjs);
  });
});

describe('loadPixi', () => {
  it('returns a rejected promise with a clear message instead of throwing', async () => {
    let promise: Promise<unknown> | undefined;
    expect(() => {
      promise = loadPixi();
    }).not.toThrow();
    await expect(promise).rejects.toThrow(/PixiJS is not available/);
  });
});

describe('loadMathJax under a DOM MathJax cannot use', () => {
  it('settles instead of hanging, so a caller awaiting it is never stuck', async () => {
    // Under happy-dom MathJax refuses the document. Whether a future happy-dom changes that or
    // not, the promise must settle; left alone, MathJax would only log and never resolve.
    const outcome = await Promise.race([
      loadMathJax().then(
        () => 'resolved',
        (error: unknown) => `rejected: ${(error as Error).message}`,
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 8000)),
    ]);
    expect(outcome).not.toBe('hung');
    if (outcome !== 'resolved') expect(outcome).toMatch(/^rejected: MathJax failed to start/);
  }, 15_000);
});
