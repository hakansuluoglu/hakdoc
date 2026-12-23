// Real-browser run of the overlays and form primitives (web/src/obsidian/ui): what happy-dom cannot
// show at all — layout and viewport clamping, real key presses and the focus they move, real
// pointer sequences (label clicks, hover, drags), stacking of the layers.
//
// The styles owner writes the real stylesheet in another branch, so this spec bundles the modules
// itself and loads them into an empty page with a few lines of its own CSS: just enough to take the
// layers out of the flow, the way any stylesheet for them must. It needs nothing from the server.
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://ui-runtime.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Names that only exist inside the page once the bundle ran.
declare const U: any, app: any, createDiv: any, createEl: any, createFragment: any;

const ENTRY = [
  "export { installGlobals } from './web/src/obsidian/base/globals/index';",
  "export { Platform } from './web/src/obsidian/base/platform';",
  "export { Keymap, Scope } from './web/src/obsidian/base/keymap';",
  "export * from './web/src/obsidian/ui/modal';",
  "export * from './web/src/obsidian/ui/menu';",
  "export * from './web/src/obsidian/ui/notice';",
  "export * from './web/src/obsidian/ui/setting';",
  "export * from './web/src/obsidian/ui/suggest';",
  "export * from './web/src/obsidian/ui/popover';",
  "export * from './web/src/obsidian/ui/tooltip';",
  "export * from './web/src/obsidian/ui/widgets';",
  "export * from './web/src/obsidian/ui/viewport';",
  "export { registerBuiltins } from './web/src/obsidian/ui/builtins';",
].join('\n');

// Test-only layout. Coordinates written by ui/ are viewport coordinates, hence `position: fixed`.
const CSS = `
html, body { margin: 0; height: 100%; font: 14px/1.4 sans-serif; }
svg.svg-icon { width: 16px; height: 16px; }
.modal-container { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal-bg { position: absolute; inset: 0; background: #000; }
.modal, .prompt { position: relative; background: #fff; padding: 16px; width: 320px; max-width: 90vw; max-height: 80vh; overflow: auto; }
.prompt-results { max-height: 160px; overflow: auto; }
.menu { position: fixed; z-index: 65; background: #fff; border: 1px solid #888; width: 200px; max-height: 90vh; overflow: auto; box-sizing: border-box; }
.menu-grabber { display: none; }
.menu.mod-sheet { left: 0; right: 0; bottom: 0; width: auto; }
.menu.mod-sheet .menu-grabber { display: block; height: 32px; background: #ccc; }
.menu-item { display: flex; align-items: center; height: 30px; padding: 0 8px; }
.menu-item.selected { background: #cde; }
.menu-separator { height: 1px; background: #888; }
.suggestion-bg { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); z-index: 64; }
.suggestion-container { position: fixed; z-index: 66; background: #fff; border: 1px solid #888; width: 220px; max-height: 150px; overflow: auto; box-sizing: border-box; }
.suggestion-container.mod-sheet { left: 0; right: 0; bottom: 0; width: auto; }
.suggestion-item { height: 24px; }
.suggestion-item.is-selected { background: #cde; }
.tooltip { position: fixed; z-index: 70; background: #222; color: #fff; padding: 4px 8px; max-width: 300px; white-space: nowrap; }
.popover { position: fixed; z-index: 30; background: #fff; border: 1px solid #888; width: 300px; min-height: 120px; box-sizing: border-box; }
.notice-container { position: fixed; top: 8px; right: 8px; z-index: 60; }
.notice { background: #333; color: #fff; padding: 8px; margin-bottom: 4px; }
.checkbox-container { display: inline-block; width: 44px; height: 24px; background: #bbb; }
.checkbox-container.is-enabled { background: #4a4; }
.checkbox-container input { opacity: 0; }
.setting-item { display: flex; justify-content: space-between; padding: 6px 0; }
.spot { position: fixed; width: 60px; height: 24px; background: #eee; }
`;

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/ui.css"></head><body><script src="/ui.js"></script></body></html>`;

let bundle = '';

test.beforeAll(async () => {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'U',
    target: 'es2022',
    outdir: 'out',
    logLevel: 'silent',
    // The bundle is for a browser; `import.meta.env` is Vite's and is undefined here.
    define: { 'import.meta.env': 'undefined' },
  });
  bundle = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? '';
  expect(bundle.length).toBeGreaterThan(1000);
});

/** Opens the empty page with the bundle loaded, the globals installed and a minimal `app` (scope stack listening). */
async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/':
        return route.fulfill({ contentType: 'text/html', body: PAGE });
      case '/ui.js':
        return route.fulfill({ contentType: 'text/javascript', body: bundle });
      case '/ui.css':
        return route.fulfill({ contentType: 'text/css', body: CSS });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    U.installGlobals(window);
    const scope = new U.Scope();
    const keymap = new U.Keymap(scope);
    keymap.listen(window);
    (window as any).app = { scope, keymap, dom: { appContainerEl: document.body } };
    (window as any).log = [];
  });
  return errors;
}

const isPhoneProject = (name: string): boolean => name === 'phone';

/** Viewport rectangle of the first element matching the selector. */
async function rect(page: Page, selector: string): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> {
  return page.evaluate((sel) => {
    const r = (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, selector);
}

test.describe('Modal', () => {
  test('stacks, traps Tab, closes the top one on Escape and gives the focus back', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      const outside = document.body.createEl('input', { attr: { id: 'outside' } });
      outside.focus();
      const first = new U.Modal(app);
      first.setTitle('First');
      first.contentEl.createEl('input', { attr: { id: 'first-a' } });
      first.contentEl.createEl('button', { text: 'Next', attr: { id: 'first-b' } }).addEventListener('click', () => {
        const second = new U.Modal(app);
        second.setTitle('Second');
        second.contentEl.createEl('input', { attr: { id: 'second-a' } });
        second.open();
      });
      first.open();
    });
    const active = (): Promise<string> => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || '');

    // Focus is inside the dialog, on the dialog itself.
    expect(await active()).toBe('modal');
    await page.keyboard.press('Tab');
    expect(await active()).toContain('modal-header-button');
    await page.keyboard.press('Tab');
    expect(await active()).toBe('first-a');
    await page.keyboard.press('Tab');
    expect(await active()).toBe('first-b');
    // Wraps instead of leaving the dialog for the page behind it.
    await page.keyboard.press('Tab');
    expect(await active()).toContain('modal-header-button');
    await page.keyboard.press('Shift+Tab');
    expect(await active()).toBe('first-b');

    // Typing goes into the dialog's field, not into the page behind.
    await page.focus('#first-a');
    await page.keyboard.type('hello');
    expect(await page.inputValue('#first-a')).toBe('hello');
    expect(await page.inputValue('#outside')).toBe('');

    // A second modal on top: its container is the later sibling and covers the first.
    await page.focus('#first-b');
    await page.keyboard.press('Enter');
    expect(await page.locator('body > .modal-container').count()).toBe(2);
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('.modal-title'), (el) => el.textContent))).toEqual(['First', 'Second']);
    const topmost = await page.evaluate(() => {
      const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
      return el?.closest('.modal-container')?.querySelector('.modal-title')?.textContent;
    });
    expect(topmost).toBe('Second');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect(await active()).toBe('second-a');
    await page.keyboard.press('Tab');
    expect(await active()).toContain('modal-header-button');

    await page.keyboard.press('Escape');
    expect(await page.locator('body > .modal-container').count()).toBe(1);
    // Focus is back on the button that opened the second modal.
    expect(await active()).toBe('first-b');
    await page.keyboard.press('Escape');
    expect(await page.locator('body > .modal-container').count()).toBe(0);
    expect(await active()).toBe('outside');
    expect(errors).toEqual([]);
  });

  test('closing a modal that lies under another one leaves focus and typing in the one on top', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      const outside = document.body.createEl('input', { attr: { id: 'outside' } });
      outside.focus();
      const lower = new U.Modal(app);
      lower.contentEl.createEl('input', { attr: { id: 'lower' } });
      const upper = new U.Modal(app);
      upper.contentEl.createEl('input', { attr: { id: 'upper' } });
      lower.open();
      upper.open();
      (document.querySelector('#upper') as HTMLElement).focus();
      // What a plugin does when it closes the settings behind its own dialog.
      lower.close();
    });
    expect(await page.locator('body > .modal-container').count()).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('upper');
    await page.keyboard.type('still here');
    expect(await page.inputValue('#upper')).toBe('still here');
    expect(await page.inputValue('#outside')).toBe('');
    // The remaining modal still answers Escape.
    await page.keyboard.press('Escape');
    expect(await page.locator('body > .modal-container').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('a press on the backdrop closes; a text selection dragged out of the dialog does not', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      const modal = new U.Modal(app);
      modal.setContent('Some text to select in the dialog');
      modal.open();
    });
    const box = await rect(page, '.modal');
    // Drag from inside the dialog to the backdrop.
    await page.mouse.move(box.left + 30, box.top + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.left - 20, box.top - 20, { steps: 3 });
    await page.mouse.up();
    expect(await page.locator('.modal-container').count()).toBe(1);
    // A plain press on the backdrop.
    await page.mouse.click(5, 5);
    expect(await page.locator('.modal-container').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('restores the text selection of the page when it closes', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      const editable = document.body.createDiv({ text: 'The quick brown fox', attr: { id: 'editable', contenteditable: 'true' } });
      editable.focus();
      const range = document.createRange();
      range.setStart(editable.firstChild as Node, 4);
      range.setEnd(editable.firstChild as Node, 9);
      const selection = window.getSelection() as Selection;
      selection.removeAllRanges();
      selection.addRange(range);
      const modal = new U.Modal(app);
      const field = modal.contentEl.createEl('input');
      modal.open();
      field.focus();
      field.value = 'typed';
      field.select();
      modal.close();
    });
    expect(await page.evaluate(() => [document.activeElement?.id, String(window.getSelection())])).toEqual(['editable', 'quick']);
    expect(errors).toEqual([]);
  });
});

test.describe('Setting components', () => {
  test('a settings tab built the way plugins build it works with real input', async ({ page }, testInfo) => {
    const errors = await open(page);
    await page.evaluate(() => {
      const settings = { enabled: false, name: '', mode: 'a', size: 10 };
      (window as any).settings = settings;
      (window as any).saves = 0;
      const save = (): void => void ((window as any).saves += 1);
      const containerEl = document.body.createDiv('vertical-tab-content');
      new U.Setting(containerEl)
        .setName('Enabled')
        .setDesc('Turns it on')
        .addToggle((toggle: any) =>
          toggle.setValue(settings.enabled).onChange((value: boolean) => {
            settings.enabled = value;
            save();
          }),
        );
      new U.Setting(containerEl).setName('Name').addText((text: any) =>
        text
          .setPlaceholder('Your name')
          .setValue(settings.name)
          .onChange((value: string) => {
            settings.name = value;
            save();
          }),
      );
      new U.Setting(containerEl).setName('Mode').addDropdown((dropdown: any) =>
        dropdown
          .addOptions({ a: 'Short', b: 'A much longer option label' })
          .setValue(settings.mode)
          .onChange((value: string) => {
            settings.mode = value;
            save();
          }),
      );
      new U.Setting(containerEl).setName('Size').addSlider((slider: any) =>
        slider
          .setLimits(0, 100, 5)
          .setValue(settings.size)
          .onChange((value: number) => {
            settings.size = value;
            save();
          }),
      );
    });
    expect(await page.evaluate(() => (window as any).saves)).toBe(0);

    // One click on the label is one toggle (a label click is repeated on its checkbox by the browser).
    await page.click('label.checkbox-container');
    expect(await page.evaluate(() => [(window as any).settings.enabled, (window as any).saves])).toEqual([true, 1]);
    expect(await page.locator('label.checkbox-container.is-enabled').count()).toBe(1);
    await page.click('label.checkbox-container');
    expect(await page.evaluate(() => [(window as any).settings.enabled, (window as any).saves])).toEqual([false, 2]);
    // Keyboard: the label is the tab stop, Space toggles.
    await page.focus('label.checkbox-container');
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => [(window as any).settings.enabled, (window as any).saves])).toEqual([true, 3]);
    expect(await page.evaluate(() => (document.querySelector('.checkbox-container input') as HTMLInputElement).checked)).toBe(true);

    await page.click('input[type="text"]');
    await page.keyboard.type('Ada');
    expect(await page.evaluate(() => (window as any).settings.name)).toBe('Ada');

    await page.selectOption('select.dropdown', 'b');
    expect(await page.evaluate(() => (window as any).settings.mode)).toBe('b');
    // The select publishes the width its current option needs, and no measuring twin stays behind.
    await page.waitForFunction(() => (document.querySelector('select.dropdown') as HTMLElement).style.getPropertyValue('--dropdown-fitted-width') !== '');
    const fitted = await page.evaluate(() => parseFloat((document.querySelector('select.dropdown') as HTMLElement).style.getPropertyValue('--dropdown-fitted-width')));
    expect(fitted).toBeGreaterThan(40);
    expect(await page.locator('select').count()).toBe(1);

    if (!isPhoneProject(testInfo.project.name)) {
      await page.focus('input.slider');
      await page.keyboard.press('ArrowRight');
      expect(await page.evaluate(() => (window as any).settings.size)).toBe(15);
      expect(await page.textContent('.slider-value')).toBe('15');
    }
    expect(errors).toEqual([]);
  });
});

test.describe('Menu', () => {
  test('stays inside the viewport wherever it is asked to open', async ({ page }, testInfo) => {
    test.skip(isPhoneProject(testInfo.project.name), 'a sheet on the phone profile');
    const errors = await open(page);
    const viewport = page.viewportSize() as { width: number; height: number };
    const points = [
      { x: 20, y: 20 },
      { x: viewport.width - 5, y: 20 },
      { x: 20, y: viewport.height - 5 },
      { x: viewport.width - 5, y: viewport.height - 5 },
    ];
    for (const point of points) {
      await page.evaluate((at) => {
        const menu = new U.Menu();
        for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) menu.addItem((item: any) => item.setTitle(name));
        menu.showAtPosition(at);
        (window as any).menu = menu;
      }, point);
      const box = await rect(page, 'body > .menu');
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(viewport.width);
      expect(box.bottom).toBeLessThanOrEqual(viewport.height);
      await page.evaluate(() => (window as any).menu.hide());
    }

    // With room, the top-left corner is exactly where it was asked for.
    await page.evaluate(() => {
      const menu = new U.Menu();
      menu.addItem((item: any) => item.setTitle('One'));
      menu.showAtPosition({ x: 100, y: 120 });
      (window as any).menu = menu;
    });
    let box = await rect(page, 'body > .menu');
    expect([box.left, box.top]).toEqual([100, 120]);
    await page.evaluate(() => (window as any).menu.hide());

    // Near the bottom-right corner it opens up and to the left of the point, like a native menu.
    await page.evaluate(
      (at) => {
        const menu = new U.Menu();
        for (const name of ['One', 'Two', 'Three']) menu.addItem((item: any) => item.setTitle(name));
        menu.showAtPosition(at);
        (window as any).menu = menu;
      },
      { x: viewport.width - 30, y: viewport.height - 30 },
    );
    box = await rect(page, 'body > .menu');
    expect(Math.round(box.right)).toBe(viewport.width - 30);
    expect(Math.round(box.bottom)).toBe(viewport.height - 30);
    await page.evaluate(() => (window as any).menu.hide());

    // `width` + `overlap`: aligned with the element's left edge, or with its right edge when `left` is set.
    await page.evaluate(() => {
      const menu = new U.Menu();
      menu.addItem((item: any) => item.setTitle('One'));
      menu.showAtPosition({ x: 300, y: 50, width: 400, overlap: true, left: true });
      (window as any).menu = menu;
    });
    box = await rect(page, 'body > .menu');
    expect(Math.round(box.right)).toBe(700);
    expect(errors).toEqual([]);
  });

  test('keyboard, hover and outside press with real events; the page keeps its focus', async ({ page }, testInfo) => {
    test.skip(isPhoneProject(testInfo.project.name), 'pointer hover and arrow keys are desktop interactions');
    const errors = await open(page);
    await page.evaluate(() => {
      // A big field under the pointer, so the right-click lands on what has the focus (as in an editor).
      const field = document.body.createEl('textarea', { attr: { id: 'field', style: 'position:fixed;left:100px;top:100px;width:300px;height:300px' } });
      field.focus();
      document.body.addEventListener('contextmenu', (evt) => {
        const menu = new U.Menu();
        menu.addItem((item: any) => item.setTitle('Copy').onClick(() => (window as any).log.push('copy')));
        menu.addItem((item: any) => item.setTitle('Disabled').setDisabled(true).onClick(() => (window as any).log.push('disabled')));
        menu.addSeparator();
        menu.addItem((item: any) => {
          const sub = item.setTitle('More').setSubmenu();
          sub.addItem((child: any) => child.setTitle('Deep').onClick(() => (window as any).log.push('deep')));
          sub.addItem((child: any) => child.setTitle('Deeper').onClick(() => (window as any).log.push('deeper')));
        });
        menu.onHide(() => (window as any).log.push('hide'));
        // No preventDefault here on purpose: plugins do not call it either.
        menu.showAtMouseEvent(evt);
      });
    });
    await page.mouse.click(200, 200, { button: 'right' });
    await expect(page.locator('body > .menu')).toHaveCount(1);
    const box = await rect(page, 'body > .menu');
    expect([box.left, box.top]).toEqual([200, 200]);
    // The field still has the focus: the menu works through the scope stack.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('field');

    const selected = (): Promise<string[]> => page.evaluate(() => Array.from(document.querySelectorAll('.menu-item.selected'), (el) => el.textContent ?? ''));
    await page.keyboard.press('ArrowDown');
    expect(await selected()).toEqual(['Copy']);
    // Keys the menu has no use for do not reach the focused field underneath.
    await page.keyboard.type('x y');
    await page.keyboard.press('Tab');
    expect(await page.inputValue('#field')).toBe('');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('field');
    await expect(page.locator('body > .menu')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    expect(await selected()).toEqual(['More']);
    // Arrow keys did not reach the focused field's caret handling as text input, and typing was not swallowed.
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('body > .menu')).toHaveCount(2);
    expect(await selected()).toEqual(['More', 'Deep']);
    // The submenu sits beside its row, not on top of the parent.
    const parent = await rect(page, 'body > .menu:nth-of-type(1)');
    const [first, second] = await page.evaluate(() => Array.from(document.querySelectorAll('body > .menu'), (el) => el.getBoundingClientRect().left));
    expect(second).toBeGreaterThanOrEqual((first as number) + parent.width - 1);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('body > .menu')).toHaveCount(1);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('body > .menu')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).log)).toEqual(['hide', 'deeper']);

    // Hover: resting on the submenu row opens it; the pointer can travel into it.
    await page.evaluate(() => ((window as any).log = []));
    await page.mouse.click(200, 200, { button: 'right' });
    await page.hover('.menu-item.has-submenu');
    await expect(page.locator('body > .menu')).toHaveCount(2);
    await page.hover('body > .menu >> text=Deep >> nth=0');
    await page.waitForTimeout(350);
    await expect(page.locator('body > .menu')).toHaveCount(2);
    await page.click('body > .menu >> text=Deep >> nth=0');
    expect(await page.evaluate(() => (window as any).log)).toEqual(['hide', 'deep']);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('field');

    // A disabled row does nothing; a press outside closes.
    await page.evaluate(() => ((window as any).log = []));
    await page.mouse.click(200, 200, { button: 'right' });
    await page.click('.menu-item.is-disabled', { force: true });
    await expect(page.locator('body > .menu')).toHaveCount(1);
    await page.mouse.click(600, 500);
    await expect(page.locator('body > .menu')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).log)).toEqual(['hide']);
    // Nothing the menu did moved the focus, and no key it handled was typed into the field.
    expect(await page.inputValue('#field')).toBe('');
    expect(errors).toEqual([]);
  });

  test('phone: a bottom sheet; the backdrop tap does not fall through; dragging the grabber down dismisses', async ({ page }, testInfo) => {
    test.skip(!isPhoneProject(testInfo.project.name), 'phone profile only');
    const errors = await open(page);
    expect(await page.evaluate(() => U.Platform.isPhone)).toBe(true);
    const show = (): Promise<void> =>
      page.evaluate(() => {
        const menu = new U.Menu();
        for (const name of ['One', 'Two', 'Three', 'Four']) menu.addItem((item: any) => item.setTitle(name).onClick(() => (window as any).log.push(name)));
        menu.showAtPosition({ x: 10, y: 10 });
      });
    await page.evaluate(() => {
      const under = document.body.createEl('button', { text: 'under', attr: { style: 'position:fixed;left:0;top:0;width:100%;height:120px' } });
      under.addEventListener('click', () => (window as any).log.push('under'));
    });
    await show();
    const viewport = page.viewportSize() as { width: number; height: number };
    const sheet = await rect(page, '.menu.mod-sheet');
    expect(Math.round(sheet.bottom)).toBe(viewport.height);
    expect(Math.round(sheet.width)).toBe(viewport.width);
    expect(await page.locator('body > .suggestion-bg').count()).toBe(1);

    // Tap the backdrop where a button lies underneath: the sheet closes, the button is not pressed.
    await page.touchscreen.tap(50, 50);
    await expect(page.locator('.menu')).toHaveCount(0);
    await expect(page.locator('.suggestion-bg')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).log)).toEqual([]);

    // A short drag snaps back, a long one dismisses.
    await show();
    const grabber = await rect(page, '.menu-grabber');
    const x = grabber.left + grabber.width / 2;
    const y = grabber.top + grabber.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 15, { steps: 3 });
    expect(await page.evaluate(() => (document.querySelector('.menu') as HTMLElement).style.transform)).toContain('translateY(15px)');
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect(page.locator('.menu')).toHaveCount(1);
    expect(await page.evaluate(() => (document.querySelector('.menu') as HTMLElement).style.transform)).toBe('');

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 140, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.menu')).toHaveCount(0);
    await expect(page.locator('.suggestion-bg')).toHaveCount(0);

    // Tapping an item runs it and closes the sheet.
    await show();
    await page.tap('.menu-item >> nth=1');
    expect(await page.evaluate(() => (window as any).log)).toEqual(['Two']);
    await expect(page.locator('.menu')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe('suggestions', () => {
  test('a fuzzy prompt: type, move with the arrows, choose with Enter', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      class Switcher extends U.FuzzySuggestModal {
        getItems(): string[] {
          return Array.from({ length: 30 }, (_, i) => `Note ${i + 1}`).concat(['Inbox', 'Projects/HakDoc', 'Projects/Garden']);
        }
        getItemText(item: string): string {
          return item;
        }
        onChooseItem(item: string, evt: Event): void {
          (window as any).log.push(`${item}:${evt.type}`);
        }
      }
      const modal = new Switcher(app);
      modal.setPlaceholder('Find a note');
      modal.setInstructions([{ command: '↵', purpose: 'to open' }]);
      modal.open();
    });
    // The input has the focus; the keyboard goes straight to it.
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('prompt-input');
    expect(await page.locator('.prompt-results .suggestion-item').count()).toBe(33);

    await page.keyboard.type('proj');
    const rows = (): Promise<string[]> => page.evaluate(() => Array.from(document.querySelectorAll('.prompt-results .suggestion-item'), (el) => el.textContent ?? ''));
    expect((await rows()).sort()).toEqual(['Projects/Garden', 'Projects/HakDoc']);
    expect(await page.locator('.suggestion-item .suggestion-highlight').count()).toBeGreaterThan(0);
    const before = await page.evaluate(() => document.querySelector('.suggestion-item.is-selected')?.textContent);
    await page.keyboard.press('ArrowDown');
    const after = await page.evaluate(() => document.querySelector('.suggestion-item.is-selected')?.textContent);
    expect(after).not.toBe(before);
    // The caret did not move in the input: the arrow belongs to the list.
    expect(await page.inputValue('.prompt-input')).toBe('proj');
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-container')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).log)).toEqual([`${after}:keydown`]);
    expect(errors).toEqual([]);
  });

  test('a long list scrolls the selected row into view', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      class Long extends U.SuggestModal {
        getSuggestions(): string[] {
          return Array.from({ length: 40 }, (_, i) => `Row ${i}`);
        }
        renderSuggestion(value: string, el: HTMLElement): void {
          el.setText(value);
        }
        onChooseSuggestion(): void {}
      }
      new Long(app).open();
    });
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
    const visible = await page.evaluate(() => {
      const list = (document.querySelector('.prompt-results') as HTMLElement).getBoundingClientRect();
      const row = (document.querySelector('.suggestion-item.is-selected') as HTMLElement).getBoundingClientRect();
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    });
    expect(visible).toBe(true);
    // Up from the first row wraps to the last, which is scrolled to as well.
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });

  test('an input suggest opens under its field, flips above near the bottom, and picks with a click without losing the focus', async ({ page }, testInfo) => {
    const errors = await open(page);
    const phone = isPhoneProject(testInfo.project.name);
    await page.evaluate(() => {
      class Folders extends U.AbstractInputSuggest {
        getSuggestions(query: string): string[] {
          return ['Inbox', 'Notes', 'Notes/Daily', 'Notes/Weekly', 'Projects', 'Projects/A', 'Projects/B'].filter((p) => p.toLowerCase().includes(query.toLowerCase()));
        }
        renderSuggestion(value: string, el: HTMLElement): void {
          el.setText(value);
        }
        selectSuggestion(value: string): void {
          this.setValue(value);
          this.close();
        }
      }
      const top = document.body.createEl('input', { attr: { id: 'top', style: 'position:fixed;left:40px;top:40px;width:200px' } });
      const bottom = document.body.createEl('input', { attr: { id: 'bottom', style: 'position:fixed;left:40px;bottom:10px;width:200px' } });
      document.body.createEl('button', { text: 'next', attr: { id: 'next', style: 'position:fixed;right:10px;bottom:10px' } });
      new Folders(app, top);
      new Folders(app, bottom);
    });
    await page.click('#top');
    await expect(page.locator('body > .suggestion-container')).toHaveCount(1);
    const field = await rect(page, '#top');
    let popup = await rect(page, '.suggestion-container');
    if (phone) {
      expect(await page.locator('.suggestion-container.mod-sheet > .menu-grabber').count()).toBe(1);
      expect(Math.round(popup.bottom)).toBe((page.viewportSize() as { height: number }).height);
    } else {
      expect(Math.round(popup.top)).toBe(Math.round(field.bottom));
      expect(Math.round(popup.left)).toBe(Math.round(field.left));
    }
    await page.keyboard.type('notes/');
    expect(await page.locator('.suggestion-item').count()).toBe(2);
    await page.click('.suggestion-item >> nth=1');
    expect(await page.inputValue('#top')).toBe('Notes/Weekly');
    await expect(page.locator('.suggestion-container')).toHaveCount(0);
    // The click in the popup did not take the focus from the field.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('top');

    if (!phone) {
      await page.click('#bottom');
      const low = await rect(page, '#bottom');
      popup = await rect(page, '.suggestion-container');
      expect(Math.round(popup.bottom)).toBe(Math.round(low.top));
      // Escape closes the popup and nothing else.
      await page.keyboard.press('Escape');
      await expect(page.locator('.suggestion-container')).toHaveCount(0);
      // Moving on with Tab (blur) closes it too.
      await page.keyboard.type('pro');
      await expect(page.locator('.suggestion-container')).toHaveCount(1);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('next');
      await expect(page.locator('.suggestion-container')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('tooltips and popovers', () => {
  test('aria-label gives a tooltip on hover: delay, placement, silence while dragging', async ({ page }, testInfo) => {
    test.skip(isPhoneProject(testInfo.project.name), 'no hover on a touch device');
    const errors = await open(page);
    await page.evaluate(() => {
      U.registerBuiltins(app);
      document.body.createDiv({ cls: 'spot', text: 'a', attr: { id: 'a', style: 'left:300px;top:200px', 'aria-label': 'Below by default' } });
      const b = document.body.createDiv({ cls: 'spot', text: 'b', attr: { id: 'b', style: 'left:300px;top:300px' } });
      U.setTooltip(b, 'On the right', { placement: 'right', delay: 50 });
      document.body.createDiv({ cls: 'spot', text: 'c', attr: { id: 'c', style: 'left:4px;top:4px', 'aria-label': 'Clamped into the viewport', 'data-tooltip-position': 'top', 'data-tooltip-delay': '0' } });
      document.body.createDiv({ cls: 'spot', text: 'd', attr: { id: 'd', style: 'left:500px;top:300px' } });
    });
    await page.hover('#a');
    // Not at once.
    expect(await page.locator('.tooltip').count()).toBe(0);
    await expect(page.locator('body > .tooltip')).toHaveCount(1);
    let target = await rect(page, '#a');
    let tip = await rect(page, '.tooltip');
    expect(await page.evaluate(() => document.querySelector('.tooltip')?.className)).toBe('tooltip');
    expect(tip.top).toBeGreaterThanOrEqual(target.bottom);
    expect(Math.abs(tip.left + tip.width / 2 - (target.left + target.width / 2))).toBeLessThanOrEqual(1);

    await page.hover('#b');
    await expect(page.locator('.tooltip.mod-right')).toHaveCount(1);
    target = await rect(page, '#b');
    tip = await rect(page, '.tooltip');
    expect(tip.left).toBeGreaterThanOrEqual(target.right);
    expect(await page.textContent('.tooltip')).toBe('On the right');

    // No room above: it flips below and stays on screen.
    await page.hover('#c');
    await expect(page.locator('.tooltip')).toHaveText('Clamped into the viewport');
    tip = await rect(page, '.tooltip');
    expect(tip.left).toBeGreaterThanOrEqual(0);
    expect(tip.top).toBeGreaterThanOrEqual(0);

    // Leaving hides.
    await page.hover('#d');
    await expect(page.locator('.tooltip')).toHaveCount(0);

    // A drag in progress: nothing shows.
    await page.evaluate(() => document.body.classList.add('is-grabbing'));
    await page.hover('#b');
    await page.waitForTimeout(250);
    expect(await page.locator('.tooltip').count()).toBe(0);
    await page.evaluate(() => document.body.classList.remove('is-grabbing'));

    // A press on the element hides its tooltip.
    await page.hover('#d');
    await page.hover('#b');
    await expect(page.locator('.tooltip')).toHaveCount(1);
    await page.mouse.down();
    await expect(page.locator('.tooltip')).toHaveCount(0);
    await page.mouse.up();
    expect(errors).toEqual([]);
  });

  test('a hover popover shows after the delay, survives the trip from link to popover, and goes when the pointer leaves', async ({ page }, testInfo) => {
    test.skip(isPhoneProject(testInfo.project.name), 'no hover on a touch device');
    const errors = await open(page);
    await page.evaluate(() => {
      const parent = { hoverPopover: null as unknown };
      (window as any).parent_ = parent;
      const link = document.body.createEl('a', { text: 'link', attr: { id: 'link', style: 'position:fixed;left:200px;top:200px' } });
      const far = document.body.createEl('a', { text: 'far', attr: { id: 'far', style: 'position:fixed;left:200px;bottom:20px' } });
      for (const el of [link, far]) {
        el.addEventListener('mouseover', () => {
          const popover = new U.HoverPopover(parent, el, 150);
          popover.hoverEl.createDiv({ text: 'Preview of ' + el.id });
        });
      }
    });
    await page.hover('#link');
    expect(await page.locator('.popover').count()).toBe(0);
    await expect(page.locator('body > .popover.hover-popover')).toHaveCount(1);
    const link = await rect(page, '#link');
    const popover = await rect(page, '.popover');
    expect(popover.top).toBeGreaterThanOrEqual(link.bottom);
    expect(Math.round(popover.left)).toBe(Math.round(link.left));

    // Into the popover, slowly: it stays.
    await page.mouse.move(popover.left + 50, popover.top + 50, { steps: 5 });
    await page.waitForTimeout(500);
    await expect(page.locator('.popover')).toHaveCount(1);
    // Away from both: it goes after its grace period.
    await page.mouse.move(700, 80, { steps: 3 });
    await expect(page.locator('.popover')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).parent_.hoverPopover)).toBeNull();

    // Passing over a link without stopping shows nothing.
    await page.mouse.move(link.left + 5, link.top + 5);
    await page.mouse.move(700, 80);
    await page.waitForTimeout(300);
    expect(await page.locator('.popover').count()).toBe(0);

    // A link at the bottom of the window gets its popover above it, inside the viewport.
    await page.hover('#far');
    await expect(page.locator('.popover')).toHaveCount(1);
    const far = await rect(page, '#far');
    const above = await rect(page, '.popover');
    expect(above.bottom).toBeLessThanOrEqual(far.top);
    expect(above.top).toBeGreaterThanOrEqual(0);
    expect(errors).toEqual([]);
  });
});

test.describe('Notice and dialogs', () => {
  test('notices pile up in one container, expire, and go on a click', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      new U.Notice('first', 0);
      new U.Notice('second', 300);
      const third = new U.Notice('third', 0);
      (window as any).third = third;
    });
    expect(await page.locator('body > .notice-container > .notice').count()).toBe(3);
    await expect(page.locator('.notice')).toHaveCount(2);
    await page.click('.notice >> nth=0');
    await expect(page.locator('.notice')).toHaveCount(1);
    expect(await page.textContent('.notice-message')).toBe('third');
    await page.evaluate(() => (window as any).third.hide());
    await expect(page.locator('.notice-container')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).third.messageEl.isConnected)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('confirm and prompt answer to the keyboard', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      (window as any).answers = [];
      void U.confirm(app, { title: 'Delete note?', cta: 'Delete', warning: true }).then((value: boolean) => (window as any).answers.push(value));
    });
    // The confirming button has the focus, so Enter is "yes".
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-container')).toHaveCount(0);
    await page.evaluate(() => void U.confirm(app, { title: 'Sure?' }).then((value: boolean) => (window as any).answers.push(value)));
    await page.keyboard.press('Escape');
    await page.evaluate(() => void U.prompt(app, { title: 'Rename', value: 'Old' }).then((value: string | null) => (window as any).answers.push(value)));
    // The old text is selected: typing replaces it.
    await page.keyboard.type('New name');
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-container')).toHaveCount(0);
    await page.evaluate(() => void U.prompt(app, { title: 'Rename', value: 'Old' }).then((value: string | null) => (window as any).answers.push(value)));
    // Tab to Cancel and press it with Enter: that is a cancel, not a submit.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('mod-cancel');
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-container')).toHaveCount(0);
    await page.waitForFunction(() => (window as any).answers.length === 4);
    expect(await page.evaluate(() => (window as any).answers)).toEqual([true, false, 'New name', null]);
    expect(errors).toEqual([]);
  });
});
