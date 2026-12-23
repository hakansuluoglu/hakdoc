// Real-browser run of the editor layer: real key presses, IME composition, layout, a large note.
// happy-dom cannot measure or compose, so everything here checks what the unit tests cannot.
//
// The app shell does not exist in this branch, so the spec bundles the editor modules itself (the
// way globals.spec.ts does) and mounts the markdown-level edit component with a plain-object owner
// and a fake `app`, which is also how a plugin such as Kanban constructs it.
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://editor-layer.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const HakDocEditor: any;
declare const h: any;

let bundle: { js: string; css: string };

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: [
        "export { installGlobals } from './web/src/obsidian/base/globals/index';",
        "export { installCodeMirrorGlobal, loadLegacyMode } from './web/src/obsidian/editor/cm5-global';",
        "export { codemirrorModules } from './web/src/obsidian/editor/cm-modules';",
        "export { MarkdownEditor } from './web/src/obsidian/editor/edit/markdown-editor';",
        "export { createFakeApp, createFakeOwner, fakeFile } from './web/src/obsidian/editor/testing/fake-app';",
        "export { editorLivePreviewField, livePreviewState } from './web/src/obsidian/editor/state-fields';",
        "export { MarkdownRenderer, MarkdownPreviewRenderer } from './web/src/obsidian/markdown/renderer';",
        "export { MarkdownView } from './web/src/obsidian/editor/markdown-view';",
        "export { createFakeLeaf } from './web/src/obsidian/editor/testing/fake-views';",
        "export { EditorSuggestManager } from './web/src/obsidian/editor/editor-suggest-manager';",
        "export { MobileToolbar } from './web/src/obsidian/editor/mobile-toolbar';",
        "export { FoldManager } from './web/src/obsidian/editor/fold-manager';",
        "export { registerEditorCommands } from './web/src/obsidian/editor/commands';",
        "export { Platform } from './web/src/obsidian/base/platform';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'HakDocEditor',
    target: 'es2022',
    outdir: 'out',
    logLevel: 'silent',
    alias: { '@shared': path.join(root, 'shared') },
    define: { 'import.meta.env': '{}' },
    plugins: [
      {
        // The view base classes, the reading view and the suggestion popup belong to other owners and
        // are throwing skeletons in this branch; the editor is exercised against small stand-ins.
        name: 'other-owners',
        setup(pluginBuild) {
          const editorDir = path.join(root, 'web/src/obsidian/editor');
          const swap: Array<[RegExp, string]> = [
            [/\/workspace\/views$/, path.join(editorDir, 'testing/fake-views.ts')],
            [/\/markdown\/preview-view$/, path.join(editorDir, 'testing/fake-preview.ts')],
            [/\/ui\/suggest$/, path.join(editorDir, 'suggests/fake-popover.ts')],
          ];
          pluginBuild.onResolve({ filter: /(workspace\/views|markdown\/preview-view|ui\/suggest)$/ }, (args) => {
            if (!args.importer.startsWith(editorDir)) return undefined;
            const target = swap.find(([re]) => re.test(args.path));
            return target ? { path: target[1] } : undefined;
          });
        },
      },
    ],
  });
  const text = (ext: string): string => result.outputFiles.find((file) => file.path.endsWith(ext))?.text ?? '';
  bundle = { js: text('.js'), css: text('.css') };
});

// A little layout so the editor has a size; the real stylesheet belongs to another owner.
const CSS = `
html, body { margin: 0; height: 100%; }
body { font: 16px/1.5 -apple-system, system-ui, sans-serif; }
#host { position: absolute; inset: 0 0 40px 0; display: flex; flex-direction: column; }
#host > .markdown-source-view { flex: 1 1 0; min-height: 0; }
#host > .workspace-leaf-content { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.view-content { flex: 1 1 0; min-height: 0; position: relative; }
.view-content > .markdown-source-view, .view-content > .markdown-reading-view { position: absolute; inset: 0; overflow: auto; }
.mobile-toolbar { position: fixed; left: 0; right: 0; bottom: 0; height: 40px; display: flex; overflow-x: auto; background: #eee; }
.mobile-toolbar-options-list { display: flex; }
.mobile-toolbar-option { min-width: 44px; height: 40px; display: flex; align-items: center; justify-content: center; }
.suggestion-container { position: fixed; left: 0; top: 0; background: #fff; border: 1px solid #999; }
.cm-editor { height: 100%; }
.cm-content { padding: 8px 16px; }
`;

// Helpers that live in the page.
const HARNESS = `
window.h = {
  mount(config, text, file) {
    const E = HakDocEditor;
    const app = (h.app = E.createFakeApp(config || {}));
    window.app = app;
    const host = document.getElementById('host');
    host.replaceChildren();
    const owner = (h.owner = E.createFakeOwner(app, E.fakeFile(file || 'Note.md')));
    const editMode = (h.editMode = new E.MarkdownEditor(app, host, owner));
    owner.editMode = editMode;
    editMode.set(text == null ? '' : text, true);
    h.cm = editMode.cm;
    h.editor = editMode.editor;
    return true;
  },
  // A whole note tab: MarkdownView on a stand-in leaf, with the real suggest manager, toolbar and commands.
  async openView(config, files, path) {
    const E = HakDocEditor;
    const app = (h.app = E.createFakeApp(config || {}));
    window.app = app;
    for (const [name, text] of Object.entries(files)) app.vault.files.set(name, text);
    app.metadataCache.fileToLinktext = (file) => file.path.replace(/\.md$/, '').split('/').pop();
    app.workspace.editorSuggest = new E.EditorSuggestManager(app);
    app.mobileToolbar = new E.MobileToolbar(app);
    app.foldManager = new E.FoldManager(app);
    app.fileManager.renameFile = async () => {};
    E.registerEditorCommands(app);
    const leaf = (h.leaf = E.createFakeLeaf(app));
    const view = (h.view = new E.MarkdownView(leaf));
    leaf.view = view;
    app.workspace.getActiveViewOfType = () => view;
    const host = document.getElementById('host');
    host.replaceChildren(view.containerEl);
    view.load();
    await view.setState({ file: path }, { history: false });
    h.editMode = view.editMode;
    h.cm = view.editMode.cm;
    h.editor = view.editor;
    return true;
  },
  doc() { return h.cm.state.doc.toString(); },
  // Class order on a line element is not stable between renders, so it is reported sorted.
  lines() { return Array.from(h.cm.contentDOM.querySelectorAll('.cm-line')).map((el) => ({ cls: Array.from(el.classList).sort().join(' '), text: el.textContent })); },
  spans(selector) { return Array.from(h.cm.contentDOM.querySelectorAll(selector)).map((el) => ({ cls: el.className, text: el.textContent })); },
  events(name) { return h.app.workspace.triggered.filter((e) => e.name === name).length; },
  // Visible text of each line: what is left after hidden syntax was replaced.
  shown() { return Array.from(h.cm.contentDOM.querySelectorAll('.cm-line')).map((el) => el.textContent); },
  // The reading-view renderer belongs to another owner; this stand-in shows which Markdown a widget was given.
  fakeRenderer() {
    HakDocEditor.MarkdownRenderer.render = (app, markdown, el) => {
      const out = el.createDiv({ cls: 'fake-rendered' });
      if (/^\s*\|/.test(markdown)) out.createEl('table').createEl('tr').createEl('td', { text: markdown });
      else out.setText(markdown);
      return Promise.resolve();
    };
  },
};`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style><link rel="stylesheet" href="/editor.css"></head><body><div id="host"></div><script src="/editor.js"></script><script src="/harness.js"></script></body></html>`;

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() == 'error') errors.push(`console: ${message.text()}`);
  });
  await page.route(`${ORIGIN}/**`, async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/':
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE });
      case '/editor.js':
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle.js });
      case '/editor.css':
        return route.fulfill({ contentType: 'text/css', body: bundle.css });
      case '/harness.js':
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: HARNESS });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${ORIGIN}/`);
  if (!(await page.evaluate(() => typeof HakDocEditor == 'object'))) throw new Error(`the editor bundle did not load: ${errors.join('; ')}`);
  await page.evaluate(() => {
    HakDocEditor.installGlobals(window);
    HakDocEditor.installCodeMirrorGlobal(window);
  });
  return errors;
}

async function mount(page: Page, config: Record<string, unknown>, text: string, file?: string): Promise<void> {
  await page.evaluate(([c, t, f]) => h.mount(c, t, f), [config, text, file] as const);
}

async function focusEnd(page: Page): Promise<void> {
  await page.evaluate(() => {
    h.cm.focus();
    h.cm.dispatch({ selection: { anchor: h.cm.state.doc.length } });
  });
}

const SOURCE = { livePreview: false };

test.describe('one CodeMirror, legacy global', () => {
  test('window.CodeMirror carries the hypermd mode and the modes it is built from', async ({ page }) => {
    const errors = await open(page);
    const info = await page.evaluate(() => {
      const CM = (window as any).CodeMirror;
      return {
        version: CM.version,
        hypermd: CM.getMode({}, 'hypermd').name,
        inner: ['markdown', 'xml', 'yaml', 'stex'].map((name) => CM.getMode({}, name).name),
        modules: Object.keys(HakDocEditor.codemirrorModules).length,
        sameView: HakDocEditor.codemirrorModules['@codemirror/gutter'] === HakDocEditor.codemirrorModules['@codemirror/view'],
      };
    });
    expect(info.version.startsWith('5.')).toBe(true);
    expect(info.hypermd).toBe('hypermd');
    expect(info.inner).toEqual(['markdown', 'xml', 'yaml', 'stex']);
    expect(info.modules).toBe(24);
    expect(info.sameView).toBe(true);
    expect(errors).toEqual([]);
  });

  test('a legacy language mode loads on demand and the fence is re-highlighted', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, '```python\ndef f(): pass\n```\n');
    await expect.poll(() => page.evaluate(() => h.spans('.cm-hmd-codeblock.cm-keyword').map((s: any) => s.text))).toEqual(['def', 'pass']);
    expect(errors).toEqual([]);
  });
});

test.describe('source mode DOM', () => {
  test('skeleton, content attributes, line and token classes', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, '# Title #tag\n\n- [ ] task **bold** [[Link|shown]]\n> quote\n');
    const dom = await page.evaluate(() => {
      const view = document.querySelector('#host > .markdown-source-view')!;
      const content = h.cm.contentDOM as HTMLElement;
      const chain: string[] = [];
      for (let el: HTMLElement | null = content; el && el !== view; el = el.parentElement) chain.push(el.className.split(' ').filter((c) => !/^ͼ/.test(c) && c != 'mod-min-font-16').join('.'));
      return {
        view: view.className,
        chain,
        scrollerChildren: Array.from(h.cm.scrollDOM.children).map((el: any) => el.className.split(' ')[0] + (el.className.includes('cm-cursorLayer') ? ':cursor' : el.className.includes('cm-selectionLayer') ? ':selection' : '')),
        attrs: Object.fromEntries(['contenteditable', 'role', 'aria-multiline', 'spellcheck', 'autocorrect', 'autocapitalize', 'writingsuggestions', 'translate', 'data-language'].map((name) => [name, content.getAttribute(name)])),
        tabSize: content.style.tabSize,
        lines: h.lines(),
      };
    });
    expect(dom.view).toBe('markdown-source-view cm-s-obsidian mod-cm6 is-folding');
    expect(dom.chain).toEqual(['cm-content.cm-lineWrapping', 'cm-contentContainer', 'cm-sizer', 'cm-scroller', 'cm-editor']);
    expect(dom.scrollerChildren).toEqual(['cm-sizer', 'cm-layer:cursor', 'cm-layer:selection']);
    expect(dom.attrs).toEqual({
      contenteditable: 'true',
      role: 'textbox',
      'aria-multiline': 'true',
      spellcheck: 'true',
      autocorrect: 'on',
      autocapitalize: 'on',
      writingsuggestions: 'false',
      translate: 'no',
      'data-language': 'hypermd',
    });
    expect(dom.tabSize).toBe('4');
    const classes = dom.lines.map((line: any) => line.cls.replace(/\s*cm-active/, ''));
    expect(classes).toEqual([
      'HyperMD-header HyperMD-header-1 cm-line',
      'cm-line',
      'HyperMD-list-line HyperMD-list-line-1 HyperMD-task-line cm-line',
      'HyperMD-quote HyperMD-quote-1 cm-line',
      'cm-line',
    ]);
    const spans = await page.evaluate(() => ({
      header: h.spans('.cm-formatting-header')[0],
      tag: h.spans('.cm-hashtag-end')[0],
      strong: h.spans('.cm-strong:not(.cm-formatting)')[0],
      alias: h.spans('.cm-link-alias')[0],
      task: h.spans('.cm-formatting-task')[0],
      unspelled: Array.from(h.cm.contentDOM.querySelectorAll('[spellcheck="false"]')).map((el: any) => el.textContent),
    }));
    expect(spans.header).toEqual({ cls: 'cm-formatting cm-formatting-header cm-formatting-header-1 cm-header cm-header-1', text: '# ' });
    expect(spans.tag).toEqual({ cls: 'cm-hashtag cm-hashtag-end cm-header cm-header-1 cm-meta cm-tag-tag', text: 'tag' });
    expect(spans.strong).toEqual({ cls: 'cm-list-1 cm-strong', text: 'bold' });
    expect(spans.alias).toEqual({ cls: 'cm-hmd-internal-link cm-link-alias cm-list-1', text: 'shown' });
    expect(spans.task).toEqual({ cls: 'cm-formatting cm-formatting-task cm-meta', text: '[ ]' });
    // Tags, link brackets and link targets with an alias are not spell-checked.
    expect(spans.unspelled).toEqual(['#', 'tag', '[[', 'Link', ']]']);
    expect(errors).toEqual([]);
  });

  test('cm-active follows every cursor, and line numbers sit inside the content container', async ({ page }) => {
    const errors = await open(page);
    await mount(page, { ...SOURCE, showLineNumber: true }, 'one\ntwo\nthree\nfour');
    const result = await page.evaluate(() => {
      const S = HakDocEditor.codemirrorModules['@codemirror/state'];
      h.cm.dispatch({ selection: S.EditorSelection.create([S.EditorSelection.cursor(1), S.EditorSelection.cursor(9)]) });
      const container = h.cm.contentDOM.parentElement as HTMLElement;
      return {
        active: h.lines().filter((line: any) => line.cls.includes('cm-active')).map((line: any) => line.text),
        containerChildren: Array.from(container.children).map((el: any) => el.className.split(' ').slice(0, 2).join(' ')),
        activeNumbers: Array.from(container.querySelectorAll('.cm-lineNumbers .cm-gutterElement.cm-active')).map((el: any) => el.textContent),
        gutterBeforeContent: container.firstElementChild!.getBoundingClientRect().right <= h.cm.contentDOM.getBoundingClientRect().left + 1,
      };
    });
    expect(result.active).toEqual(['one', 'three']);
    expect(result.containerChildren).toEqual(['cm-gutters cm-gutters-before', 'cm-content cm-lineWrapping']);
    expect(result.activeNumbers).toEqual(['1', '3']);
    expect(result.gutterBeforeContent).toBe(true);
    // A click still lands on the character under the pointer with the gutter and wrappers in place.
    const box = await page.evaluate(() => {
      const rect = h.cm.coordsAtPos(10); // inside "three"
      return { x: rect.left + 1, y: (rect.top + rect.bottom) / 2 };
    });
    await page.mouse.click(box.x, box.y);
    expect(await page.evaluate(() => h.editor.getCursor())).toEqual({ line: 2, ch: 2 });
    // Turning the setting off and on again re-inserts the gutter in the same place.
    const toggled = await page.evaluate(() => {
      h.app.vault.setConfig('showLineNumber', false);
      const without = !!h.cm.dom.querySelector('.cm-gutters');
      h.app.vault.setConfig('showLineNumber', true);
      return { without, parent: h.cm.dom.querySelector('.cm-gutters')?.parentElement?.className };
    });
    expect(toggled).toEqual({ without: false, parent: 'cm-contentContainer' });
    expect(errors).toEqual([]);
  });
});

test.describe('typing', () => {
  test('fast typing loses no character and fires editor-change per update', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, '');
    await focusEnd(page);
    const text = 'The quick brown fox jumps over the lazy dog. Çığ öğüşü, ĞÜŞİÖÇ. 1234567890 ';
    const typed = text.repeat(6);
    await page.keyboard.type(typed, { delay: 0 });
    expect(await page.evaluate(() => h.doc())).toBe(typed);
    expect(await page.evaluate(() => h.events('editor-change'))).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });

  test('markdown typed key by key gets its classes and Enter continues a list', async ({ page }) => {
    const errors = await open(page);
    await mount(page, { ...SOURCE, autoPairBrackets: false, autoPairMarkdown: false }, '');
    await focusEnd(page);
    await page.keyboard.type('# Head');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    // Enter on an empty item removes its marker and ends the list.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('1. a');
    await page.keyboard.press('Enter');
    await page.keyboard.type('b');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- [x] done');
    await page.keyboard.press('Enter');
    await page.keyboard.type('next');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('> quote');
    await page.keyboard.press('Enter');
    await page.keyboard.type('more');
    expect(await page.evaluate(() => h.doc())).toBe('# Head\n- one\n- two\n1. a\n2. b\n- [x] done\n- [ ] next\n> quote\n> more');
    const classes = await page.evaluate(() => h.lines().map((line: any) => line.cls.replace(/\s*cm-active/, '')));
    expect(classes[0]).toBe('HyperMD-header HyperMD-header-1 cm-line');
    expect(classes[1]).toBe('HyperMD-list-line HyperMD-list-line-1 cm-line');
    expect(errors).toEqual([]);
  });

  test('Tab indents a list item, Shift-Tab outdents it, and Tab in prose inserts at the caret', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, '- a\n- b\nprose');
    await page.evaluate(() => {
      h.cm.focus();
      h.editor.setCursor({ line: 1, ch: 3 });
    });
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => h.doc())).toBe('- a\n\t- b\nprose');
    expect(await page.evaluate(() => h.lines()[1].cls)).toContain('HyperMD-list-line-2');
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => h.doc())).toBe('- a\n- b\nprose');
    await page.evaluate(() => h.editor.setCursor({ line: 2, ch: 2 }));
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => h.doc())).toBe('- a\n- b\npr\tose');
    expect(errors).toEqual([]);
  });

  test('brackets and markdown markers are paired when the settings are on', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, '');
    await focusEnd(page);
    await page.keyboard.type('(a');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type(' [b');
    expect(await page.evaluate(() => h.doc())).toBe('(a) [b]');
    expect(await page.evaluate(() => h.cm.state.languageDataAt('closeBrackets', 0)[0].brackets)).toEqual(['(', '[', '{', "'", '"', '*', '_', '`', '```']);
    await page.evaluate(() => h.app.vault.setConfig('autoPairBrackets', false));
    await page.evaluate(() => h.app.vault.setConfig('autoPairMarkdown', false));
    await page.keyboard.press('End');
    await page.keyboard.type(' (c');
    expect(await page.evaluate(() => h.doc())).toBe('(a) [b] (c');
    expect(errors).toEqual([]);
  });

  test('undo and redo with the keyboard', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, 'start');
    await focusEnd(page);
    await page.keyboard.type(' one');
    await page.waitForTimeout(600); // a new history event
    await page.keyboard.type(' two');
    const mod = process.platform == 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+z`);
    expect(await page.evaluate(() => h.doc())).toBe('start one');
    await page.keyboard.press(`${mod}+z`);
    expect(await page.evaluate(() => h.doc())).toBe('start');
    await page.keyboard.press(`${mod}+Shift+z`);
    expect(await page.evaluate(() => h.doc())).toBe('start one');
    expect(errors).toEqual([]);
  });
});

test.describe('IME composition', () => {
  test('a composed word arrives whole, in source mode and in Live Preview', async ({ page }) => {
    const errors = await open(page);
    for (const livePreview of [false, true]) {
      await mount(page, { livePreview }, '**bold** ');
      await focusEnd(page);
      const client = await page.context().newCDPSession(page);
      // An input method builds the text in steps and commits it at the end.
      for (const step of ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん']) {
        await client.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
      }
      expect(await page.evaluate(() => h.cm.composing)).toBe(true);
      await client.send('Input.insertText', { text: '日本' });
      await page.keyboard.type('語 ok');
      await expect.poll(() => page.evaluate(() => h.doc())).toBe('**bold** 日本語 ok');
      expect(await page.evaluate(() => h.cm.composing)).toBe(false);
      await client.detach();
    }
    expect(errors).toEqual([]);
  });
});

test.describe('large note', () => {
  test('a 5,000-line note renders only its viewport and stays responsive while typing', async ({ page }) => {
    const errors = await open(page);
    const lines: string[] = [];
    for (let i = 0; i < 5000; i++) {
      lines.push(i % 50 == 0 ? `## Section ${i / 50}` : i % 7 == 0 ? `- item ${i} with **bold** and [[Link ${i}]] #tag${i}` : `Paragraph ${i} with some *text* and a \`code\` span.`);
    }
    for (const livePreview of [false, true]) {
      const started = Date.now();
      await mount(page, { livePreview }, lines.join('\n'));
      const mountMs = Date.now() - started;
      const rendered = await page.evaluate(() => h.cm.contentDOM.querySelectorAll('.cm-line').length);
      expect(rendered).toBeLessThan(400);
      expect(mountMs).toBeLessThan(3000);
      // Type in the middle of the document and measure how long each key takes to be applied.
      await page.evaluate(() => {
        h.cm.focus();
        const line = h.cm.state.doc.line(2500);
        h.cm.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      });
      await page.waitForTimeout(100);
      const perKey = await page.evaluate(async () => {
        const times: number[] = [];
        for (let i = 0; i < 40; i++) {
          const t0 = performance.now();
          h.cm.dispatch(h.cm.state.replaceSelection('x'), { userEvent: 'input.type' });
          // Force layout the way a real key press is followed by a paint.
          h.cm.contentDOM.getBoundingClientRect();
          times.push(performance.now() - t0);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        times.sort((a, b) => a - b);
        return { median: times[20], worst: times[39] };
      });
      expect(perKey.median).toBeLessThan(16);
      expect(perKey.worst).toBeLessThan(100);
      await page.keyboard.type(' typed for real');
      expect(await page.evaluate(() => h.cm.state.doc.line(2500).text.endsWith(' typed for real'))).toBe(true);
      // Jumping to the end highlights that part too.
      await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.cm.state.doc.length }, scrollIntoView: true }));
      await expect.poll(() => page.evaluate(() => h.cm.contentDOM.querySelectorAll('.cm-line span[class*="cm-"]').length)).toBeGreaterThan(5);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('undo history per file', () => {
  test('switching files keeps each file its own history', async ({ page }) => {
    const errors = await open(page);
    await mount(page, SOURCE, 'file A', 'A.md');
    await focusEnd(page);
    await page.keyboard.type(' edited');
    const mod = process.platform == 'darwin' ? 'Meta' : 'Control';
    // The same tab loads another file: the component keeps the history of the file it leaves.
    await page.evaluate(() => {
      h.editMode.saveHistory();
      h.owner.file = HakDocEditor.fakeFile('B.md');
      h.editMode.set('file B', true);
      h.cm.focus();
    });
    await page.keyboard.press(`${mod}+z`);
    expect(await page.evaluate(() => h.doc())).toBe('file B');
    await page.keyboard.type('!');
    await page.evaluate(() => {
      h.editMode.saveHistory();
      h.owner.file = HakDocEditor.fakeFile('A.md');
      h.editMode.set('file A edited', true);
      h.cm.focus();
    });
    await page.keyboard.press(`${mod}+z`);
    expect(await page.evaluate(() => h.doc())).toBe('file A');
    expect(errors).toEqual([]);
  });
});

test.describe('Live Preview', () => {
  const DOC = ['**bold** and *em* with [[Note|alias]] and `code` \\* here', '# Heading', '- item', '- [ ] task', '> quote', 'see [site](https://example.org/x) and [[Missing]]', '', '---', '', 'end'].join('\n');

  test('hides syntax without focus and reveals only what the caret touches', async ({ page }) => {
    const errors = await open(page);
    await mount(page, { livePreview: true }, DOC);
    await page.evaluate(() => {
      h.app.vault.files.set('Note.md', '');
      h.editMode.updateOptions();
    });
    expect(await page.evaluate(() => document.querySelector('#host > .markdown-source-view')!.classList.contains('is-live-preview'))).toBe(true);
    // Nothing is revealed while the editor has no focus.
    expect((await page.evaluate(() => h.shown())).slice(0, 6)).toEqual(['bold and em with alias and code * here', 'Heading', '- item', ' task', '> quote', 'see site and Missing']);
    const dom = await page.evaluate(() => ({
      bullet: h.spans('.list-bullet'),
      checkbox: Array.from(h.cm.contentDOM.querySelectorAll('label.task-list-label[contenteditable="false"] > input.task-list-item-checkbox[type="checkbox"]')).map((el: any) => ({ task: el.dataset.task, checked: el.checked })),
      taskLine: h.cm.contentDOM.querySelector('.HyperMD-task-line')!.getAttribute('data-task'),
      quote: h.spans('.cm-transparent'),
      links: Array.from(h.cm.contentDOM.querySelectorAll('.cm-underline')).map((el: any) => ({ text: el.textContent, parent: el.parentElement.className, unresolved: !!el.closest('.is-unresolved'), tabindex: el.getAttribute('tabindex'), draggable: el.getAttribute('draggable') })),
      external: h.cm.contentDOM.querySelectorAll('span.external-link.cm-url').length,
      hr: !!h.cm.contentDOM.querySelector('.cm-line.hr > hr, .cm-line.hr hr'),
      strongKept: h.spans('.cm-strong').map((s: any) => s.text).join(''),
    }));
    expect(dom.bullet).toEqual([{ cls: 'list-bullet', text: '-' }]);
    expect(dom.checkbox).toEqual([{ task: ' ', checked: false }]);
    expect(dom.taskLine).toBe(' ');
    expect(dom.quote.map((q: any) => q.text)).toEqual(['> ']);
    expect(dom.links.map((l: any) => [l.text, l.unresolved])).toEqual([['alias', false], ['site', false], ['Missing', true]]);
    expect(dom.links[0].tabindex).toBe('-1');
    expect(dom.links[0].draggable).toBe('true');
    expect(dom.links[0].parent).toContain('cm-hmd-internal-link');
    expect(dom.external).toBe(1);
    expect(dom.hr).toBe(true);
    expect(dom.strongKept).toBe('bold');

    // A caret inside the bold run reveals that run only.
    await page.evaluate(() => {
      h.cm.focus();
      h.cm.dispatch({ selection: { anchor: 4 } });
    });
    // (The backslash of an escape follows the whole line, so it shows as well.)
    await expect.poll(() => page.evaluate(() => h.shown()[0])).toBe('**bold** and em with alias and code \\* here');
    // A caret next to the link reveals the link; the bold run hides again.
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.doc().indexOf('[[Note') } }));
    await expect.poll(() => page.evaluate(() => h.shown()[0])).toBe('bold and em with [[Note|alias]] and code \\* here');
    // The heading marker follows the whole line.
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.doc().indexOf('Heading') + 3 } }));
    await expect.poll(() => page.evaluate(() => h.shown().slice(0, 2))).toEqual(['bold and em with alias and code * here', '# Heading']);
    // The task marker is revealed by a caret in the marker, not by one in the text.
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.doc().indexOf('task') + 2 } }));
    await expect.poll(() => page.evaluate(() => h.shown()[3])).toBe(' task');
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.doc().indexOf('- [ ]') + 1 } }));
    await expect.poll(() => page.evaluate(() => h.shown()[3])).toBe('- [ ] task');
    // Without focus everything hides again.
    await page.evaluate(() => h.cm.contentDOM.blur());
    await expect.poll(() => page.evaluate(() => h.shown()[3])).toBe(' task');
    expect(errors).toEqual([]);
  });

  test('a click toggles a task and a click on a link follows it', async ({ page }) => {
    const errors = await open(page);
    await mount(page, { livePreview: true }, DOC);
    await page.locator('input.task-list-item-checkbox').click();
    expect(await page.evaluate(() => h.doc().includes('- [x] task'))).toBe(true);
    await expect.poll(() => page.evaluate(() => (h.cm.contentDOM.querySelector('input.task-list-item-checkbox') as any)?.checked)).toBe(true);
    await page.locator('.cm-underline', { hasText: 'alias' }).click();
    expect(await page.evaluate(() => h.app.workspace.opened)).toEqual([{ linktext: 'Note', sourcePath: 'Note.md', newLeaf: false }]);
    // The click did not move the caret into the link.
    expect(await page.evaluate(() => h.shown()[0])).toBe('bold and em with alias and code * here');
    expect(errors).toEqual([]);
  });

  test('typing markdown in Live Preview keeps every character and hides finished syntax elsewhere', async ({ page }) => {
    const errors = await open(page);
    await mount(page, { livePreview: true, autoPairMarkdown: false, autoPairBrackets: false }, '');
    await focusEnd(page);
    await page.keyboard.type('Some **bold** text and a [[Link]] here');
    await page.keyboard.press('Enter');
    await page.keyboard.type('## Next *one*');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- [ ] todo');
    expect(await page.evaluate(() => h.doc())).toBe('Some **bold** text and a [[Link]] here\n## Next *one*\n- [ ] todo');
    // The caret is after the task text, so the marker shows as a checkbox already.
    await expect.poll(() => page.evaluate(() => h.shown())).toEqual(['Some bold text and a Link here', 'Next one', ' todo']);
    expect(errors).toEqual([]);
  });

  test('block widgets replace their lines until the caret enters them', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      h.fakeRenderer();
      HakDocEditor.MarkdownPreviewRenderer.codeBlockPostProcessors = { probe: () => {} };
    });
    const doc = ['intro', '', '> [!note] Title', '> body', '', '| a | b |', '| - | - |', '| 1 | 2 |', '', '```probe', 'payload', '```', '', '```js', 'let a;', '```', '', '<div class="x">', 'html <b>bold</b><script>window.hacked = 1</script>', '</div>', '', 'tail'].join('\n');
    await mount(page, { livePreview: true }, doc);
    const widgets = await page.evaluate(() => {
      const content = h.cm.contentDOM as HTMLElement;
      return {
        children: Array.from(content.children).map((el: any) => (el.classList.contains('cm-line') ? 'line:' + el.textContent : el.className)),
        callout: content.querySelector('.cm-embed-block.cm-callout > .markdown-rendered.show-indentation-guide > .fake-rendered')?.textContent,
        calloutAttrs: [content.querySelector('.cm-callout')?.getAttribute('contenteditable'), content.querySelector('.cm-callout')?.getAttribute('tabindex')],
        table: content.querySelector('.cm-embed-block.cm-table-widget.markdown-rendered > .table-wrapper table.table-editor')?.textContent,
        code: content.querySelector('.cm-preview-code-block.cm-embed-block.markdown-rendered.cm-lang-probe .fake-rendered')?.textContent,
        edit: content.querySelectorAll('.embed-actions > .embed-action.edit-block-button[aria-label="Edit this block"]').length,
        flair: Array.from(content.querySelectorAll('span.code-block-flair[aria-label="Copy"]')).map((el: any) => el.textContent),
        html: content.querySelector('.cm-html-embed.cm-embed-block b')?.textContent,
        script: content.querySelectorAll('script').length,
        hacked: (window as any).hacked,
      };
    });
    expect(widgets.callout).toBe('> [!note] Title\n> body');
    expect(widgets.calloutAttrs).toEqual(['false', '-1']);
    expect(widgets.table).toBe('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(widgets.code).toBe('```probe\npayload\n```');
    expect(widgets.edit).toBe(4);
    expect(widgets.flair).toEqual(['js']);
    expect(widgets.html).toBe('bold');
    expect(widgets.script).toBe(0);
    expect(widgets.hacked).toBeUndefined();
    // The plain code block keeps its lines, with the fence text hidden.
    expect(widgets.children.filter((c: string) => c.startsWith('line:'))).toEqual(['line:intro', 'line:', 'line:', 'line:', 'line:', 'line:js', 'line:let a;', 'line:', 'line:', 'line:', 'line:tail']);

    // Clicking the callout puts the caret into its source, which shows the source lines.
    await page.locator('.cm-callout .fake-rendered').click();
    await expect.poll(() => page.evaluate(() => h.shown().filter((t: string) => t.startsWith('>')))).toEqual(['> [!note] Title', '> body']);
    expect(await page.evaluate(() => !!h.cm.contentDOM.querySelector('.cm-callout'))).toBe(false);
    // Moving away renders it again.
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: 0 } }));
    await expect.poll(() => page.evaluate(() => !!h.cm.contentDOM.querySelector('.cm-callout'))).toBe(true);
    // The edit button does the same from the keyboard-reachable control.
    await page.locator('.cm-table-widget .edit-block-button').click();
    await expect.poll(() => page.evaluate(() => h.shown().filter((t: string) => t.startsWith('|')).length)).toBe(3);
    // A caret inside the plain code block reveals its fences.
    await page.evaluate(() => h.cm.dispatch({ selection: { anchor: h.doc().indexOf('let a;') + 1 } }));
    await expect.poll(() => page.evaluate(() => h.shown().includes('```js'))).toBe(true);
    expect(errors).toEqual([]);
  });

  test('selection and scroll position survive switching between source mode and Live Preview', async ({ page }) => {
    const errors = await open(page);
    const lines = Array.from({ length: 400 }, (_, i) => (i % 10 == 0 ? `## Heading ${i}` : `Line ${i} with **bold** and [[Link ${i}]]`));
    await mount(page, { livePreview: true }, lines.join('\n'));
    await page.evaluate(() => {
      h.cm.focus();
      const from = h.cm.state.doc.line(200).from + 5, to = h.cm.state.doc.line(203).from + 9;
      h.cm.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    });
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => ({ selection: h.editor.listSelections(), top: h.cm.scrollDOM.scrollTop, firstVisible: h.editMode.getScroll() }));
    expect(before.top).toBeGreaterThan(1000);
    for (const expectSource of [true, false]) {
      await page.evaluate(() => h.editMode.toggleSource());
      await page.waitForTimeout(150);
      const after = await page.evaluate(() => ({ selection: h.editor.listSelections(), top: h.cm.scrollDOM.scrollTop, source: h.editMode.sourceMode, focused: h.cm.hasFocus }));
      expect(after.source).toBe(expectSource);
      expect(after.selection).toEqual(before.selection);
      expect(after.focused).toBe(true);
      // Hidden syntax changes how lines wrap, so the pixel offset may move a little; the place does not.
      expect(Math.abs(after.top - before.top)).toBeLessThan(150);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('MarkdownView', () => {
  const NOTE = ['---', 'title: Garden', 'done: false', '---', '# Plan', '', ...Array.from({ length: 300 }, (_, i) => `Line ${i} of the plan with **bold** text`)].join('\n');

  async function openView(page: Page, config: Record<string, unknown>, files: Record<string, string>, file: string): Promise<void> {
    await page.evaluate(([c, f, p]) => h.openView(c, f, p), [config, files, file] as const);
  }

  test('edits the frontmatter through the properties block in Live Preview and as text in source mode', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': NOTE }, 'Garden.md');
    const lp = await page.evaluate(() => ({
      mode: h.view.containerEl.getAttribute('data-mode'),
      classes: h.editMode.editorEl.className,
      firstLines: h.shown().slice(0, 2),
      keys: Array.from(h.view.containerEl.querySelectorAll('.cm-sizer > .metadata-container .metadata-property')).map((el: any) => el.dataset.propertyKey),
      title: h.view.containerEl.querySelector('.cm-sizer > .inline-title')?.textContent,
      order: Array.from(h.editMode.sizerEl.children).map((el: any) => el.className.split(' ')[0]),
    }));
    expect(lp.mode).toBe('source');
    expect(lp.classes.split(' ').sort()).toEqual(['cm-s-obsidian', 'is-folding', 'is-live-preview', 'is-readable-line-width', 'markdown-source-view', 'mod-cm6', 'show-properties']);
    // The frontmatter lines are replaced; the document starts with the heading.
    expect(lp.firstLines).toEqual(['Plan', '']);
    expect(lp.keys).toEqual(['title', 'done']);
    expect(lp.title).toBe('Garden');
    expect(lp.order).toEqual(['inline-title', 'metadata-container', 'cm-contentContainer', 'embedded-backlinks']);
    // Editing a property rewrites the frontmatter text.
    const value = page.locator('.metadata-property[data-property-key="title"] .metadata-input-longtext');
    await value.click();
    await page.keyboard.press(process.platform == 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.type('Orchard');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => h.doc().split('\n').slice(0, 4))).toEqual(['---', 'title: Orchard', 'done: false', '---']);
    // Plain source mode shows the YAML and hides the block.
    await page.evaluate(() => h.view.setState({ ...h.view.getState(), source: true }, { history: false }));
    await expect.poll(() => page.evaluate(() => h.shown().slice(0, 2))).toEqual(['---', 'title: Orchard']);
    expect(await page.evaluate(() => getComputedStyle(h.view.metadataEditor.containerEl).display)).toBe('none');
    expect(errors).toEqual([]);
  });

  test('typing is saved when the editor loses focus, and selection and scroll survive the reading view', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': NOTE }, 'Garden.md');
    await page.evaluate(() => {
      h.cm.focus();
      const from = h.cm.state.doc.line(150).from + 3;
      h.cm.dispatch({ selection: { anchor: from }, scrollIntoView: true });
    });
    await page.keyboard.type('typed ');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => ({ selection: h.editor.listSelections(), top: h.cm.scrollDOM.scrollTop, saved: h.app.vault.files.get('Garden.md').includes('typed ') }));
    expect(before.saved).toBe(false);
    expect(before.top).toBeGreaterThan(500);
    // To the reading view and back, the way the header button does it.
    await page.locator('.view-actions .view-action').first().click();
    await expect.poll(() => page.evaluate(() => h.view.getMode())).toBe('preview');
    const preview = await page.evaluate(() => ({
      saved: h.app.vault.files.get('Garden.md').includes('typed '),
      mode: h.view.containerEl.getAttribute('data-mode'),
      editorHidden: h.editMode.editorEl.style.display,
      text: h.view.previewMode.text.includes('typed '),
      scroll: h.view.previewMode.scroll,
      editor: h.view.editor === h.editor,
    }));
    expect(preview).toMatchObject({ saved: true, mode: 'preview', editorHidden: 'none', text: true, editor: true });
    expect(preview.scroll).toBeGreaterThan(100);
    await page.locator('.view-actions .view-action').first().click();
    await expect.poll(() => page.evaluate(() => h.view.getMode())).toBe('source');
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({ selection: h.editor.listSelections(), top: h.cm.scrollDOM.scrollTop }));
    expect(after.selection).toEqual(before.selection);
    expect(Math.abs(after.top - before.top)).toBeLessThan(60);
    // Focus leaving the editor writes the file.
    await page.evaluate(() => h.cm.focus());
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('again ');
    await page.evaluate(() => h.cm.contentDOM.blur());
    await expect.poll(() => page.evaluate(() => h.app.vault.files.get('Garden.md').includes('again '))).toBe(true);
    expect(errors).toEqual([]);
  });

  test('typing [[ opens the link suggester and choosing writes the link', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': 'start ', 'Seeds/Tomato.md': '# Tomato', 'Soil.md': '' }, 'Garden.md');
    await focusEnd(page);
    await page.keyboard.type('[[Tom');
    await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('.suggestion-container .suggestion-item .suggestion-title')).map((el) => el.textContent))).toEqual(['Tomato']);
    const info = await page.evaluate(() => {
      const manager = h.app.workspace.editorSuggest;
      return { builtins: manager.suggests.length, current: manager.currentSuggest === manager.suggests[0], context: manager.currentSuggest.context.query };
    });
    expect(info).toEqual({ builtins: 4, current: true, context: 'Tom' });
    // The popup's own keys belong to the popup class of another owner; choose through the suggester.
    await page.evaluate(() => {
      const suggest = h.app.workspace.editorSuggest.currentSuggest;
      suggest.selectSuggestion(suggest.suggestions.values[0], new MouseEvent('click'));
    });
    expect(await page.evaluate(() => h.doc())).toBe('start [[Tomato]]');
    await page.keyboard.type(' #to');
    await page.waitForTimeout(120);
    await page.evaluate(() => h.cm.contentDOM.blur());
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('.suggestion-container').length)).toBe(0);
    expect(errors).toEqual([]);
  });

  test('the formatting toolbar follows editor focus and its buttons keep the keyboard up', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': 'make this bold' }, 'Garden.md');
    expect(await page.evaluate(() => !!document.querySelector('.mobile-toolbar'))).toBe(false);
    await page.evaluate(() => {
      h.cm.focus();
      h.cm.dispatch({ selection: { anchor: 5, head: 9 } });
    });
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('mod-toolbar-open') && !!document.querySelector('.mobile-toolbar .mobile-toolbar-option'))).toBe(true);
    const button = page.locator('.mobile-toolbar-option[data-command-id="editor:toggle-bold"]');
    await expect(button).toHaveAttribute('role', 'button');
    await expect(button).toHaveAttribute('aria-label', /.+/);
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    // A real pointer press on the button: the editor must keep focus and its selection.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await page.evaluate(() => h.doc())).toBe('make **this** bold');
    expect(await page.evaluate(() => h.cm.hasFocus)).toBe(true);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => h.cm.contentDOM.blur());
    await expect.poll(() => page.evaluate(() => !!document.querySelector('.mobile-toolbar'))).toBe(false);
    expect(await page.evaluate(() => document.body.classList.contains('mod-toolbar-open'))).toBe(false);
    expect(errors).toEqual([]);
  });

  test('on the phone profile the editable text is at least 16px, so iOS does not zoom on focus', async ({ page }) => {
    const errors = await open(page);
    await page.addStyleTag({ content: 'body { font-size: 13px; }' });
    await openView(page, {}, { 'Garden.md': 'small text' }, 'Garden.md');
    const info = await page.evaluate(() => ({ phone: HakDocEditor.Platform.isPhone, size: parseFloat(getComputedStyle(h.cm.contentDOM).fontSize) }));
    if (info.phone) expect(info.size).toBeGreaterThanOrEqual(16);
    else expect(info.size).toBe(13);
    expect(errors).toEqual([]);
  });
});

test.describe('ordinary typing paths', () => {
  async function openView(page: Page, config: Record<string, unknown>, files: Record<string, string>, file: string): Promise<void> {
    await page.evaluate(([c, f, p]) => h.openView(c, f, p), [config, files, file] as const);
  }

  test('Enter and the arrow keys work again once a suggestion popup found nothing', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': 'one\ntwo', 'Seeds.md': '' }, 'Garden.md');
    await focusEnd(page);
    // No tag starts with zzz: the tag suggester claims the position but shows nothing.
    await page.keyboard.type(' #zzz');
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.querySelectorAll('.suggestion-container').length)).toBe(0);
    await page.keyboard.press('Enter');
    await page.keyboard.type('next');
    expect(await page.evaluate(() => h.doc())).toBe('one\ntwo #zzz\nnext');
    // The same after a link query without a match: ArrowUp moves the caret.
    await page.keyboard.type(' [[Nope');
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowUp');
    expect(await page.evaluate(() => h.editor.getCursor().line)).toBe(1);
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => h.editor.getCursor().line)).toBe(2);
    // While a popup is open the editor leaves these keys to it.
    await page.keyboard.press('End');
    await page.keyboard.type(' [[See');
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('.suggestion-container .suggestion-item').length)).toBe(1);
    const before = await page.evaluate(() => h.doc());
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => h.doc())).toBe(before);
    expect(errors).toEqual([]);
  });

  test('the caret never enters frontmatter that is hidden behind the properties block', async ({ page }) => {
    const errors = await open(page);
    const note = '---\ntitle: Garden\n---\nFirst line\nSecond line';
    await openView(page, {}, { 'Garden.md': note }, 'Garden.md');
    // Focus without placing the caret, as a tap on the tab would: typing lands in the body.
    await page.evaluate(() => h.cm.focus());
    await page.keyboard.type('A');
    expect(await page.evaluate(() => h.doc())).toBe('---\ntitle: Garden\n---\nAFirst line\nSecond line');
    // Moving up from the first body line, to the document start, or deleting backwards stays out of it.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.type('B');
    await page.keyboard.press(process.platform == 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
    await page.keyboard.type('C');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    // On iOS the editor holds a Backspace for a moment to see what the browser does with it; a
    // letter typed inside that moment is taken for the key's own effect. No finger is that fast.
    await page.waitForTimeout(150);
    await page.keyboard.type('D');
    const doc = await page.evaluate(() => h.doc());
    expect(doc.startsWith('---\ntitle: Garden\n---\n')).toBe(true);
    expect(doc.split('\n').slice(3)).toEqual([expect.stringMatching(/^[A-D]+First line$/), 'Second line']);
    expect(doc.split('\n')[3]).toContain('D');
    // Select all + typing replaces the body, not the properties.
    await page.keyboard.press(process.platform == 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.type('new body');
    expect(await page.evaluate(() => h.doc())).toBe('---\ntitle: Garden\n---\nnew body');
    expect(await page.evaluate(() => Object.keys(h.view.metadataEditor.properties))).toEqual(['title']);
    // A note that is only frontmatter: typing starts the body on its own line.
    await openView(page, {}, { 'Only.md': '---\na: 1\n---' }, 'Only.md');
    await page.evaluate(() => h.cm.focus());
    await page.keyboard.type('body');
    expect(await page.evaluate(() => h.doc())).toBe('---\na: 1\n---\nbody');
    // In plain source mode the frontmatter is ordinary text again.
    await page.evaluate(() => h.view.setState({ ...h.view.getState(), source: true }, { history: false }));
    await page.keyboard.press(process.platform == 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
    await page.keyboard.type('x');
    expect(await page.evaluate(() => h.doc())).toBe('x---\na: 1\n---\nbody');
    // Back in Live Preview the text is no longer frontmatter, so nothing is hidden or guarded.
    expect(errors).toEqual([]);
  });

  test('default auto-pairing leaves no stray marker after a bullet, a rule or a lone asterisk', async ({ page }) => {
    const errors = await open(page);
    await openView(page, {}, { 'Garden.md': '' }, 'Garden.md');
    await page.evaluate(() => h.cm.focus());
    await page.keyboard.type('* item');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('a * b and 2 _ 3');
    await page.keyboard.press('Enter');
    await page.keyboard.type('**bold** and *em* and _em_ and `code` (x) [y]');
    // (The second Enter, on the empty item, removes its marker and ends the list.)
    expect(await page.evaluate(() => h.doc())).toBe('* item\na * b and 2 _ 3\n**bold** and *em* and _em_ and `code` (x) [y]');
    expect(errors).toEqual([]);
  });
});
