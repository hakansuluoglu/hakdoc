import { expect, test, type Page } from '@playwright/test';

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

    if (await isPhone(page)) await page.locator('.mobile-navbar-action-quick-switcher').click();
    else await page.keyboard.press(`${await modKey(page)}+o`);

    const prompt = page.locator('.prompt.mod-quick-switcher');
    await expect(prompt).toBeVisible();
    await expect(prompt.locator('input.prompt-input')).toBeFocused();
    // Recent files first: the note on screen, then the one before it.
    const titles = prompt.locator('.suggestion-item .suggestion-title');
    await expect(titles.nth(0)).toHaveText('Markdown Tour');
    await expect(titles.nth(1)).toHaveText('Welcome');
    await expect(prompt.locator('.suggestion-item.is-selected')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('switcher-empty.png') });

    await page.keyboard.type('gunluk');
    await expect(titles.first()).toHaveText('Günlük Notlar');
    await expect(prompt.locator('.suggestion-item').first().locator('.suggestion-highlight').first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('switcher-query.png') });

    await page.keyboard.press('Enter');
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => activePath(page)).toBe('Reference/Günlük Notlar.md');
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
    await page.screenshot({ path: testInfo.outputPath('switcher-create.png') });
    await create.click();
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => activePath(page)).toBe(`${name}.md`);

    await page.evaluate(() => (window as any).app.commands.executeCommandById('switcher:open'));
    await page.keyboard.type('markdown tour#lists');
    const heading = prompt.locator('.suggestion-item').first();
    await expect(heading.locator('.suggestion-title')).toContainText('Lists and tasks');
    await page.screenshot({ path: testInfo.outputPath('switcher-heading.png') });
    await page.keyboard.press('Enter');
    await expect.poll(() => activePath(page)).toBe('Markdown Tour.md');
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
    await page.screenshot({ path: testInfo.outputPath('palette-empty.png') });

    await page.keyboard.type('toggle light');
    await expect(prompt.locator('.suggestion-item').first()).toContainText(/light/i);
    await page.screenshot({ path: testInfo.outputPath('palette-query.png') });
    await page.keyboard.press('Enter');
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('theme-dark'))).toBe(!before);

    // The command just run is first the next time.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('command-palette:open'));
    await expect(prompt.locator('.suggestion-item').first()).toContainText(/light/i);
    await page.screenshot({ path: testInfo.outputPath('palette-dark.png') });
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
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
    await page.screenshot({ path: testInfo.outputPath('search-results.png') });

    await openSearch(page, 'tag:#reference');
    await expect(pane.locator('.search-result-file-title')).toHaveCount(1);
    await expect(pane.locator('.search-result-file-title .tree-item-inner')).toHaveText('Markdown Tour');
    await page.screenshot({ path: testInfo.outputPath('search-tag.png') });

    await openSearch(page, 'line:(struck highlighted)');
    await expect(pane.locator('.search-result-file-match').first()).toContainText('highlighted');
    await pane.locator('.search-result-file-match').first().click();
    await expect.poll(() => activePath(page)).toBe('Markdown Tour.md');
    await page.waitForTimeout(400);
    await page.screenshot({ path: testInfo.outputPath('search-opened.png') });

    await openSearch(page, '');
    await expect(pane.locator('.search-suggest-item').first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('search-empty.png') });
    expect(problems).toEqual([]);
  });
});
