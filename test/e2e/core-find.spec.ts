import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Quick switcher, command palette and search, driven the way a user would on the built app.

async function boot(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`error: ${message.text()}`);
  });
  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 20_000 });
  return problems;
}

/** A screenshot for the eye, taken after the opening animations have ended. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.waitForTimeout(450);
  await page.screenshot({ path: testInfo.outputPath(name) });
}

/** The modifier the app calls `Mod` on the platform the page believes it runs on. */
async function modKey(page: Page): Promise<'Meta' | 'Control'> {
  return (await page.evaluate(() => document.body.classList.contains('mod-macos'))) ? 'Meta' : 'Control';
}

function isPhone(page: Page): Promise<boolean> {
  return page.evaluate(() => document.body.classList.contains('is-phone'));
}

async function openNote(page: Page, path: string): Promise<void> {
  await page.evaluate(async (linktext) => {
    await (window as any).app.workspace.openLinkText(linktext, '', false);
  }, path);
}

async function activePath(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? null);
}

test.describe('quick switcher', () => {
  test('opens with the field focused, lists recent notes and opens the chosen one', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await openNote(page, 'Welcome');
    await openNote(page, 'Markdown Tour');

    if (await isPhone(page)) await page.locator('.mobile-navbar-action-quick-switcher').tap();
    else await page.keyboard.press(`${await modKey(page)}+o`);

    const prompt = page.locator('.prompt.mod-quick-switcher');
    await expect(prompt).toBeVisible();
    await expect(prompt.locator('input.prompt-input')).toBeFocused();
    // Recent files first: the note on screen, then the one before it.
    const titles = prompt.locator('.suggestion-item .suggestion-title');
    await expect(titles.nth(0)).toHaveText('Markdown Tour');
    await expect(titles.nth(1)).toHaveText('Welcome');
    await expect(prompt.locator('.suggestion-item.is-selected')).toHaveCount(1);
    await shot(page, testInfo, 'switcher-empty.png');

    await page.keyboard.type('gunluk');
    await expect(titles.first()).toHaveText('Günlük Notlar');
    await expect(prompt.locator('.suggestion-item').first().locator('.suggestion-highlight').first()).toBeVisible();
    await shot(page, testInfo, 'switcher-query.png');

    await page.keyboard.press('Enter');
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => activePath(page)).toBe('Reference/Günlük Notlar.md');

    // A note that is still opening behind the prompt does not take the typing away from it.
    await page.evaluate(() => {
      const app = (window as any).app;
      void app.workspace.openLinkText('Welcome', '', false);
      app.commands.executeCommandById('switcher:open');
    });
    await expect.poll(() => activePath(page)).toBe('Welcome.md');
    await page.waitForTimeout(300);
    await expect(prompt.locator('input.prompt-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('creates a note from the query and reaches headings with #', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await openNote(page, 'Welcome');
    const name = `Fresh idea ${testInfo.project.name}`;

    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    const prompt = page.locator('.prompt.mod-quick-switcher');
    await page.keyboard.type(name);
    const create = prompt.locator('.suggestion-item.mod-create');
    await expect(create).toBeVisible();
    await expect(create.locator('.suggestion-title')).toHaveText(name);
    await shot(page, testInfo, 'switcher-create.png');
    await create.click();
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => activePath(page)).toBe(`${name}.md`);

    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('markdown tour#lists');
    const heading = prompt.locator('.suggestion-item').first();
    await expect(heading.locator('.suggestion-title')).toContainText('Lists and tasks');
    await shot(page, testInfo, 'switcher-heading.png');
    await page.keyboard.press('Enter');
    await expect.poll(() => activePath(page)).toBe('Markdown Tour.md');

    // Shift+Enter with another spelling of a note that exists opens that note; no "welcome 1".
    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('welcome');
    await expect(prompt.locator('.suggestion-item.mod-create')).toHaveCount(0);
    await page.keyboard.press('Shift+Enter');
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => activePath(page)).toBe('Welcome.md');
    expect(await page.evaluate(() => (window as any).app.vault.getFiles().filter((file: any) => /^welcome \d/i.test(file.name)).length)).toBe(0);

    // A name no disk would store is refused while the prompt is still there, not after the note is open.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await prompt.locator('input.prompt-input').fill('x'.repeat(300));
    await expect(prompt.locator('.suggestion-item.mod-create')).toHaveCount(0);
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('.notice').filter({ hasText: 'cannot be used' }).first()).toBeVisible();
    await expect(prompt).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    expect(await activePath(page)).toBe('Welcome.md');
    expect(problems).toEqual([]);
  });

  test('offers aliases and unresolved links, and opens in a new tab with the modifier', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await openNote(page, 'Markdown Tour');
    const prompt = page.locator('.prompt.mod-quick-switcher');
    const open = (): Promise<void> => page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));

    await open();
    await page.keyboard.type('start here');
    const alias = prompt.locator('.suggestion-item').first();
    await expect(alias.locator('.suggestion-title')).toHaveText('Start here');
    await expect(alias.locator('.suggestion-note')).toHaveText('Welcome');
    await expect(alias.locator('.suggestion-flair[aria-label="Alias"]')).toBeVisible();
    await shot(page, testInfo, 'switcher-alias.png');

    const tabs = (): Promise<number> => page.evaluate(() => {
      let count = 0;
      const app = (window as any).app;
      app.workspace.iterateRootLeaves(() => count++);
      return count;
    });
    const before = await tabs();
    if (await isPhone(page)) await alias.tap();
    else await page.keyboard.press(`${await modKey(page)}+Enter`);
    await expect.poll(() => activePath(page)).toBe('Welcome.md');
    if (!(await isPhone(page))) expect(await tabs()).toBe(before + 1);

    await open();
    await page.keyboard.type('unwritten');
    const unresolved = prompt.locator('.suggestion-item.mod-unresolved');
    await expect(unresolved.locator('.suggestion-title')).toHaveText('Unwritten Note');
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    expect(problems).toEqual([]);
  });
});

test.describe('command palette', () => {
  test('lists the commands of the context with hotkeys and runs the chosen one', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await openNote(page, 'Welcome');
    const before = await page.evaluate(() => document.body.classList.contains('theme-dark'));

    if (await isPhone(page)) await page.evaluate(() => (window as any).app.commands.executeCommandById('command-palette:open'));
    else await page.keyboard.press(`${await modKey(page)}+p`);
    const prompt = page.locator('.prompt.mod-command-palette');
    await expect(prompt).toBeVisible();
    await expect(prompt.locator('input.prompt-input')).toBeFocused();
    expect(await prompt.locator('.suggestion-item').count()).toBeGreaterThan(20);
    await shot(page, testInfo, 'palette-empty.png');

    await page.keyboard.type('toggle light');
    await expect(prompt.locator('.suggestion-item').first()).toContainText(/light/i);
    await shot(page, testInfo, 'palette-query.png');
    await page.keyboard.press('Enter');
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('theme-dark'))).toBe(!before);

    // The command just run is first the next time.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('command-palette:open'));
    await expect(prompt.locator('.suggestion-item').first()).toContainText(/light/i);
    await shot(page, testInfo, 'palette-dark.png');
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('runs editor commands on the editor it was opened from, and puts pinned commands first', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await page.evaluate(async (path) => {
      const app = (window as any).app;
      await app.vault.create(path, 'word\n');
      await app.workspace.openLinkText(path, '', false, { state: { mode: 'source' } });
    }, `Palette target ${testInfo.project.name}.md`);
    const editor = page.locator('.workspace-leaf.mod-active .cm-content');
    await expect(editor).toBeVisible();
    await page.evaluate(() => {
      const view = (window as any).app.workspace.activeEditor;
      view.editor.focus();
      view.editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    });
    const palette = page.locator('.prompt.mod-command-palette');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('command-palette:open'));
    await page.keyboard.type('toggle bold');
    await expect(palette.locator('.suggestion-item').first()).toContainText('Toggle bold');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.activeEditor?.editor?.getValue())).toContain('**word**');

    const instance = 'command-palette';
    await page.evaluate((id) => (window as any).app.internalPlugins.getPluginById(id).instance.setPinned(['app:open-settings']), instance);
    await page.evaluate(() => (window as any).app.commands.executeCommandById('command-palette:open'));
    const first = palette.locator('.suggestion-item').first();
    await expect(first).toContainText('Open settings');
    await expect(first.locator('.suggestion-flair[aria-label="Pinned"]')).toBeVisible();
    await shot(page, testInfo, 'palette-pinned.png');
    const listed = await page.evaluate((id) => (window as any).app.internalPlugins.getPluginById(id).instance.getCommands().map((command: any) => command.id), instance);
    expect(listed[0]).toBe('app:open-settings');
    expect(listed).not.toContain('command-palette:open');
    await page.keyboard.press('Escape');

    // The options page shows the pinned command and can let it go.
    await page.evaluate(() => {
      const app = (window as any).app;
      app.setting.open();
      app.setting.openTabById('command-palette');
    });
    const tab = page.locator('.vertical-tab-content');
    await expect(tab.locator('.command-palette-pinned-item')).toContainText('Open settings');
    await shot(page, testInfo, 'palette-settings.png');
    await tab.locator('.command-palette-pinned-item [aria-label="Unpin"]').click();
    await expect(tab.locator('.command-palette-pinned-item')).toHaveCount(0);
    expect(await page.evaluate((id) => (window as any).app.internalPlugins.getPluginById(id).instance.pinned, instance)).toEqual([]);
    expect(problems).toEqual([]);
  });
});

test.describe('search', () => {
  async function openSearch(page: Page, query: string): Promise<void> {
    await page.evaluate((text) => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(text), query);
    await expect(page.locator('.workspace-leaf-content[data-type="search"] input[type="search"]')).toBeVisible();
  }

  test('finds words across the vault and opens a note at the match', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await openNote(page, 'Welcome');
    await openSearch(page, 'fixture');
    const pane = page.locator('.workspace-leaf-content[data-type="search"]');
    await expect(pane.locator('.search-result-file-title').first()).toBeVisible();
    await expect(pane.locator('.search-result-file-matched-text').first()).toBeVisible();
    await shot(page, testInfo, 'search-results.png');

    await openSearch(page, 'tag:#reference');
    await expect(pane.locator('.search-result-file-title')).toHaveCount(1);
    await expect(pane.locator('.search-result-file-title .tree-item-inner')).toHaveText('Markdown Tour');
    await shot(page, testInfo, 'search-tag.png');

    // The editor shows the hit itself: the matched words flash, nothing else.
    await page.evaluate(() => (window as any).app.workspace.openLinkText('Welcome', '', false, { state: { mode: 'source' } }));
    await openSearch(page, 'line:(struck highlighted)');
    const match = pane.locator('.search-result-file-match').first();
    await expect(match).toContainText('highlighted');
    await match.locator('.search-result-file-matched-text', { hasText: 'struck' }).click();
    await expect.poll(() => activePath(page)).toBe('Markdown Tour.md');
    const flashing = page.locator('.workspace-leaf.mod-active .cm-content .is-flashing');
    await expect(flashing.first()).toBeVisible();
    expect((await flashing.allTextContents()).join('|')).toMatch(/^(struck\|highlighted|highlighted\|struck)$/);
    await shot(page, testInfo, 'search-opened.png');

    await openSearch(page, '');
    await expect(pane.locator('.search-suggest-item').first()).toBeVisible();
    await shot(page, testInfo, 'search-empty.png');
    expect(problems).toEqual([]);
  });
});

test.describe('search keeps up', () => {
  test('results follow the vault, and a query block lists them inside a note', async ({ page }, testInfo) => {
    const problems = await boot(page);
    const word = `zebracorn${testInfo.project.name}`;
    await openNote(page, 'Welcome');
    await page.evaluate((text) => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(text), word);
    const pane = page.locator('.workspace-leaf-content[data-type="search"]');
    await expect(pane.locator('.search-empty-state')).toBeVisible();

    await page.evaluate(async (text) => {
      const app = (window as any).app;
      await app.vault.create(`Live ${text}.md`, `A line about the ${text}.\n`);
      await app.vault.create(`Query ${text}.md`, '# Embedded\n\n```query\n' + text + ' -path:Query\n```\n');
    }, word);
    await expect(pane.locator('.search-result-file-title')).toHaveCount(2);
    await expect(pane.locator('.search-result-file-matched-text').first()).toHaveText(word);

    // "Copy search results" in the menu of the count puts the list of notes on the clipboard.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await pane.locator('.search-results-result-count').click();
    await page.locator('.menu .menu-item', { hasText: 'Copy search results' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`- [[Live ${word}]]\n- [[Query ${word}]]`);

    await page.evaluate(async (text) => {
      const app = (window as any).app;
      await app.workspace.openLinkText(`Query ${text}`, '', false, { state: { mode: 'preview' } });
    }, word);

    // A change made while the pane is out of sight (on a phone the drawer is closed while a note
    // is on screen) is there when the pane comes back.
    if (await isPhone(page)) {
      await expect(pane).toBeHidden();
      await page.evaluate((text) => (window as any).app.vault.create(`Later ${text}.md`, `One more ${text}.\n`), word);
      await page.waitForTimeout(900);
      await page.evaluate(() => (window as any).app.workspace.leftSplit.expand());
      await expect(pane.locator('.search-result-file-title')).toHaveCount(3);
      await page.evaluate(() => (window as any).app.workspace.leftSplit.collapse());
    }
    const block = page.locator('.workspace-leaf.mod-active .markdown-reading-view .internal-query');
    // The note written while the drawer was closed (phone) is in the block as well: it follows the vault too.
    await expect(block.locator('.search-result-file-title')).toHaveCount((await isPhone(page)) ? 2 : 1);
    await expect(block.locator('.search-result-file-title .tree-item-inner').last()).toHaveText(`Live ${word}`);
    await expect(block.locator('.search-result-file-match .search-result-file-matched-text').last()).toHaveText(word);
    await shot(page, testInfo, 'query-block.png');
    expect(problems).toEqual([]);
  });
});

test.describe('find in the reading view', () => {
  test('finds, counts and steps through the hits of a rendered note', async ({ page }, testInfo) => {
    const problems = await boot(page);
    await page.evaluate(() => (window as any).app.workspace.openLinkText('Markdown Tour', '', false, { state: { mode: 'preview' } }));
    await expect(page.locator('.workspace-leaf.mod-active .markdown-reading-view')).toBeVisible();
    // The note's own menu is the way in that needs no keyboard.
    const bar = page.locator('.workspace-leaf.mod-active .document-search-container');
    await page.locator('.workspace-leaf.mod-active .view-actions [aria-label="More options"]').click();
    await page.locator('.menu .menu-item', { hasText: 'Find in note' }).click();
    await expect(bar.locator('input')).toBeFocused();
    await bar.locator('button[aria-label="Close search"]').click();
    await expect(bar).toHaveCount(0);

    await page.evaluate(() => (window as any).app.commands.executeCommandById('editor:open-search'));
    await expect(bar.locator('input')).toBeFocused();
    await page.keyboard.type('note');
    const count = bar.locator('.document-search-count');
    await expect(count).toHaveText(/^1 of \d+$/);
    // Enter straight after the last letter searches for it; once that search is in, Enter steps on.
    await page.waitForTimeout(250);
    await page.keyboard.press('Enter');
    await expect(count).toHaveText(/^2 of \d+$/);
    const painted = await page.evaluate(() => {
      const highlights = (CSS as any).highlights;
      return highlights ? { all: highlights.has('hakdoc-find'), current: highlights.has('hakdoc-find-current') } : null;
    });
    if (painted) expect(painted.current).toBe(true);
    await shot(page, testInfo, 'find-reading.png');
    // The last hit is far down a long note: its block has to be brought in first.
    await bar.locator('button[aria-label="Previous match"]').click();
    await bar.locator('button[aria-label="Previous match"]').click();
    await expect(count).toHaveText(/^(\d+) of \1$/);
    await shot(page, testInfo, 'find-reading-last.png');
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    expect(problems).toEqual([]);
  });
});

test.describe('touch', () => {
  test('every control of the three features is a full-size target on the phone', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'phone profile only');
    const problems = await boot(page);
    await openNote(page, 'Welcome');
    /** Width and height of what a finger can hit: the element or the larger target it carries. */
    const sizes = (selectors: string[]): Promise<Record<string, [number, number, number]>> =>
      page.evaluate((list) => {
        const out: Record<string, [number, number, number]> = {};
        for (const selector of list) {
          const el = document.querySelector(selector);
          if (!el) continue;
          const own = el.getBoundingClientRect();
          const after = getComputedStyle(el, '::after');
          const grow = after.content !== 'none' && after.position === 'absolute' ? -Math.min(parseFloat(after.left) || 0, 0) * 2 : 0;
          const growY = after.content !== 'none' && after.position === 'absolute' ? -Math.min(parseFloat(after.top) || 0, 0) * 2 : 0;
          out[selector] = [Math.round(own.width + grow), Math.round(own.height + growY), parseFloat(getComputedStyle(el).fontSize)];
        }
        return out;
      }, selectors);
    const expectTargets = async (selectors: string[]): Promise<void> => {
      const measured = await sizes(selectors);
      for (const selector of selectors) {
        const size = measured[selector];
        expect(size, `${selector} is on the page`).toBeTruthy();
        expect(size![0], `${selector} width`).toBeGreaterThanOrEqual(44);
        expect(size![1], `${selector} height`).toBeGreaterThanOrEqual(44);
      }
    };
    const expectReadableFields = async (selectors: string[]): Promise<void> => {
      const measured = await sizes(selectors);
      // Below 16px iOS zooms the page when the field takes the focus.
      for (const selector of selectors) expect(measured[selector]?.[2], `${selector} font size`).toBeGreaterThanOrEqual(16);
    };

    // The sheet may fade in, but its field is in place from the first frame: a field that is
    // still travelling (or starts below the screen) when it takes the focus makes iOS pan the page.
    for (const command of ['switcher:open', 'command-palette:open']) {
      const tops = await page.evaluate(async (id) => {
        (window as any).app.commands.executeCommandById(id);
        const input = document.querySelector('.prompt input.prompt-input') as HTMLElement;
        const first = input.getBoundingClientRect().top;
        await new Promise((resolve) => setTimeout(resolve, 500));
        return [first, input.getBoundingClientRect().top];
      }, command);
      expect(Math.abs(tops[0]! - tops[1]!), `${command}: the field moved from ${tops[0]} to ${tops[1]}`).toBeLessThanOrEqual(1);
      await page.locator('.prompt .prompt-cancel-button').tap();
      await expect(page.locator('.prompt')).toHaveCount(0);
    }

    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('a');
    await expectTargets(['.prompt .suggestion-item', '.prompt .prompt-cancel-button', '.prompt .search-input-clear-button']);
    await expectReadableFields(['.prompt input.prompt-input']);
    await page.locator('.prompt .prompt-cancel-button').tap();
    await expect(page.locator('.prompt')).toHaveCount(0);

    await page.evaluate(() => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch('the'));
    const pane = '.workspace-leaf-content[data-type="search"]';
    await expect(page.locator(`${pane} .search-result-file-match`).first()).toBeVisible();
    await expectTargets([
      `${pane} .search-input-clear-button`,
      `${pane} .input-right-decorator`,
      `${pane} .search-row > .clickable-icon`,
      `${pane} .search-results-result-count`,
      `${pane} select.dropdown`,
      `${pane} .search-result-file-title`,
      `${pane} .collapse-icon`,
      `${pane} .search-result-file-match`,
    ]);
    // The sort order is a native select: iOS zooms for it exactly as for a text field.
    await expectReadableFields([`${pane} input[type="search"]`, `${pane} select.dropdown`]);
    await page.evaluate(() => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(''));
    await expect(page.locator(`${pane} .search-suggest-item`).first()).toBeVisible();
    await expectTargets([`${pane} .search-suggest-item`]);
    await shot(page, testInfo, 'search-options-phone.png');

    await page.evaluate(() => (window as any).app.workspace.openLinkText('Markdown Tour', '', false, { state: { mode: 'preview' } }));
    await page.evaluate(() => (window as any).app.commands.executeCommandById('editor:open-search'));
    await page.keyboard.type('a');
    await expect(page.locator('.document-search-count')).toHaveText(/of/);
    await expectTargets(['.document-search-button', '.document-search-close-button', '.document-search-container .search-input-clear-button']);
    await expectReadableFields(['.document-search-container input']);
    expect(problems).toEqual([]);
  });
});

test.describe('robustness', () => {
  test('long names, right-to-left names and many results keep the layout', async ({ page }, testInfo) => {
    const problems = await boot(page);
    const tag = `bulk${testInfo.project.name}`;
    const long = `${'A very long note name that goes on and on '.repeat(4)}${tag}`;
    const arabic = `ملاحظة تجريبية ${tag}`;
    await page.evaluate(
      async ({ tag, long, arabic }) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath('Bulk')) await app.vault.createFolder('Bulk');
        const writes: Array<Promise<unknown>> = [];
        for (let index = 0; index < 55; index++) writes.push(app.vault.create(`Bulk/${tag} ${String(index).padStart(2, '0')}.md`, `Entry ${index} mentions the ${tag}marker once.\n`));
        writes.push(app.vault.create(`${long}.md`, `${tag}marker in a note with a very long name. ${'word '.repeat(200)}\n`));
        writes.push(app.vault.create(`${arabic}.md`, `هذه ملاحظة تحتوي على ${tag}marker وكلمات أخرى.\n`));
        await Promise.all(writes);
        await app.workspace.openLinkText('Welcome', '', false);
      },
      { tag, long, arabic },
    );
    /** No sideways scrolling inside the element: nothing sticks out. */
    const fits = (selector: string): Promise<boolean> =>
      page.evaluate((target) => {
        const el = document.querySelector(target) as HTMLElement | null;
        return !!el && el.scrollWidth <= el.clientWidth + 1;
      }, selector);

    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type(tag);
    const rows = page.locator('.prompt.mod-quick-switcher .suggestion-item');
    await expect(rows).toHaveCount(51);
    expect(await fits('.prompt.mod-quick-switcher .prompt-results')).toBe(true);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('very long note');
    await expect(rows.first().locator('.suggestion-title')).toContainText('A very long note name');
    expect(await fits('.prompt.mod-quick-switcher .prompt-results')).toBe(true);
    await shot(page, testInfo, 'switcher-long.png');
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('ملاحظة');
    await expect(rows.first().locator('.suggestion-title')).toContainText('ملاحظة');
    await shot(page, testInfo, 'switcher-rtl.png');
    await page.keyboard.press('Escape');

    await page.evaluate((text) => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(text), `${tag}marker`);
    const pane = page.locator('.workspace-leaf-content[data-type="search"]');
    const titles = pane.locator('.search-result-file-title');
    await expect(pane.locator('.search-results-result-count')).toContainText('57 matches in 57 files');
    // The first page of groups, then the rest as the end of the list comes near.
    await expect(titles).toHaveCount(40);
    await pane.locator('.search-result-container').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(titles).toHaveCount(57);
    expect(await fits('.workspace-leaf-content[data-type="search"] .search-result-container')).toBe(true);
    await shot(page, testInfo, 'search-many.png');
    await pane.locator('.search-result-container').evaluate((el) => el.scrollTo(0, 0));
    await page.evaluate((text) => (window as any).app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(text), `${tag}marker path:long`);
    await expect(titles).toHaveCount(1);
    await shot(page, testInfo, 'search-long.png');
    expect(await fits('.workspace-leaf-content[data-type="search"] .search-result-container')).toBe(true);
    expect(problems).toEqual([]);
  });
});
