import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Backlinks, outgoing links, outline, tags, properties, page preview and word count, driven the
// way a person uses them: on the desktop-sized profile with mouse and keyboard, on the phone-sized
// profile with touch. Every test works on notes of its own, because both projects share one vault.

type App = any;

const collectProblems = (page: Page): string[] => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`error: ${message.text()}`);
  });
  return problems;
};

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 20_000 });
}

/** Writes notes straight into the vault and waits until the index has them. */
async function createNotes(page: Page, notes: Record<string, string>): Promise<void> {
  await page.evaluate(async (files) => {
    const app: App = (window as any).app;
    for (const [path, text] of Object.entries(files)) {
      const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
      const existing = app.vault.getAbstractFileByPath(path);
      if (existing) await app.vault.modify(existing, text);
      else await app.vault.create(path, text);
    }
    await new Promise<void>((resolve) => {
      const done = (): boolean => Object.keys(files).every((path) => app.metadataCache.getCache(path)) && app.metadataCache.isCacheClean();
      const check = (): void => (done() ? resolve() : void setTimeout(check, 50));
      check();
    });
  }, notes);
}

async function openNote(page: Page, path: string, mode: 'source' | 'preview' = 'source'): Promise<void> {
  await page.evaluate(
    async ([file, viewMode]) => {
      const app: App = (window as any).app;
      await app.workspace.openLinkText(file, '', false, { state: { mode: viewMode } });
    },
    [path, mode] as const,
  );
  await expect(page.locator(`.workspace-leaf.mod-active .workspace-leaf-content[data-type="markdown"][data-mode="${mode}"]`)).toBeVisible();
}

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name === 'phone';

/** What each pane starts with; an earlier test may have left another state in the saved layout. */
const PANE_DEFAULTS: Record<string, Record<string, unknown>> = {
  outline: { followCursor: false, showSearch: false, searchQuery: '' },
  backlink: { collapseAll: false, extraContext: false, sortOrder: 'alphabetical', showSearch: false, searchQuery: '', backlinkCollapsed: false, unlinkedCollapsed: true },
  'outgoing-link': { linksCollapsed: false, unlinkedCollapsed: true },
  tag: { sortOrder: 'frequency', useHierarchy: true, showSearch: false, searchQuery: '' },
  'all-properties': { sortOrder: 'frequency', showSearch: false, searchQuery: '' },
  'file-properties': {},
};

/** Brings a side pane on screen the way a command does: its drawer opens and its tab is selected. */
async function showPane(page: Page, type: string, reset: boolean = true): Promise<void> {
  await page.evaluate(
    async ([viewType, state]) => {
      const app: App = (window as any).app;
      const leaf = app.workspace.getLeavesOfType(viewType)[0];
      if (!leaf) throw new Error(`no pane of type ${viewType}`);
      await app.workspace.revealLeaf(leaf);
      if (state) await leaf.setViewState({ type: viewType, state, active: true });
    },
    [type, reset ? PANE_DEFAULTS[type] : null] as const,
  );
  await expect(pane(page, type)).toBeVisible();
}

const pane = (page: Page, type: string) => page.locator(`.workspace-leaf-content[data-type="${type}"]`);

const serverText = async (page: Page, path: string): Promise<string> => (await page.request.get(`/api/fs/file?path=${encodeURIComponent(path)}`)).text();

/** Activates an element like a person on this device would: a tap on touch, a click with a mouse. */
async function press(target: ReturnType<Page['locator']>, testInfo: TestInfo): Promise<void> {
  if (isPhone(testInfo)) await target.tap();
  else await target.click();
}

const filler = (label: string, lines: number): string => Array.from({ length: lines }, (_, i) => `${label} line ${i + 1} with some words to fill the page.`).join('\n\n');

test.describe('outline', () => {
  test('lists the headings, jumps to them, follows typing and scrolling', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const note = `Outline ${testInfo.project.name}.md`;
    await createNotes(page, {
      [note]: `# Alpha\n\n${filler('Alpha', 12)}\n\n## Alpha one\n\n${filler('One', 12)}\n\n## Alpha *two*\n\n${filler('Two', 12)}\n\n# Beta\n\n${filler('Beta', 30)}\n\n# Gamma [[Welcome|linked]]\n\n${filler('Gamma', 30)}\n`,
    });
    await openNote(page, note);
    await showPane(page, 'outline');
    const outline = pane(page, 'outline');
    const rows = outline.locator('.tree-item-self');
    // Inline Markdown in a heading is shown as its words.
    await expect(rows).toHaveText(['Alpha', 'Alpha one', 'Alpha two', 'Beta', 'Gamma linked']);
    await expect(rows.first()).toHaveClass(/is-active/);
    await page.screenshot({ path: testInfo.outputPath('outline.png') });

    // A row is a full-size target on the phone.
    if (isPhone(testInfo)) expect((await rows.nth(3).boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await press(rows.nth(3), testInfo);
    const heading = page.locator('.workspace-leaf-content[data-type="markdown"] .cm-line', { hasText: /^# Beta$|^Beta$/ }).first();
    await expect(heading).toBeInViewport();
    await expect(rows.nth(3)).toHaveClass(/is-active/);
    if (isPhone(testInfo)) {
      // The drawer lay over the note: picking a heading puts it away.
      await expect(outline).not.toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('outline-after-tap.png') });
      await showPane(page, 'outline', false);
    }

    // Scrolling the note moves the highlight.
    await page.waitForTimeout(700);
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const view = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view;
      view.currentMode.applyScroll(0);
    });
    await expect(rows.first()).toHaveClass(/is-active/);
    await expect(rows.nth(3)).not.toHaveClass(/is-active/);

    // Typing in the body leaves the rows alone; a new heading appears without a save.
    await rows.nth(1).evaluate((el) => ((el as any).__marker = 'kept'));
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.replaceRange('typed into the body\n\n', { line: 2, ch: 0 });
    });
    await page.waitForTimeout(600);
    expect(await rows.nth(1).evaluate((el) => (el as any).__marker)).toBe('kept');
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.replaceRange('## Fresh heading\n\n', { line: 2, ch: 0 });
    });
    await expect(rows).toHaveText(['Alpha', 'Fresh heading', 'Alpha one', 'Alpha two', 'Beta', 'Gamma linked']);

    // Folding and the filter.
    await rows.first().locator('.collapse-icon').click();
    await expect(rows.filter({ hasText: 'Alpha one' })).not.toBeVisible();
    await outline.getByRole('button', { name: 'Expand all' }).click();
    await expect(rows.filter({ hasText: 'Alpha one' })).toBeVisible();
    await outline.getByRole('button', { name: 'Show search filter' }).click();
    await outline.getByRole('searchbox').fill('two');
    await expect(rows).toHaveText(['Alpha', 'Alpha two']);
    await outline.getByRole('searchbox').fill('');
    await expect(rows).toHaveCount(6);
    await page.screenshot({ path: testInfo.outputPath('outline-end.png') });

    // The reading view is jumped in and followed the same way.
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      const leaf = app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
      const state = leaf.getViewState();
      await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
    });
    if (isPhone(testInfo)) await showPane(page, 'outline', false);
    await expect(rows).toHaveCount(6);
    await press(rows.filter({ hasText: 'Gamma linked' }), testInfo);
    await expect(page.locator('.workspace-leaf-content[data-type="markdown"] .markdown-preview-view h1', { hasText: 'Gamma' })).toBeInViewport();
    await expect(rows.filter({ hasText: 'Gamma linked' })).toHaveClass(/is-active/);
    if (isPhone(testInfo)) await showPane(page, 'outline', false);
    await page.waitForTimeout(700);
    await page.locator('.workspace-leaf-content[data-type="markdown"] .markdown-preview-view').evaluate((el) => (el.scrollTop = 0));
    await expect(rows.first()).toHaveClass(/is-active/);
    await expect(rows.filter({ hasText: 'Gamma linked' })).not.toHaveClass(/is-active/);
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      const leaf = app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
      const state = leaf.getViewState();
      await leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } });
    });

    // What is typed while another pane is on show is there when the outline comes back.
    await showPane(page, 'backlink');
    await expect(outline).toBeHidden();
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.replaceRange('# Written while away\n\n', { line: 0, ch: 0 });
    });
    await page.waitForTimeout(500);
    await showPane(page, 'outline', false);
    await expect(rows.first()).toHaveText('Written while away');
    await expect(rows).toHaveCount(7);
    expect(problems).toEqual([]);
  });

  test('moves a section with the keyboard and with the menu, and the note is saved', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const note = `Outline move ${testInfo.project.name}.md`;
    await createNotes(page, { [note]: '# One\n\none text\n\n# Two\n\ntwo text\n\n## Two sub\n\nsub text\n\n# Three\n\nthree text\n' });
    await openNote(page, note);
    await showPane(page, 'outline');
    const rows = pane(page, 'outline').locator('.tree-item-self');
    await expect(rows).toHaveText(['One', 'Two', 'Two sub', 'Three']);

    if (isPhone(testInfo)) {
      // Touch: a long press opens the row's menu.
      const box = await restingBox(page, rows.nth(1));
      const client = await page.context().newCDPSession(page);
      const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForTimeout(650);
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.screenshot({ path: testInfo.outputPath('outline-menu.png') });
      await page.locator('.menu .menu-item', { hasText: 'Move section up' }).tap();
    } else {
      await rows.nth(1).focus();
      await page.keyboard.press('Alt+ArrowUp');
    }
    await expect(rows).toHaveText(['Two', 'Two sub', 'One', 'Three']);
    await expect.poll(() => serverText(page, note), { timeout: 10_000 }).toBe('# Two\n\ntwo text\n\n## Two sub\n\nsub text\n\n# One\n\none text\n\n# Three\n\nthree text\n');

    if (!isPhone(testInfo)) {
      // The moved heading kept the keyboard: it can be moved on, past the next section.
      await page.keyboard.press('Alt+ArrowDown');
      await expect(rows).toHaveText(['One', 'Two', 'Two sub', 'Three']);
      await page.keyboard.press('Alt+ArrowDown');
      await expect(rows).toHaveText(['One', 'Three', 'Two', 'Two sub']);
      // Arrow keys walk the rows, Enter jumps.
      await page.keyboard.press('ArrowUp');
      await expect(rows.nth(1)).toBeFocused();
      // Dragging a heading onto the upper half of another puts its section before it.
      await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: 40, y: 3 } });
      await expect(rows).toHaveText(['Two', 'Two sub', 'One', 'Three']);
    }
    expect(problems).toEqual([]);
  });
});

test.describe('backlinks', () => {
  test('shows linked mentions with their context and opens them', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const target = `Hub ${key}.md`;
    await createNotes(page, {
      [target]: `---\naliases: [Central ${key}]\n---\n# Hub\n\nThe hub note.\n`,
      [`Links/First ${key}.md`]: `# First\n\n- A list item that points at [[Hub ${key}]] in **bold** company\n\nAnother line, [[Hub ${key}|again]] and [[Hub ${key}#Hub]].\n`,
      [`Links/Second ${key}.md`]: `---\nrelated: "[[Hub ${key}]]"\n---\nSecond has it in a property.\n`,
      [`Links/Third ${key}.md`]: `Third only talks about Hub ${key} and about central ${key} without linking.\n\nAnd here is \`Hub ${key}\` in code, and [[Welcome]].\n`,
    });
    await openNote(page, target);
    await showPane(page, 'backlink');
    const backlinks = pane(page, 'backlink');
    const files = backlinks.locator('.search-result-container').first().locator('.search-result-file-title');
    await expect(files.locator('.tree-item-inner')).toHaveText([`First ${key}`, `Second ${key}`]);
    await expect(backlinks.locator('.backlink-pane > .tree-item-self').first().locator('.tree-item-flair')).toHaveText('4');
    const matches = backlinks.locator('.search-result-container').first().locator('.search-result-file-match');
    await expect(matches).toHaveCount(3);
    // The list marker is gone, the link shows its text and is the highlighted part.
    await expect(matches.nth(0)).toHaveText(`A list item that points at Hub ${key} in bold company`);
    await expect(matches.nth(0).locator('.search-result-file-matched-text')).toHaveText(`Hub ${key}`);
    await expect(matches.nth(0).locator('strong')).toHaveText('bold');
    await expect(matches.nth(1).locator('.search-result-file-matched-text')).toHaveText(['again', `Hub ${key} > Hub`]);
    await expect(matches.nth(2)).toHaveText(`related: Hub ${key}`);
    await expect(matches.nth(2).locator('.search-result-file-matched-text')).toHaveText(`Hub ${key}`);
    await page.screenshot({ path: testInfo.outputPath('backlinks.png') });

    // Unlinked mentions are looked up when the section is unfolded.
    const unlinkedHeader = backlinks.getByRole('button', { name: 'Unlinked mentions' });
    await press(unlinkedHeader, testInfo);
    const unlinked = backlinks.locator('.search-result-container').nth(1);
    await expect(unlinked.locator('.search-result-file-title .tree-item-inner')).toHaveText([`Third ${key}`]);
    const mentions = unlinked.locator('.search-result-file-match');
    // The name and the alias, whatever their case; not the one inside code.
    await expect(mentions).toHaveCount(2);
    await expect(mentions.nth(0).locator('.search-result-file-matched-text')).toHaveText(`Hub ${key}`);
    await expect(mentions.nth(1).locator('.search-result-file-matched-text')).toHaveText(`central ${key}`);
    await page.screenshot({ path: testInfo.outputPath('backlinks-unlinked.png') });
    const linkButton = mentions.nth(1).getByRole('button', { name: 'Turn this mention into a link' });
    if (isPhone(testInfo)) expect((await linkButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await press(linkButton, testInfo);
    await expect.poll(() => serverText(page, `Links/Third ${key}.md`), { timeout: 10_000 }).toContain(`about [[Hub ${key}|central ${key}]] without linking`);
    await expect(mentions).toHaveCount(1);
    // The new link becomes a linked mention.
    await expect(files.locator('.tree-item-inner')).toHaveText([`First ${key}`, `Second ${key}`, `Third ${key}`]);

    // A hit opens its note at the line.
    if (isPhone(testInfo)) {
      await press(matches.nth(0), testInfo);
      await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`First ${key}`);
      await expect(backlinks).not.toBeVisible();
    } else {
      // By keyboard: from the section header down to the note and its first hit, Enter opens it.
      await backlinks.getByRole('button', { name: 'Linked mentions', exact: true }).focus();
      await page.keyboard.press('ArrowDown');
      await expect(files.nth(0)).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(matches.nth(0)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`First ${key}`);
      // The pane follows: the note that is open now has other backlinks.
      await expect(backlinks).toBeVisible();
      await expect(files).toHaveCount(0);
    }
    expect(problems).toEqual([]);
  });
});

test.describe('backlinks toolbar', () => {
  test('collapses, sorts and filters the results', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const target = `Sorted ${key}.md`;
    await createNotes(page, { [target]: '# Sorted\n' });
    // Created one after the other, so that the times differ.
    for (const [name, line] of [
      ['Bravo', 'bravo speaks of pineapples and [[Sorted KEY]]'],
      ['Alpha', 'alpha has **bold** words around [[Sorted KEY|the sorted one]]'],
      ['Charlie', 'charlie only links: [[Sorted KEY]]'],
    ] as const) {
      await createNotes(page, { [`Sort/${name} ${key}.md`]: `${line.replace('KEY', key)}\n` });
      await page.waitForTimeout(30);
    }
    await openNote(page, target);
    await showPane(page, 'backlink');
    const backlinks = pane(page, 'backlink');
    const names = backlinks.locator('.search-result-container').first().locator('.search-result-file-title .tree-item-inner');
    const matches = backlinks.locator('.search-result-container').first().locator('.search-result-file-match');
    await expect(names).toHaveText([`Alpha ${key}`, `Bravo ${key}`, `Charlie ${key}`]);

    // Sort order, through the menu.
    await backlinks.getByRole('button', { name: 'Change sort order' }).click();
    await press(page.locator('.menu .menu-item', { hasText: 'File name (Z to A)' }), testInfo);
    await expect(names).toHaveText([`Charlie ${key}`, `Bravo ${key}`, `Alpha ${key}`]);
    await backlinks.getByRole('button', { name: 'Change sort order' }).click();
    await press(page.locator('.menu .menu-item', { hasText: 'Created time (old to new)' }), testInfo);
    await expect(names).toHaveText([`Bravo ${key}`, `Alpha ${key}`, `Charlie ${key}`]);

    // Collapse all, then open one again.
    await expect(matches.first()).toBeVisible();
    const collapse = backlinks.getByRole('button', { name: 'Collapse results' });
    await collapse.click();
    await expect(collapse).toHaveAttribute('aria-pressed', 'true');
    await expect(backlinks.locator('.search-result-file-match:visible')).toHaveCount(0);
    await backlinks.locator('.search-result-file-title').first().locator('.collapse-icon').click();
    await expect(backlinks.locator('.search-result-file-match:visible')).toHaveCount(1);
    await collapse.click();
    await expect(backlinks.locator('.search-result-file-match:visible')).toHaveCount(3);

    // More context adds the lines around the hit.
    await backlinks.getByRole('button', { name: 'Show more context' }).click();
    await backlinks.getByRole('button', { name: 'Show more context' }).click();

    // The filter looks at the note's name and at the line as it is shown.
    await backlinks.getByRole('button', { name: 'Show search filter' }).click();
    const filter = backlinks.getByRole('searchbox');
    await filter.fill('pineapples');
    await expect(names).toHaveText([`Bravo ${key}`]);
    await filter.fill('bold words');
    await expect(names).toHaveText([`Alpha ${key}`]);
    await filter.fill('charlie');
    await expect(names).toHaveText([`Charlie ${key}`]);
    await filter.fill('nothing like this');
    await expect(names).toHaveCount(0);
    await expect(backlinks.locator('.search-result-container').first().locator('.search-empty-state')).toHaveText('Nothing matches the filter.');
    await page.screenshot({ path: testInfo.outputPath('backlinks-filter.png') });
    await filter.fill('');
    await expect(names).toHaveCount(3);
    expect(problems).toEqual([]);
  });
});

test.describe('following the active note', () => {
  test('every pane ends on the last note when notes are opened in quick succession', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const notes: Record<string, string> = {};
    for (const name of ['Rapid one', 'Rapid two', 'Rapid three']) {
      notes[`${name} ${key}.md`] = `---\nrapid${key}: ${name}\n---\n# Heading of ${name}\n\nLinks to [[Target of ${name} ${key}]].\n`;
      notes[`Linker of ${name} ${key}.md`] = `Points at [[${name} ${key}]].\n`;
    }
    await createNotes(page, notes);
    for (const type of ['outline', 'backlink', 'outgoing-link', 'file-properties']) await showPane(page, type);
    await page.evaluate((suffix) => {
      const app: App = (window as any).app;
      // Not awaited: the next note is asked for while the one before is still loading.
      for (const name of ['Rapid one', 'Rapid two', 'Rapid three', 'Rapid one', 'Rapid three']) void app.workspace.openLinkText(`${name} ${suffix}`, '', false);
    }, key);
    await expect(page.locator('.workspace-leaf.mod-active .view-header-title, .mod-root .workspace-leaf.mod-active .view-header-title').first()).toBeAttached();
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.basename)).toBe(`Rapid three ${key}`);
    await page.waitForTimeout(800);
    const text = (type: string, selector: string) => page.locator(`.workspace-leaf-content[data-type="${type}"] ${selector}`);
    await expect(text('outline', '.tree-item-self')).toHaveText(['Heading of Rapid three']);
    await expect(text('backlink', '.search-result-file-title .tree-item-inner')).toHaveText([`Linker of Rapid three ${key}`]);
    await expect(text('outgoing-link', '.outgoing-link-item .tree-item-inner-text')).toHaveText([`Target of Rapid three ${key}`]);
    await expect(text('file-properties', `.metadata-property[data-property-key="rapid${key}"] .metadata-property-value`)).toContainText('Rapid three');
    expect(problems).toEqual([]);
  });
});

test.describe('backlinks in document', () => {
  test('lists the backlinks under the text of the note, in the editor and in the reading view', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const note = `Footer ${key}.md`;
    await createNotes(page, {
      [note]: `# Footer\n\nA short note.\n`,
      [`Footer linker ${key}.md`]: `This one links to [[Footer ${key}]].\n`,
    });
    await openNote(page, note);
    const footer = page.locator('.workspace-leaf.mod-active .embedded-backlinks');
    await expect(footer).toBeHidden();
    await page.evaluate(() => (window as any).app.commands.executeCommandById('backlink:toggle-backlinks-in-document'));
    await expect(footer.locator('.search-result-file-title .tree-item-inner')).toHaveText([`Footer linker ${key}`]);
    await expect(footer.locator('.search-result-file-match')).toHaveText([`This one links to Footer ${key}.`]);
    // Right under the text, not below the room the editor keeps free under the last line.
    const lastLine = page.locator('.workspace-leaf.mod-active .cm-content .cm-line').last();
    const gap = (await footer.locator('.nav-header').boundingBox())!.y - ((await lastLine.boundingBox())!.y + (await lastLine.boundingBox())!.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(120);
    await page.screenshot({ path: testInfo.outputPath('footer-editor.png') });

    // The reading view has it too.
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      const leaf = app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
      const state = leaf.getViewState();
      await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
    });
    const readingFooter = page.locator('.workspace-leaf.mod-active .markdown-preview-view .embedded-backlinks');
    await expect(readingFooter.locator('.search-result-file-title .tree-item-inner')).toHaveText([`Footer linker ${key}`]);
    await expect(readingFooter).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('footer-reading.png') });

    // A hit opens the linking note.
    await press(readingFooter.locator('.search-result-file-match'), testInfo);
    await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`Footer linker ${key}`);

    // And it goes away again.
    await openNote(page, note, 'preview');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('backlink:toggle-backlinks-in-document'));
    await expect(page.locator('.workspace-leaf.mod-active .embedded-backlinks')).toBeHidden();
    expect(problems).toEqual([]);
  });
});

/** A long press with one finger at the middle of the element. */
/** Where the element is once it has stopped moving: a drawer that is still sliding in carries its rows with it. */
async function restingBox(page: Page, target: ReturnType<Page['locator']>): Promise<{ x: number; y: number; width: number; height: number }> {
  let last = (await target.boundingBox())!;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(50);
    const box = (await target.boundingBox())!;
    if (box.x === last.x && box.y === last.y && box.width === last.width) return box;
    last = box;
  }
  return last;
}

async function longPress(page: Page, target: ReturnType<Page['locator']>): Promise<void> {
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = await restingBox(page, target);
  const client = await page.context().newCDPSession(page);
  const point = { x: Math.round(box.x + Math.min(box.width / 2, 40)), y: Math.round(box.y + box.height / 2) };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(650);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}

test.describe('outgoing links', () => {
  test('lists the links of the note as it is typed, and links a mentioned note', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const note = `Source ${key}.md`;
    await createNotes(page, {
      [`Deep/Folder/Destination ${key}.md`]: '# Destination\n',
      [`Other ${key}.md`]: `---\naliases: [Otter ${key}]\n---\n# Other\n`,
      [note]: `Go to [[Destination ${key}]], twice: [[Destination ${key}#Destination]].\n\nMissing: [[Nowhere ${key}]].\n\nThis mentions Other ${key} and the otter ${key} by alias.\n`,
    });
    await openNote(page, note);
    await showPane(page, 'outgoing-link');
    const outgoing = pane(page, 'outgoing-link');
    const items = outgoing.locator('.outgoing-link-item');
    await expect(items.locator('.tree-item-inner-text')).toHaveText([`Destination ${key}`, `Nowhere ${key}`]);
    await expect(items.nth(0).locator('.tree-item-inner-subtext')).toHaveText('Deep/Folder');
    await expect(items.nth(0).locator('.tree-item-flair')).toHaveText('2');
    await expect(items.nth(1)).toHaveClass(/is-unresolved/);
    await expect(items.nth(1)).toHaveAttribute('aria-label', /Not created yet/);

    // A link typed into the note shows up without a save.
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.replaceRange('See also [[Welcome]].\n\n', { line: 0, ch: 0 });
    });
    await expect(items.locator('.tree-item-inner-text')).toHaveText(['Welcome', `Destination ${key}`, `Nowhere ${key}`]);
    await page.screenshot({ path: testInfo.outputPath('outgoing.png') });

    // Unlinked mentions: names and aliases of other notes in this note's text.
    await press(outgoing.getByRole('button', { name: 'Unlinked mentions' }), testInfo);
    const unlinked = outgoing.locator('.search-result-container').nth(1);
    await expect(unlinked.locator('.search-result-file-title .tree-item-inner')).toHaveText([`Other ${key}`]);
    const mentions = unlinked.locator('.search-result-file-match');
    await expect(mentions.locator('.search-result-file-matched-text')).toHaveText([`Other ${key}`, `otter ${key}`]);
    await page.screenshot({ path: testInfo.outputPath('outgoing-unlinked.png') });
    await press(mentions.nth(0).getByRole('button', { name: 'Turn this mention into a link' }), testInfo);
    await expect(items.locator('.tree-item-inner-text')).toHaveText(['Welcome', `Destination ${key}`, `Other ${key}`, `Nowhere ${key}`]);
    await expect(mentions.locator('.search-result-file-matched-text')).toHaveText([`otter ${key}`]);
    await expect.poll(() => serverText(page, note), { timeout: 10_000 }).toContain(`This mentions [[Other ${key}]] and the otter ${key} by alias.`);

    // A resolved link opens its note.
    await press(items.nth(1), testInfo);
    await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`Destination ${key}`);
    expect(problems).toEqual([]);
  });
});

test.describe('tags', () => {
  test('shows every tag with its count, nested tags as a tree, and searches for a tag', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    await createNotes(page, {
      [`Tags/One ${key}.md`]: `---\ntags: [zz-${key}/alpha, zz-${key}/beta/deep]\n---\nBody with #zz-${key}/alpha again and #solo-${key}.\n`,
      [`Tags/Two ${key}.md`]: `Only #zz-${key}/alpha here, and #Solo-${key}.\n`,
    });
    await showPane(page, 'tag');
    const tags = pane(page, 'tag');
    // No view header and no view content in this pane.
    await expect(tags.locator('.view-header, .view-content')).toHaveCount(0);
    const row = (tag: string) => tags.locator(`.tree-item-self[data-tag="${tag}"]`);
    await expect(row(`zz-${key}`).locator('.tag-pane-tag-count')).toHaveText('2');
    await expect(row(`zz-${key}/alpha`).locator('.tag-pane-tag-count')).toHaveText('2');
    await expect(row(`zz-${key}/beta/deep`).locator('.tag-pane-tag-count')).toHaveText('1');
    // The two spellings of the same tag are one row.
    await expect(row(`solo-${key}`).locator('.tag-pane-tag-count')).toHaveText('2');
    await expect(row(`zz-${key}/alpha`).locator('.tag-pane-tag-parent')).toBeHidden();
    await expect(row(`zz-${key}/alpha`).locator('span.tree-item-inner-text')).toHaveText('alpha');
    await page.screenshot({ path: testInfo.outputPath('tags.png') });

    // Fold the parent.
    await row(`zz-${key}`).locator('.collapse-icon').click();
    await expect(row(`zz-${key}/alpha`)).toBeHidden();
    await row(`zz-${key}`).locator('.collapse-icon').click();
    await expect(row(`zz-${key}/alpha`)).toBeVisible();

    // Flat list: only tags that are used, with their whole path.
    await tags.getByRole('button', { name: 'Show nested tags' }).click();
    await expect(row(`zz-${key}`)).toHaveCount(0);
    await expect(row(`zz-${key}/alpha`).locator('.tag-pane-tag-parent')).toHaveText(`zz-${key}/`);
    await tags.getByRole('button', { name: 'Show nested tags' }).click();

    // Sort by name through the menu.
    await tags.getByRole('button', { name: 'Change sort order' }).click();
    await page.locator('.menu .menu-item', { hasText: 'Tag name (A to Z)' }).click();
    const names = await tags.locator('.tag-container > div > .tree-item > .tree-item-self').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tag ?? ''));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })));

    // The filter keeps the parents of what it finds.
    await tags.getByRole('button', { name: 'Show search filter' }).click();
    await tags.getByRole('searchbox').fill(`${key}/beta`);
    await expect(tags.locator('.tree-item-self')).toHaveCount(3);
    await tags.getByRole('searchbox').press('Escape');
    await tags.getByRole('searchbox').press('Escape');
    await expect(tags.getByRole('searchbox')).toBeHidden();

    // Without the search plugin a tag says why nothing opens; with it, the tag is searched for. The
    // search plugin is another unit's: both cases are played by a stand-in, so that this test says
    // the same whether or not that plugin is part of the build.
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const original = app.internalPlugins.getEnabledPluginById.bind(app.internalPlugins);
      (window as any).searched = [];
      (window as any).searchPlugin = null;
      app.internalPlugins.getEnabledPluginById = (id: string) => (id === 'global-search' ? (window as any).searchPlugin : original(id));
    });
    await press(row(`solo-${key}`), testInfo);
    await expect(page.locator('.notice', { hasText: 'Search core plugin' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).searched)).toEqual([]);
    await page.evaluate(() => {
      (window as any).searchPlugin = {
        openGlobalSearch: (query: string) => (window as any).searched.push(query),
        getGlobalSearchQuery: () => (window as any).searched.at(-1) ?? '',
      };
    });
    await press(row(`zz-${key}/alpha`), testInfo);
    expect(await page.evaluate(() => (window as any).searched)).toEqual([`tag:#zz-${key}/alpha`]);
    if (!isPhone(testInfo)) {
      // With the modifier the tag is added to the query that is there.
      // (Dispatched, because the emulated platform and the machine's own disagree on which key that is,
      // and a real Ctrl-click on a Mac is a right click.)
      await row(`solo-${key}`).evaluate((el) => {
        const mac = document.body.classList.contains('mod-macos');
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: mac, ctrlKey: !mac }));
      });
      expect(await page.evaluate(() => (window as any).searched.at(-1))).toBe(`tag:#zz-${key}/alpha tag:#solo-${key}`);
    }
    expect(problems).toEqual([]);
  });
});

test.describe('properties', () => {
  test('the file properties pane edits the note, the all properties pane renames and retypes', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const note = `Props/Card ${key}.md`;
    await createNotes(page, {
      [note]: `---\nprio${key}: 3\nflag${key}: false\n---\n# Card\n\nBody stays.\n`,
      [`Props/Other ${key}.md`]: `---\nprio${key}: 5\nkeep${key}: yes\n---\nOther body.\n`,
      [`Props/Clash ${key}.md`]: `---\nprio${key}: 1\nrank${key}: 9\n---\nClash body.\n`,
    });
    await openNote(page, note);
    await showPane(page, 'file-properties');
    const fileProps = pane(page, 'file-properties');
    const property = (name: string) => fileProps.locator(`.metadata-property[data-property-key="${name}"]`);
    await expect(property(`prio${key}`).locator('input.metadata-input-number')).toHaveValue('3');
    await expect(property(`flag${key}`).locator('input[type="checkbox"]')).not.toBeChecked();
    await page.screenshot({ path: testInfo.outputPath('file-properties.png') });

    // Ticking the box in the pane changes the open note, which is then saved.
    await press(property(`flag${key}`).locator('input[type="checkbox"]'), testInfo);
    await expect.poll(() => serverText(page, note), { timeout: 10_000 }).toContain(`flag${key}: true`);
    expect(await serverText(page, note)).toContain('Body stays.');

    // A property typed into the note appears in the pane without a save.
    if (isPhone(testInfo)) await showPane(page, 'file-properties');
    await page.evaluate((name) => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.replaceRange(`typed${name}: hello\n`, { line: 1, ch: 0 });
    }, key);
    await expect(property(`typed${key}`)).toBeVisible();

    // All properties: type icon, count, rename across the vault.
    await showPane(page, 'all-properties');
    const all = pane(page, 'all-properties');
    const allRow = (name: string) => all.locator(`.tree-item-self[data-property="${name}"]`);
    await expect(allRow(`prio${key}`).locator('.tree-item-flair')).toHaveText('3');
    await expect(allRow(`prio${key}`)).toHaveAttribute('aria-label', new RegExp(`prio${key}, Number, 3 notes`));
    await page.screenshot({ path: testInfo.outputPath('all-properties.png') });

    if (isPhone(testInfo)) await longPress(page, allRow(`prio${key}`));
    else await allRow(`prio${key}`).click({ button: 'right' });
    await page.screenshot({ path: testInfo.outputPath('all-properties-menu.png') });
    await press(page.locator('.menu .menu-item', { hasText: 'Rename' }), testInfo);
    const dialog = page.locator('.modal');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'New name' }).fill(`rank${key}`);
    await page.screenshot({ path: testInfo.outputPath('all-properties-rename.png') });
    await press(dialog.getByRole('button', { name: 'Rename' }), testInfo);
    await expect(page.locator('.notice', { hasText: 'Renamed the property in 2 notes' })).toBeVisible();
    await expect(page.locator('.notice', { hasText: '1 note was left alone' })).toBeVisible();
    // The open note was changed through its editor, the closed one in the vault; the clash is untouched.
    await expect.poll(() => serverText(page, note), { timeout: 10_000 }).toContain(`rank${key}: 3`);
    expect(await serverText(page, `Props/Other ${key}.md`)).toBe(`---\nrank${key}: 5\nkeep${key}: yes\n---\nOther body.\n`);
    expect(await serverText(page, `Props/Clash ${key}.md`)).toContain(`prio${key}: 1`);
    await expect(allRow(`rank${key}`).locator('.tree-item-flair')).toHaveText('3');

    // Another type for a property.
    if (isPhone(testInfo)) await longPress(page, allRow(`keep${key}`));
    else await allRow(`keep${key}`).click({ button: 'right' });
    await press(page.locator('.menu .menu-item', { hasText: 'Checkbox' }), testInfo);
    await expect(allRow(`keep${key}`)).toHaveAttribute('aria-label', /Checkbox/);
    expect(await page.evaluate((name) => (window as any).app.metadataTypeManager.getAssignedWidget(`keep${name}`), key)).toBe('checkbox');
    expect(problems).toEqual([]);
  });
});

test.describe('page preview', () => {
  test('previews the linked note: hover with a mouse, long press on touch', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const note = `Preview source ${key}.md`;
    await createNotes(page, {
      [`Preview target ${key}.md`]: `---\ntags: [x]\n---\n# Top\n\nIntro of the target with a link to [[Preview deeper ${key}]].\n\n## Part\n\nOnly this part.\n\n## After\n\nNot this.\n\n${filler('Long', 150)}\n`,
      [`Preview deeper ${key}.md`]: '# Deeper\n\nThe innermost note.\n',
      [note]: `Whole note: [[Preview target ${key}]]\n\nOne part: [[Preview target ${key}#Part]]\n\nMissing: [[Preview missing ${key}]]\n`,
    });
    await openNote(page, note, 'preview');
    const links = page.locator('.workspace-leaf.mod-active .markdown-preview-view a.internal-link');
    await expect(links).toHaveCount(3);

    if (isPhone(testInfo)) {
      // A tap follows the link, so the preview is on the long press, as a sheet.
      await longPress(page, links.nth(1));
      const sheet = page.locator('.modal.mod-page-preview');
      await expect(sheet).toBeVisible();
      await expect(sheet.locator('.modal-title')).toHaveText(`Preview target ${key} > Part`);
      await expect(sheet.locator('.markdown-preview-view')).toContainText('Only this part.');
      await expect(sheet.locator('.markdown-preview-view')).not.toContainText('Not this.');
      await page.screenshot({ path: testInfo.outputPath('preview-sheet.png') });
      // Still on the note the press was made in.
      await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`Preview source ${key}`);
      await sheet.getByRole('button', { name: 'Open', exact: true }).tap();
      await expect(sheet).toBeHidden();
      await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`Preview target ${key}`);
      expect(problems).toEqual([]);
      return;
    }

    // Reading view: hovering is enough.
    await links.nth(0).hover();
    const popover = page.locator('.popover.hover-popover');
    await expect(popover).toHaveCount(1);
    await expect(popover.locator('.markdown-embed.is-loaded .markdown-preview-view.markdown-rendered')).toContainText('Intro of the target');
    await expect(popover.locator('.inline-title')).toHaveText(`Preview target ${key}`);
    // Frontmatter is not part of a preview.
    await expect(popover).not.toContainText('tags:');
    await page.screenshot({ path: testInfo.outputPath('preview-popover.png') });

    // A long note is rendered in parts as the preview is scrolled.
    await expect(popover).not.toContainText('Long line 150');
    await popover.locator('.markdown-embed-content').first().evaluate((el) => (el.scrollTop = el.scrollHeight));
    await popover.locator('.markdown-embed-content').first().evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(popover).toContainText('Long line 60');

    // Moving into the popover keeps it; a link inside it opens a second one on top.
    await popover.locator('.markdown-embed-content').first().evaluate((el) => (el.scrollTop = 0));
    const inner = popover.locator('a.internal-link').first();
    await inner.hover();
    await expect(popover).toHaveCount(2);
    await expect(popover.nth(1)).toContainText('The innermost note.');
    await page.screenshot({ path: testInfo.outputPath('preview-nested.png') });
    await popover.nth(1).hover();
    await page.waitForTimeout(500);
    await expect(popover).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);

    // A heading link previews that section only; a missing note says so.
    await links.nth(1).hover();
    await expect(popover).toContainText('Only this part.');
    await expect(popover).not.toContainText('Not this.');
    await page.mouse.move(8, 600);
    await expect(popover).toHaveCount(0);
    await links.nth(2).hover();
    await expect(popover).toContainText('is not created yet');
    await page.mouse.move(8, 600);
    await expect(popover).toHaveCount(0);

    // The link button of the popover opens the note.
    await links.nth(0).hover();
    await popover.getByRole('button', { name: 'Open this note' }).click();
    await expect(page.locator('.workspace-leaf.mod-active .view-header-title')).toHaveText(`Preview target ${key}`);
    await expect(popover).toHaveCount(0);

    // The editor asks for the modifier key: nothing without it, the preview with it. The app decides
    // from the platform it sees which key that is.
    const mod = (await page.evaluate(() => document.body.classList.contains('mod-macos'))) ? 'Meta' : 'Control';
    await openNote(page, note, 'source');
    const editorLink = page.locator('.workspace-leaf.mod-active .cm-content .cm-hmd-internal-link, .workspace-leaf.mod-active .cm-content .cm-underline').first();
    await editorLink.hover();
    await page.waitForTimeout(700);
    await expect(popover).toHaveCount(0);
    // Pressing the key while the pointer rests on the link is enough.
    await page.keyboard.down(mod);
    await expect(popover).toHaveCount(1);
    await page.keyboard.up(mod);
    await expect(popover).toContainText('Intro of the target');
    await page.mouse.move(8, 600);
    await expect(popover).toHaveCount(0);

    // The side panes are hover sources too, with the same rule.
    await openNote(page, `Preview target ${key}.md`, 'source');
    await showPane(page, 'backlink');
    const title = pane(page, 'backlink').locator('.search-result-file-title').first();
    await page.keyboard.down(mod);
    await title.hover();
    await expect(popover).toHaveCount(1);
    await page.keyboard.up(mod);
    await expect(popover).toContainText('Whole note');
    expect(problems).toEqual([]);
  });

  test('the modifier requirement can be switched per source in the settings', async ({ page }, testInfo) => {
    test.skip(isPhone(testInfo), 'hover needs a mouse');
    const problems = collectProblems(page);
    await boot(page);
    const key = testInfo.project.name;
    const note = `Preview option ${key}.md`;
    await createNotes(page, { [note]: 'A link to [[Welcome]].\n' });
    await openNote(page, note, 'preview');
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      await app.internalPlugins.plugins['page-preview'].instance.setRequiresMod('preview', true);
    });
    const link = page.locator('.workspace-leaf.mod-active .markdown-preview-view a.internal-link').first();
    await link.hover();
    await page.waitForTimeout(700);
    await expect(page.locator('.popover.hover-popover')).toHaveCount(0);
    expect(JSON.parse(await serverText(page, '.obsidian/page-preview.json'))).toEqual({ preview: true });
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      await app.internalPlugins.plugins['page-preview'].instance.setRequiresMod('preview', false);
    });
    await page.mouse.move(8, 600);
    await link.hover();
    await expect(page.locator('.popover.hover-popover')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.popover.hover-popover')).toHaveCount(0);

    // A pane that reports a hover under one of the reference's source ids without registering it
    // gets the reference's rule: the file explorer asks for the modifier.
    const trigger = async (modifier: boolean): Promise<void> => {
      await page.evaluate((held) => {
        const app: App = (window as any).app;
        const targetEl = document.querySelector('.workspace-leaf.mod-active .markdown-preview-view a.internal-link') as HTMLElement;
        const mac = document.body.classList.contains('mod-macos');
        const event = new MouseEvent('mouseover', { bubbles: true, metaKey: held && mac, ctrlKey: held && !mac });
        app.workspace.trigger('hover-link', { event, source: 'file-explorer', hoverParent: { hoverPopover: null }, targetEl, linktext: 'Welcome', sourcePath: '' });
      }, modifier);
    };
    await page.mouse.move(8, 600);
    await trigger(false);
    await page.waitForTimeout(600);
    await expect(page.locator('.popover.hover-popover')).toHaveCount(0);
    await trigger(true);
    await expect(page.locator('.popover.hover-popover')).toHaveCount(1);
    expect(problems).toEqual([]);
  });
});

test.describe('word count', () => {
  test('counts the note and the selection', async ({ page }, testInfo) => {
    const problems = collectProblems(page);
    await boot(page);
    const note = `Count ${testInfo.project.name}.md`;
    await createNotes(page, { [note]: '---\ntitle: not counted\n---\nOne two three four five.\n\nSix seven.\n' });
    await openNote(page, note);

    if (isPhone(testInfo)) {
      // No status bar on a touch screen: the count is the last line of the note's menu.
      await expect(page.locator('.status-bar')).toBeHidden();
      await page.locator('.workspace-leaf.mod-active .view-actions [aria-label="More options"]').tap();
      await expect(page.locator('.menu .menu-item', { hasText: '7 words · 34 characters' })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('word-count-menu.png') });
      expect(problems).toEqual([]);
      return;
    }

    const item = page.locator('.status-bar .status-bar-item.plugin-word-count');
    await expect(item.locator('.status-bar-item-segment')).toHaveText(['7 words', '34 characters']);
    // Typing updates it.
    await page.locator('.workspace-leaf.mod-active .cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Eight nine');
    await expect(item.locator('.status-bar-item-segment')).toHaveText(['9 words', '44 characters']);
    // A selection is counted instead of the note.
    await page.evaluate(() => {
      const app: App = (window as any).app;
      const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
      editor.setSelection({ line: 3, ch: 0 }, { line: 3, ch: 13 });
    });
    await expect(item.locator('.status-bar-item-segment')).toHaveText(['3 words', '13 characters']);
    await expect(item).toHaveAttribute('aria-label', '3 words, 13 characters selected');
    await page.screenshot({ path: testInfo.outputPath('word-count.png') });
    // A view that is not a note has no count.
    await page.evaluate(async () => {
      const app: App = (window as any).app;
      await app.workspace.getLeaf('tab').setViewState({ type: 'empty', active: true });
    });
    await expect(item).toBeHidden();
    expect(problems).toEqual([]);
  });
});
