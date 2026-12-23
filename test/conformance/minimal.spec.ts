import fs from 'node:fs';
import path from 'node:path';
import { expect, test, THEME_BUNDLES } from './harness';

// The Minimal theme: chosen as the vault's theme it restyles the shell, the editor and a rendered
// note in dark and in light mode, and Style Settings drives its options.
const note = [
  '---',
  'tags: [reading]',
  'rating: 4',
  '---',
  '',
  '# A slow morning',
  '',
  'The kettle clicks off. A [[Welcome]] link, some **bold**, some *italic*, and `inline code`.',
  '',
  '## Second heading',
  '',
  '- [ ] Open the windows',
  '- [x] Water the basil',
  '',
  '> A quote that should look like a quote.',
  '',
  '| Day | Plan |',
  '| --- | --- |',
  '| Mon | Read |',
  '| Tue | Write |',
  '',
  '```js',
  'const tea = "green";',
  '```',
  '',
].join('\n');

// What Minimal 9.1.4 computes to with its default settings (base hue 0, lightness 15% dark / 96%
// light, accent hsl(201 17% 50%)). The values are the theme's, not the host's: the last check of the
// first group shows that the same elements compute differently without the theme.
const EXPECTED = {
  dark: { page: 'rgb(38, 38, 38)', chrome: 'rgb(33, 33, 33)', text: 'rgb(209, 209, 209)', link: 'rgb(136, 158, 170)', quoteRule: 'rgb(69, 69, 69)' },
  light: { page: 'rgb(255, 255, 255)', chrome: 'rgb(245, 245, 245)', text: 'rgb(15, 15, 15)', link: 'rgb(106, 134, 149)', quoteRule: 'rgb(214, 214, 214)' },
} as const;

test('Minimal restyles the app in dark and light, and Style Settings drives its options', async ({ open }) => {
  const s = await open({ name: 'minimal', plugins: ['style-settings'], theme: 'Minimal', appearance: { theme: 'obsidian' }, notes: { 'Morning.md': note } });
  const { page } = s;
  const leaf = '.workspace-leaf-content[data-type="markdown"]';
  const style = (selector: string, properties: string[]): Promise<Record<string, string>> =>
    page.evaluate(
      ([sel, props]) => {
        const el = document.querySelector(sel as string);
        if (!el) throw new Error(`no element for ${sel as string}`);
        const computed = getComputedStyle(el) as unknown as Record<string, string>;
        return Object.fromEntries((props as string[]).map((prop) => [prop, computed[prop]!]));
      },
      [selector, properties] as const,
    );
  const variable = (name: string): Promise<string> => page.evaluate((prop) => getComputedStyle(document.body).getPropertyValue(prop).trim(), name);
  const setMode = async (mode: 'source' | 'preview'): Promise<void> => {
    await page.evaluate(async (viewMode) => {
      const app = (window as any).app;
      const target = app.workspace.getLeavesOfType('markdown')[0];
      app.workspace.setActiveLeaf(target, { focus: true });
      const state = target.getViewState();
      await target.setViewState({ ...state, state: { ...state.state, mode: viewMode, source: false } });
    }, mode);
  };

  await s.openNote('Morning.md', 'preview');
  await s.check('the theme file is in the page as a style element with its original text, and is the selected theme', async () => {
    const original = fs.readFileSync(path.join(THEME_BUNDLES, 'Minimal', 'theme.css'), 'utf8');
    const state = await page.evaluate(() => {
      const css = (window as any).app.customCss;
      return { theme: css.theme, tag: css.styleEl.tagName, inHead: css.styleEl.parentElement === document.head, text: css.styleEl.textContent as string };
    });
    expect(state.theme).toBe('Minimal');
    expect(state.tag).toBe('STYLE');
    expect(state.inHead).toBe(true);
    expect(state.text).toBe(original);
  });

  for (const mode of ['dark', 'light'] as const) {
    const expected = EXPECTED[mode];
    if (mode === 'light') {
      await s.check('the "Use light mode" command switches the theme to its light scheme', async () => {
        expect(await s.command('theme:use-light')).toBe(true);
        await expect(page.locator('body')).toHaveClass(/(^|\s)theme-light(\s|$)/);
        await expect(page.locator('body')).not.toHaveClass(/(^|\s)theme-dark(\s|$)/);
      });
    }
    await setMode('preview');
    await s.check(`${mode}: the variables Minimal sets are the ones the page resolves`, async () => {
      expect(await variable('--h1-size')).toBe('1.125em');
      expect(await variable('--h1-weight')).toBe('600');
      expect(await variable('--line-width')).toBe('40rem');
      expect(await variable('--accent-h')).toBe('201');
    });
    await s.check(`${mode}: the shell (page, tab bar, active tab, view header) takes the theme's colours`, async () => {
      expect(await style('body', ['backgroundColor', 'color'])).toEqual({ backgroundColor: expected.page, color: expected.text });
      expect((await style('.mod-root .workspace-tab-header-container', ['backgroundColor'])).backgroundColor).toBe(expected.chrome);
      if (!s.isPhone) {
        // The phone has no tab strip and a see-through header.
        expect(await style('.mod-root .workspace-tab-header.is-active', ['backgroundColor', 'color'])).toEqual({ backgroundColor: expected.page, color: expected.text });
        expect((await style(`${leaf} .view-header`, ['backgroundColor'])).backgroundColor).toBe(expected.page);
      }
    });
    await s.check(`${mode}: a rendered note is set the theme's way (headings, links, quotes, text column)`, async () => {
      expect(await style(`${leaf} .markdown-preview-view h1`, ['fontSize', 'fontWeight', 'color'])).toEqual({ fontSize: '18px', fontWeight: '600', color: expected.text });
      expect(await style(`${leaf} .markdown-preview-view a.internal-link`, ['color', 'textDecorationLine'])).toEqual({ color: expected.link, textDecorationLine: 'none' });
      expect(await style(`${leaf} .markdown-preview-view blockquote`, ['borderLeftWidth', 'borderLeftColor'])).toEqual({ borderLeftWidth: '1px', borderLeftColor: expected.quoteRule });
      expect((await style(`${leaf} .markdown-preview-view`, ['lineHeight'])).lineHeight).toBe('24px');
      // Minimal's 40rem line: the code block spans the column and no more.
      const width = await page.locator(`${leaf} .markdown-preview-view pre`).last().evaluate((el) => el.getBoundingClientRect().width);
      if (!s.isPhone) expect(Math.round(width)).toBe(640);
      // The checkbox of a task and its text do not touch.
      const gap = await page.locator(`${leaf} .markdown-preview-view li.task-list-item`).first().evaluate((li) => {
        const box = li.querySelector('input')!.getBoundingClientRect();
        const range = document.createRange();
        const text = Array.from(li.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())!;
        range.selectNodeContents(text);
        return range.getBoundingClientRect().left - box.right;
      });
      expect(gap).toBeGreaterThanOrEqual(4);
    });
    await s.shot(`${mode} reading view`);
    await setMode('source');
    await s.check(`${mode}: the editor is set the theme's way (heading line, text, link)`, async () => {
      await expect(page.locator(`${leaf} .cm-line.HyperMD-header-1`)).toBeVisible();
      expect(await style(`${leaf} .cm-line.HyperMD-header-1`, ['fontSize', 'fontWeight'])).toEqual({ fontSize: '18px', fontWeight: '600' });
      expect(await style(`${leaf} .cm-content`, ['lineHeight', 'color'])).toEqual({ lineHeight: '24px', color: expected.text });
      expect((await style(`${leaf} .cm-line .cm-hmd-internal-link`, ['color'])).color).toBe(expected.link);
    });
    await s.shot(`${mode} editor`);
  }

  await s.check('with the theme switched off the same elements compute differently, and switching it on restores them', async () => {
    await setMode('preview');
    await page.evaluate(() => (window as any).app.customCss.setTheme(''));
    await expect.poll(async () => (await style(`${leaf} .markdown-preview-view h1`, ['fontSize'])).fontSize, { timeout: 10_000 }).not.toBe('18px');
    expect((await style('body', ['backgroundColor'])).backgroundColor).not.toBe(EXPECTED.light.page);
    expect((await style(`${leaf} .markdown-preview-view a.internal-link`, ['color'])).color).not.toBe(EXPECTED.light.link);
    expect(await variable('--line-width')).toBe('');
    await page.evaluate(() => (window as any).app.customCss.setTheme('Minimal'));
    await expect.poll(async () => (await style(`${leaf} .markdown-preview-view h1`, ['fontSize'])).fontSize, { timeout: 10_000 }).toBe('18px');
    expect((await style('body', ['backgroundColor'])).backgroundColor).toBe(EXPECTED.light.page);
  });

  const view = page.locator('.workspace-leaf-content[data-type="style-settings"]');
  await s.check('Style Settings lists the three sections Minimal declares, without a parse error', async () => {
    expect(await s.command('obsidian-style-settings:show-style-settings-leaf')).toBe(true);
    await expect(view.locator('.style-settings-heading[data-level="0"] .setting-item-name')).toHaveText([/^Minimal$/, /^Minimal Cards$/, /^Minimal Advanced Settings$/]);
    await expect(view.locator('.style-settings-error')).toHaveCount(0);
    await s.shot('style settings with minimal');
  });
  await s.check('a Minimal option found through the search of Style Settings and changed there restyles the note and the editor', async () => {
    await view.locator('.search-input-container input').fill('H1 font size');
    const option = view.locator('.setting-item[data-id="h1-size"]');
    await expect(option).toBeVisible();
    await expect(option.locator('.setting-item-name')).toHaveText('H1 font size');
    await option.locator('input[type="text"]').fill('2em');
    await setMode('preview');
    await expect.poll(async () => (await style(`${leaf} .markdown-preview-view h1`, ['fontSize'])).fontSize, { timeout: 10_000 }).toBe('32px');
    await s.shot('h1 size changed by style settings');
    await setMode('source');
    await expect(page.locator(`${leaf} .cm-line.HyperMD-header-1`)).toBeVisible();
    expect((await style(`${leaf} .cm-line.HyperMD-header-1`, ['fontSize'])).fontSize).toBe('32px');
  });
  await s.check('a class option of Minimal is applied to the page', async () => {
    await page.evaluate(() => {
      const app = (window as any).app;
      app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('style-settings')[0], { focus: true });
    });
    const done = `${leaf} .markdown-preview-view li.task-list-item[data-task="x"]`;
    expect((await style(done, ['textDecorationLine'])).textDecorationLine).toBe('none');
    await view.locator('.search-input-container input').fill('Strike completed tasks');
    const option = view.locator('.setting-item[data-id="minimal-strike-lists"]');
    await expect(option).toBeVisible();
    await option.locator('.checkbox-container').click();
    await expect(page.locator('body')).toHaveClass(/(^|\s)minimal-strike-lists(\s|$)/);
    await setMode('preview');
    await expect.poll(async () => (await style(done, ['textDecorationLine'])).textDecorationLine, { timeout: 10_000 }).toBe('line-through');
    await s.shot('completed tasks struck through');
  });
});
