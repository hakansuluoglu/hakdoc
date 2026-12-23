// The file explorer and the bookmarks pane in the built app, driven the way a user drives them:
// mouse and keyboard on the desktop project, touch on the phone project. One server and one vault
// copy serve both projects, so every test names its files after its project.
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any */

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name === 'phone';

/** Console errors, page errors and failed requests of a page; a test ends with `expect(problems).toEqual([])`. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`error: ${message.text()}`);
  });
  return problems;
}

async function boot(page: Page, testInfo: TestInfo, timeout: number = 30_000): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout });
  // Every test starts from the same place: links follow renames without asking, nothing unfolded.
  await page.evaluate(() => {
    const app = (window as any).app;
    app.vault.setConfig('alwaysUpdateLinks', true);
    app.vault.setConfig('promptDelete', true);
    // An earlier test may have left another pane of the drawer on show.
    const leaf = app.workspace.getLeavesOfType('file-explorer')[0];
    leaf?.parent?.selectTab?.(leaf);
  });
  if (isPhone(testInfo)) await openDrawer(page);
  await expect(page.locator('.nav-files-container')).toBeVisible();
}

/** The phone keeps the file tree in the left drawer. */
async function openDrawer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const drawer = (window as any).app.workspace.leftSplit;
    if (drawer.collapsed) drawer.expand();
  });
  await expect(page.locator('.workspace-drawer.mod-left .nav-files-container')).toBeVisible();
  // The drawer slides in; rows are steady once it has arrived.
  await page.waitForTimeout(350);
}

const row = (page: Page, vaultPath: string): Locator => page.locator(`.nav-files-container .tree-item-self[data-path="${vaultPath}"]`);

/** Every row of the tree, top to bottom. Read from the pane's model: a long tree has only the rows near the viewport in the page. */
const rowPaths = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).app.workspace.getLeavesOfType('file-explorer')[0].view.layout.rows.map((file: any) => file.path));

async function unfold(page: Page, folder: string): Promise<void> {
  if ((await row(page, folder).getAttribute('aria-expanded')) !== 'true') await row(page, folder).click();
  await expect(row(page, folder)).toHaveAttribute('aria-expanded', 'true');
}

const activeFile = (page: Page): Promise<string | null> => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? null);

const exists = (page: Page, vaultPath: string): Promise<boolean> => page.evaluate((p) => !!(window as any).app.vault.getAbstractFileByPath(p), vaultPath);

async function createFile(page: Page, vaultPath: string, text: string = ''): Promise<void> {
  await page.evaluate(
    async ([p, data]) => {
      const vault = (window as any).app.vault;
      const folder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      if (folder && !vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
      if (!vault.getAbstractFileByPath(p)) await vault.create(p, data);
    },
    [vaultPath, text],
  );
}

/** Holds a finger on a row until its menu opens, then lifts it. */
async function longPress(page: Page, target: Locator): Promise<void> {
  // A finger can only hold what is on screen and not under the navigation bar.
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(100);
  const box = (await target.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const point = { x: Math.round(box.x + Math.min(80, box.width / 2)), y: Math.round(box.y + box.height / 2) };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await expect(page.locator('.menu')).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // Lifting the finger over the menu that opened under it must not choose anything.
  await page.waitForTimeout(450);
  await expect(page.locator('.menu')).toBeVisible();
  await cdp.detach();
}

/** Opens the menu of a row: right button on the desktop, a held finger on the phone. */
async function openRowMenu(page: Page, testInfo: TestInfo, target: Locator): Promise<void> {
  if (isPhone(testInfo)) await longPress(page, target);
  else await target.click({ button: 'right' });
  await expect(page.locator('.menu')).toBeVisible();
}

/** Scrolls the file tree to a file (most rows of a long tree are not in the page) and waits for its row. */
async function bring(page: Page, vaultPath: string): Promise<void> {
  await page.evaluate((p) => {
    const app = (window as any).app;
    const view = app.workspace.getLeavesOfType('file-explorer')[0].view;
    view.reveal(app.vault.getAbstractFileByPath(p), { select: false });
  }, vaultPath);
  await expect(row(page, vaultPath)).toBeVisible();
}

/** The menu of a row of the file tree. */
async function fileMenu(page: Page, testInfo: TestInfo, vaultPath: string): Promise<void> {
  await bring(page, vaultPath);
  await openRowMenu(page, testInfo, row(page, vaultPath));
}

const menuItem = (page: Page, title: string | RegExp): Locator => page.locator('.menu .menu-item').filter({ hasText: title });

test.describe('file explorer', () => {
  test('shows the vault as a tree, folders first, and opens a note from it', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);

    // The pane is the first tab of the left drawer and has no view header.
    const pane = page.locator('.workspace-drawer.mod-left .workspace-leaf-content[data-type="file-explorer"]');
    await expect(pane).toBeVisible();
    await expect(pane.locator('.view-header')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).app.workspace.leftSplit.children[0].view.getViewType())).toBe('file-explorer');

    const paths = await rowPaths(page);
    const folders = paths.filter((p) => !p.includes('.'));
    expect(folders).toEqual(expect.arrayContaining(['Attachments', 'Daily', 'Projects', 'Reference', 'Templates']));
    // Folders come before files, each group in name order.
    expect(paths.indexOf('Templates')).toBeLessThan(paths.indexOf('Markdown Tour.md'));
    expect(paths.indexOf('Markdown Tour.md')).toBeLessThan(paths.indexOf('Welcome.md'));

    await unfold(page, 'Attachments');
    await expect(row(page, 'Attachments/pixel.png').locator('.nav-file-tag')).toHaveText('png');
    await expect(row(page, 'Attachments/pixel.png').locator('.nav-file-title-content')).toHaveText('pixel');
    // Nested rows span the pane like the rows above them.
    const top = (await row(page, 'Attachments').boundingBox())!;
    const nested = (await row(page, 'Attachments/pixel.png').boundingBox())!;
    expect(Math.abs(nested.x - top.x)).toBeLessThan(1);
    expect(Math.abs(nested.width - top.width)).toBeLessThan(1);

    await bring(page, 'Welcome.md');
    await row(page, 'Welcome.md').click();
    await expect.poll(() => activeFile(page)).toBe('Welcome.md');
    if (isPhone(testInfo)) {
      // Choosing a note puts the drawer away.
      await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
      await openDrawer(page);
    }
    await expect(row(page, 'Welcome.md')).toHaveClass(/is-active/);
    await bring(page, 'Markdown Tour.md');
    await expect(row(page, 'Markdown Tour.md')).not.toHaveClass(/is-active/);

    // The fold state survives a reload (kept per vault on this device).
    await boot(page, testInfo);
    await expect(row(page, 'Attachments/pixel.png')).toBeVisible();
    await row(page, 'Attachments').click();
    await expect(row(page, 'Attachments/pixel.png')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('every control is big enough to touch and has a name', async ({ page }, testInfo) => {
    await boot(page, testInfo);
    const buttons = page.locator('.workspace-leaf-content[data-type="file-explorer"] .nav-action-button');
    await expect(buttons).toHaveCount(5);
    const minimum = isPhone(testInfo) ? 44 : 24;
    for (const button of await buttons.all()) {
      expect((await button.getAttribute('aria-label'))?.length).toBeGreaterThan(3);
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(minimum);
      expect(box.height).toBeGreaterThanOrEqual(minimum);
    }
    await bring(page, 'Welcome.md');
    const height = (await row(page, 'Welcome.md').boundingBox())!.height;
    expect(height).toBeGreaterThanOrEqual(isPhone(testInfo) ? 44 : 24);
    await expect(page.locator('.nav-files-container')).toHaveAttribute('role', 'tree');
    await expect(page.getByRole('tree', { name: 'Files of the vault' })).toBeVisible();
    // The tree shows the keyboard on a row; the pane itself carries neither a ring nor a tooltip.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:open'));
    await expect(page.locator('.nav-files-container')).toBeFocused();
    expect(await page.locator('.nav-files-container').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
    await page.waitForTimeout(900);
    await expect(page.locator('.tooltip')).toHaveCount(0);
    await expect(row(page, 'Welcome.md')).toHaveAttribute('role', 'treeitem');
  });

  test('creates a note with its name being edited, then opens it', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    const name = `Fresh ${testInfo.project.name}`;
    // The tab is in reading view: a new note still opens ready to be written in.
    await page.evaluate(async () => {
      const app = (window as any).app;
      await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath('Welcome.md'), { state: { mode: 'preview' } });
    });
    if (isPhone(testInfo)) await openDrawer(page);
    await page.locator('.nav-action-button[aria-label="New note"]').click();
    const editing = page.locator('.nav-files-container .tree-item-self.is-being-renamed');
    await expect(editing).toBeVisible();
    const field = editing.locator('.tree-item-inner');
    await expect(field).toBeFocused();
    await expect(field).toHaveText(/^Untitled/);
    // The whole name is selected: typing replaces it.
    await page.keyboard.type(name);
    await expect(field).toHaveText(name);
    await page.keyboard.press('Enter');
    await expect.poll(() => activeFile(page)).toBe(`${name}.md`);
    await expect(page.locator('.tree-item-self.is-being-renamed')).toHaveCount(0);
    expect(await exists(page, `${name}.md`)).toBe(true);
    // Enter moved on to the note: typing now goes into it.
    await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeFocused();
    if (!isPhone(testInfo)) await expect(row(page, `${name}.md`)).toHaveClass(/is-active/);
    expect(problems).toEqual([]);
  });

  test('a name that cannot be used keeps what was typed and says why', async ({ page }, testInfo) => {
    await boot(page, testInfo);
    const name = `Clash ${testInfo.project.name}`;
    await createFile(page, `${name}.md`);
    await fileMenu(page, testInfo, `${name}.md`);
    await menuItem(page, 'Rename').click();
    const field = page.locator('.tree-item-self.is-being-renamed .tree-item-inner');
    await expect(field).toBeFocused();
    await page.keyboard.type('welcome');
    await page.keyboard.press('Enter');
    await expect(page.locator('.notice').filter({ hasText: 'already' })).toBeVisible();
    await expect(field).toHaveText('welcome');
    await expect(field).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('bad/name');
    await page.keyboard.press('Enter');
    await expect(page.locator('.notice').filter({ hasText: 'cannot contain' })).toBeVisible();
    await expect(field).toHaveText('bad/name');
    // Leaving the field with such a name gives the old name back, with the reason: no Escape key
    // is needed to get out, and a phone has none.
    await page.locator('.workspace-leaf-content[data-type="file-explorer"] .nav-header').click({ position: { x: 5, y: 5 } });
    await expect(page.locator('.tree-item-self.is-being-renamed')).toHaveCount(0);
    await expect(row(page, `${name}.md`).locator('.tree-item-inner')).toHaveText(name);
    await expect(page.locator('.notice').filter({ hasText: 'cannot contain' }).last()).toBeVisible();
    expect(await exists(page, `${name}.md`)).toBe(true);
    if (isPhone(testInfo)) await expect(page.locator('.workspace-drawer.mod-left')).toBeVisible();

    // Escape drops an edit as well.
    await fileMenu(page, testInfo, `${name}.md`);
    await menuItem(page, 'Rename').click();
    await expect(field).toBeFocused();
    await page.keyboard.type('never used');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tree-item-self.is-being-renamed')).toHaveCount(0);
    await expect(row(page, `${name}.md`).locator('.tree-item-inner')).toHaveText(name);
    if (isPhone(testInfo)) await expect(page.locator('.workspace-drawer.mod-left')).toBeVisible();
  });

  test('asks about links in the middle of a rename and still ends the edit cleanly', async ({ page, request }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await page.evaluate(() => (window as any).app.vault.setConfig('alwaysUpdateLinks', false));
    const tag = testInfo.project.name;
    await createFile(page, `Asked ${tag}.md`, 'target\n');
    await createFile(page, `Asker ${tag}.md`, `See [[Asked ${tag}]].\n`);
    await page.waitForFunction((p) => !!(window as any).app.metadataCache.getCache(p)?.links?.length, `Asker ${tag}.md`);
    await fileMenu(page, testInfo, `Asked ${tag}.md`);
    await menuItem(page, 'Rename').click();
    const field = page.locator('.tree-item-self.is-being-renamed .tree-item-inner');
    await expect(field).toBeFocused();
    await page.keyboard.type(`Answered ${tag}`);
    await page.keyboard.press('Enter');
    // The question takes the focus away from the field while the name is on its way.
    const dialog = page.locator('.modal-container.mod-confirmation');
    await expect(dialog).toContainText('Update links');
    await dialog.locator('button', { hasText: 'Just once' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.tree-item-self.is-being-renamed')).toHaveCount(0);
    await expect(row(page, `Answered ${tag}.md`)).toBeVisible();
    await expect(row(page, `Answered ${tag}.md`).locator('.tree-item-inner')).toHaveText(`Answered ${tag}`);
    await expect(page.locator('.nav-files-container [contenteditable]')).toHaveCount(0);
    // The keyboard is back in the tree, on the renamed row.
    await expect(page.locator('.nav-files-container')).toBeFocused();
    await expect(page.locator('.nav-files-container .tree-item-self.has-focus')).toHaveAttribute('data-path', `Answered ${tag}.md`);
    await expect
      .poll(async () => (await request.get(`/api/fs/file?path=${encodeURIComponent(`Asker ${tag}.md`)}`)).text())
      .toBe(`See [[Answered ${tag}]].\n`);
    expect(await page.evaluate(() => (window as any).app.vault.getConfig('alwaysUpdateLinks'))).toBe(false);
    expect(problems).toEqual([]);
  });

  test('renames through the menu and the links to the note follow', async ({ page, request }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    const tag = testInfo.project.name;
    await createFile(page, `Target ${tag}.md`, 'target\n');
    await createFile(page, `Source ${tag}.md`, `See [[Target ${tag}]] and [[Target ${tag}|alias]].\n`);
    // The link index must know the new notes before the rename looks for references.
    await page.waitForFunction((p) => !!(window as any).app.metadataCache.getCache(p)?.links?.length, `Source ${tag}.md`);
    await fileMenu(page, testInfo, `Target ${tag}.md`);
    await menuItem(page, 'Rename').click();
    const field = page.locator('.tree-item-self.is-being-renamed .tree-item-inner');
    await expect(field).toBeFocused();
    await page.keyboard.type(`Renamed ${tag}`);
    await page.keyboard.press('Enter');
    await expect(row(page, `Renamed ${tag}.md`)).toBeVisible();
    await expect(row(page, `Target ${tag}.md`)).toHaveCount(0);
    await expect
      .poll(async () => (await request.get(`/api/fs/file?path=${encodeURIComponent(`Source ${tag}.md`)}`)).text())
      .toBe(`See [[Renamed ${tag}]] and [[Renamed ${tag}|alias]].\n`);
    expect(problems).toEqual([]);
  });

  test('moves a file with "Move file to…" and deletes it after asking', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    const name = `Mover ${testInfo.project.name}`;
    await createFile(page, `${name}.md`, 'move me\n');
    await fileMenu(page, testInfo, `${name}.md`);
    await menuItem(page, 'Move file to').click();
    const prompt = page.locator('.prompt');
    await expect(prompt).toBeVisible();
    await page.keyboard.type('hakd');
    await expect(prompt.locator('.suggestion-item').first()).toContainText('Projects/HakDoc');
    await prompt.locator('.suggestion-item').first().click();
    await expect.poll(() => exists(page, `Projects/HakDoc/${name}.md`)).toBe(true);
    // The moved file is shown where it went.
    await expect(row(page, `Projects/HakDoc/${name}.md`)).toBeVisible();
    await expect(row(page, `Projects/HakDoc/${name}.md`)).toBeInViewport();

    await fileMenu(page, testInfo, `Projects/HakDoc/${name}.md`);
    await menuItem(page, /^Delete$/).click();
    const dialog = page.locator('.modal-container.mod-confirmation');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(name);
    await dialog.locator('button', { hasText: 'Cancel' }).click();
    expect(await exists(page, `Projects/HakDoc/${name}.md`)).toBe(true);

    await fileMenu(page, testInfo, `Projects/HakDoc/${name}.md`);
    await menuItem(page, /^Delete$/).click();
    await page.locator('.modal-container.mod-confirmation button.mod-warning').click();
    await expect.poll(() => exists(page, `Projects/HakDoc/${name}.md`)).toBe(false);
    await expect(row(page, `Projects/HakDoc/${name}.md`)).toHaveCount(0);
    // Moved to the vault's trash, not destroyed.
    expect(await page.evaluate((p) => (window as any).app.vault.adapter.exists(p), `.trash/${name}.md`)).toBe(true);
    await row(page, 'Projects').click();
    expect(problems).toEqual([]);
  });

  test('makes a copy, a folder with a name in place, and offers its menus to plugins', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    const tag = testInfo.project.name;
    await page.evaluate(() => {
      const app = (window as any).app;
      (window as any).menuLog = [];
      app.workspace.on('file-menu', (menu: any, file: any, source: string) => {
        (window as any).menuLog.push(`${file.path}|${source}`);
        menu.addItem((item: any) => item.setTitle('Added by a plugin').setSection('action').onClick(() => (window as any).menuLog.push(`clicked:${file.path}`)));
      });
    });
    await fileMenu(page, testInfo, 'Welcome.md');
    await expect(menuItem(page, 'Added by a plugin')).toBeVisible();
    await menuItem(page, 'Added by a plugin').click();
    expect(await page.evaluate(() => (window as any).menuLog)).toEqual(['Welcome.md|file-explorer-context-menu', 'clicked:Welcome.md']);

    await fileMenu(page, testInfo, 'Welcome.md');
    await menuItem(page, 'Make a copy').click();
    await expect(row(page, 'Welcome 1.md')).toBeVisible();
    // The copy is read for the index; it is removed once that is done.
    await page.waitForFunction(() => !!(window as any).app.metadataCache.getCache('Welcome 1.md'));
    await page.evaluate(async () => {
      const app = (window as any).app;
      await app.vault.delete(app.vault.getAbstractFileByPath('Welcome 1.md'));
    });

    await page.locator('.nav-action-button[aria-label="New folder"]').click();
    const field = page.locator('.tree-item-self.is-being-renamed .tree-item-inner');
    await expect(field).toBeFocused();
    await page.keyboard.type(`Box ${tag}`);
    await page.keyboard.press('Enter');
    await expect(row(page, `Box ${tag}`)).toBeVisible();
    await expect(row(page, `Box ${tag}`)).toHaveClass(/nav-folder-title/);
    // A note made from the folder's menu lands inside it.
    await fileMenu(page, testInfo, `Box ${tag}`);
    await menuItem(page, 'New note').click();
    await expect(field).toBeFocused();
    await page.keyboard.type('Inside');
    await page.keyboard.press('Enter');
    await expect.poll(() => exists(page, `Box ${tag}/Inside.md`)).toBe(true);
    await expect.poll(() => activeFile(page)).toBe(`Box ${tag}/Inside.md`);
    expect(problems).toEqual([]);
  });

  test('"Create new note" on an empty tab makes a note whose title is typed right away', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await page.evaluate(() => {
      const app = (window as any).app;
      app.workspace.setActiveLeaf(app.workspace.getLeaf('tab'), { focus: true });
      if (document.body.classList.contains('is-phone') && !app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
    });
    const action = page.locator('.workspace-leaf.mod-active .empty-state-action').filter({ hasText: 'Create new note' });
    await expect(action).toBeVisible();
    await action.click();
    await expect.poll(() => activeFile(page)).toMatch(/^Untitled( \d+)?\.md$/);
    // The name is selected in the note's title: typing replaces it, Enter moves on to the text.
    const title = page.locator('.workspace-leaf.mod-active .inline-title');
    await expect(title).toBeFocused();
    const name = `Titled ${testInfo.project.name}`;
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect.poll(() => activeFile(page)).toBe(`${name}.md`);
    await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeFocused();
    if (isPhone(testInfo)) await openDrawer(page);
    // "Reveal current file" scrolls the tree to the note, wherever it sorted to.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:reveal-active-file'));
    await expect(row(page, `${name}.md`)).toBeInViewport();
    await expect(row(page, `${name}.md`)).toHaveClass(/is-active/);
    expect(problems).toEqual([]);
  });

  test('comes back in a layout that was saved without it', async ({ page }, testInfo) => {
    test.skip(isPhone(testInfo), 'one profile is enough: the layout file is shared');
    await boot(page, testInfo);
    await page.evaluate(async () => {
      const app = (window as any).app;
      for (const leaf of app.workspace.getLeavesOfType('file-explorer')) leaf.detach();
      app.workspace.requestSaveLayout.run?.();
      await app.workspace.saveLayout?.();
    });
    await expect
      .poll(async () => page.evaluate(async () => JSON.stringify(await (window as any).app.vault.readConfigJson('workspace-mobile')).includes('file-explorer')))
      .toBe(false);
    await page.reload();
    await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 });
    // It is the first tab again; the pane that was on show stays on show until the user asks for the files.
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.leftSplit.children[0]?.view.getViewType())).toBe('file-explorer');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:open'));
    await expect(row(page, 'Welcome.md')).toBeVisible();
    await expect(page.locator('.nav-files-container')).toBeFocused();
  });
});

test.describe('file explorer with a mouse and a keyboard', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(isPhone(testInfo), 'desktop input');
  });

  test('is driven by the keyboard and never loses the focus', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await createFile(page, 'Keys/a.md');
    await createFile(page, 'Keys/b.md');
    const tree = page.locator('.nav-files-container');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:open'));
    await expect(tree).toBeFocused();
    await page.keyboard.press('Home');
    const focused = page.locator('.nav-files-container .tree-item-self.has-focus');
    await expect(focused).toHaveAttribute('data-path', 'Attachments');
    // Down to the folder made for this test, open it with the arrow, walk into it.
    for (let i = 0; i < 20 && (await focused.getAttribute('data-path')) !== 'Keys'; i++) await page.keyboard.press('ArrowDown');
    await expect(focused).toHaveAttribute('data-path', 'Keys');
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 'Keys/a.md')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(focused).toHaveAttribute('data-path', 'Keys/a.md');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(page.locator('.nav-files-container .tree-item-self.is-selected')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.locator('.nav-files-container .tree-item-self.is-selected')).toHaveCount(0);
    await expect(tree).toBeFocused();

    // F2 renames in the tree (not the tab title), Enter keeps the name and the focus stays in the tree.
    await page.keyboard.press('F2');
    const field = page.locator('.tree-item-self.is-being-renamed .tree-item-inner');
    await expect(field).toBeFocused();
    await page.keyboard.type('renamed by keys');
    await page.keyboard.press('Enter');
    await expect(row(page, 'Keys/renamed by keys.md')).toBeVisible();
    await expect(tree).toBeFocused();
    await expect(focused).toHaveAttribute('data-path', 'Keys/renamed by keys.md');

    // Enter opens; the tree keeps showing where the keyboard is when focus returns.
    await page.keyboard.press('Enter');
    await expect.poll(() => activeFile(page)).toBe('Keys/renamed by keys.md');
    await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeFocused();

    // Delete asks, and afterwards the keyboard is on a neighbour in the same folder.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:open'));
    await expect(tree).toBeFocused();
    await page.keyboard.press('Delete');
    await page.locator('.modal-container.mod-confirmation button.mod-warning').click();
    await expect(row(page, 'Keys/renamed by keys.md')).toHaveCount(0);
    await expect(focused).toHaveAttribute('data-path', 'Keys/a.md');
    await page.keyboard.press('ArrowLeft');
    await expect(focused).toHaveAttribute('data-path', 'Keys');
    await page.keyboard.press('ArrowLeft');
    await expect(row(page, 'Keys/a.md')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('opens in a new tab with Mod-click and the middle button, to the side with Mod+Alt', async ({ page }, testInfo) => {
    await boot(page, testInfo);
    const tabs = (): Promise<string[][]> =>
      page.evaluate(() => (window as any).app.workspace.getRootTabGroups?.().map((group: any) => group.children.map((leaf: any) => leaf.getDisplayText())) ?? []);
    await row(page, 'Welcome.md').click();
    await expect.poll(() => activeFile(page)).toBe('Welcome.md');
    const before = (await tabs()).flat().length;
    // Both keys: "Mod" is Cmd or Ctrl depending on the platform the app believes it runs on.
    await row(page, 'Markdown Tour.md').dispatchEvent('click', { ctrlKey: true, metaKey: true });
    await expect.poll(async () => (await tabs()).flat().length).toBe(before + 1);
    await row(page, 'Markdown Tour.md').click({ button: 'middle' });
    await expect.poll(async () => (await tabs()).flat().length).toBe(before + 2);
    const groups = (await tabs()).length;
    await row(page, 'Markdown Tour.md').dispatchEvent('click', { ctrlKey: true, metaKey: true, altKey: true });
    await expect.poll(async () => (await tabs()).length).toBe(groups + 1);
    await page.evaluate(() => {
      const app = (window as any).app;
      const leaves: any[] = [];
      app.workspace.iterateRootLeaves((leaf: any) => leaves.push(leaf));
      leaves.slice(1).forEach((leaf) => leaf.detach());
    });
  });

  test('drags files onto folders: the drop lands in the folder that was highlighted', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await createFile(page, 'Drag one.md');
    await createFile(page, 'Drag two.md');
    await createFile(page, 'Drag three.md');
    await createFile(page, 'Shelf/Inner/keep.md');
    await expect(row(page, 'Drag one.md')).toBeVisible();

    // Onto a folded folder: it is highlighted, and resting on it unfolds it.
    const source = (await row(page, 'Drag one.md').boundingBox())!;
    const shelf = (await row(page, 'Shelf').boundingBox())!;
    await page.mouse.move(source.x + 40, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + 60, source.y + source.height / 2 + 4, { steps: 3 });
    await page.mouse.move(shelf.x + 60, shelf.y + shelf.height / 2, { steps: 6 });
    // The automation sends `dragover` only when the pointer moves; a real pointer keeps sending it.
    await page.mouse.move(shelf.x + 62, shelf.y + shelf.height / 2, { steps: 2 });
    await expect(row(page, 'Shelf')).toHaveClass(/is-being-dragged-over/);
    await expect(page.locator('.drag-ghost')).toBeAttached();
    await expect(row(page, 'Shelf/Inner')).toBeVisible({ timeout: 3000 });
    // Further on to the folder inside, which takes the highlight and then the file.
    const inner = (await row(page, 'Shelf/Inner').boundingBox())!;
    await page.mouse.move(inner.x + 80, inner.y + inner.height / 2, { steps: 4 });
    await page.mouse.move(inner.x + 82, inner.y + inner.height / 2, { steps: 2 });
    await expect(row(page, 'Shelf/Inner')).toHaveClass(/is-being-dragged-over/);
    await expect(row(page, 'Shelf')).not.toHaveClass(/is-being-dragged-over/);
    await page.mouse.up();
    await expect.poll(() => exists(page, 'Shelf/Inner/Drag one.md')).toBe(true);
    await expect(page.locator('.is-being-dragged-over')).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveClass(/is-grabbing/);

    // A selection made with Alt and Shift travels together; a file row stands for its folder.
    await unfold(page, 'Shelf/Inner');
    await row(page, 'Drag two.md').click({ modifiers: ['Alt'] });
    await row(page, 'Drag three.md').click({ modifiers: ['Shift'] });
    await expect(page.locator('.nav-files-container .tree-item-self.is-selected')).toHaveCount(2);
    await row(page, 'Drag two.md').dragTo(row(page, 'Shelf/Inner/keep.md'));
    await expect.poll(() => exists(page, 'Shelf/Inner/Drag two.md')).toBe(true);
    await expect.poll(() => exists(page, 'Shelf/Inner/Drag three.md')).toBe(true);

    // Out again, onto the empty space below the rows: the vault itself.
    const files = (await page.locator('.nav-files-container').boundingBox())!;
    await row(page, 'Shelf/Inner/Drag one.md').dragTo(page.locator('.nav-files-container'), { targetPosition: { x: files.width / 2, y: files.height - 30 } });
    await expect.poll(() => exists(page, 'Drag one.md')).toBe(true);

    // A folder cannot be dropped into itself: nothing is highlighted and nothing moves.
    await row(page, 'Shelf').dragTo(row(page, 'Shelf/Inner'));
    expect(await exists(page, 'Shelf/Inner/keep.md')).toBe(true);
    expect(await exists(page, 'Shelf/Inner/Shelf')).toBe(false);
    expect(problems).toEqual([]);
  });

  test('moving several items asks once whether links should follow', async ({ page, request }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await page.evaluate(() => (window as any).app.vault.setConfig('alwaysUpdateLinks', false));
    await createFile(page, 'Batch/First moved.md', 'one\n');
    await createFile(page, 'Batch/Second moved.md', 'two\n');
    await createFile(page, 'Batch target/keep.md', 'x\n');
    // Links that name the folder stop resolving when the notes leave it, so both moves have a link to update.
    await createFile(page, 'Batch links.md', 'See [[Batch/First moved]] and [[Batch/Second moved]].\n');
    await page.waitForFunction(() => (window as any).app.metadataCache.getCache('Batch links.md')?.links?.length === 2);
    await unfold(page, 'Batch');
    await row(page, 'Batch/First moved.md').click({ modifiers: ['Alt'] });
    await row(page, 'Batch/Second moved.md').click({ modifiers: ['Alt'] });
    await row(page, 'Batch/Second moved.md').click({ button: 'right' });
    await menuItem(page, 'Move 2 items to').click();
    await page.keyboard.type('Batch target');
    await page.locator('.prompt .suggestion-item').first().click();
    const dialog = page.locator('.modal-container.mod-confirmation');
    await expect(dialog).toContainText('Update links');
    await dialog.locator('button', { hasText: 'Just once' }).click();
    await expect.poll(() => exists(page, 'Batch target/First moved.md')).toBe(true);
    await expect.poll(() => exists(page, 'Batch target/Second moved.md')).toBe(true);
    await expect
      .poll(async () => (await request.get(`/api/fs/file?path=${encodeURIComponent('Batch links.md')}`)).text())
      .toBe('See [[First moved]] and [[Second moved]].\n');
    // One answer covered both moves: no second question is waiting.
    await expect(dialog).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('a file dropped on the pane outside the rows goes to the vault instead of replacing the app', async ({ page }, testInfo) => {
    await boot(page, testInfo);
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['dropped on the header'], 'header drop.md', { type: 'text/plain' }));
      return data;
    });
    const header = page.locator('.workspace-leaf-content[data-type="file-explorer"] .nav-header');
    const handled = await header.evaluate((el, data) => {
      const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data as DataTransfer });
      el.dispatchEvent(over);
      const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data as DataTransfer });
      el.dispatchEvent(drop);
      // An event nobody cancelled is one the browser acts on: it would open the file.
      return [over.defaultPrevented, drop.defaultPrevented];
    }, transfer);
    expect(handled).toEqual([true, true]);
    await expect.poll(() => exists(page, 'header drop.md')).toBe(true);
  });

  test('uploads files dropped from the desktop into the folder under the pointer', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await createFile(page, 'Inbox/readme.md');
    await expect(row(page, 'Inbox')).toBeVisible();
    const dropOn = async (target: Locator, names: string[]): Promise<void> => {
      const transfer = await page.evaluateHandle((files) => {
        const data = new DataTransfer();
        for (const name of files) data.items.add(new File([`content of ${name}`], name, { type: 'text/plain' }));
        return data;
      }, names);
      await target.dispatchEvent('dragover', { dataTransfer: transfer });
      await expect(target).toHaveClass(/is-being-dragged-over/);
      await target.dispatchEvent('drop', { dataTransfer: transfer });
    };
    await dropOn(row(page, 'Inbox'), ['dropped.md', 'report.pdf']);
    await expect.poll(() => exists(page, 'Inbox/dropped.md')).toBe(true);
    await expect.poll(() => exists(page, 'Inbox/report.pdf')).toBe(true);
    expect(await page.evaluate(async () => (window as any).app.vault.adapter.read('Inbox/dropped.md'))).toBe('content of dropped.md');
    await expect(page.locator('.notice').filter({ hasText: 'Uploaded 2 files' })).toBeVisible();
    // The same name again gets a number instead of replacing the first file.
    await dropOn(row(page, 'Inbox'), ['dropped.md']);
    await expect.poll(() => exists(page, 'Inbox/dropped 1.md')).toBe(true);
    await expect(page.locator('.is-being-dragged-over')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('stays light and smooth with ten thousand files in one folder', async ({ page, request }, testInfo) => {
    test.setTimeout(420_000);
    const problems = watch(page);
    const { vaultName } = (await (await request.get('/api/health')).json()) as { vaultName: string };
    const folder = path.join(tmpdir(), vaultName, 'Ten thousand');
    await mkdir(folder, { recursive: true });
    try {
      for (let start = 0; start < 10_000; start += 500) {
        await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(path.join(folder, `Note ${String(start + i).padStart(5, '0')}.md`), '')));
      }
      // The server notices the new files on its own; the app is opened once it lists them all.
      await expect
        .poll(async () => ((await (await request.get('/api/fs/tree')).json()) as { entries: unknown[] }).entries.length, { timeout: 90_000, intervals: [1000] })
        .toBeGreaterThan(10_000);
      // The first start with ten thousand new notes indexes them all; on a busy machine that takes a while.
      await boot(page, testInfo, 240_000);
      expect(await page.evaluate(() => (window as any).app.vault.getFiles().length)).toBeGreaterThan(10_000);

      const started = Date.now();
      await row(page, 'Ten thousand').click();
      await expect(row(page, 'Ten thousand/Note 00000.md')).toBeVisible();
      expect(Date.now() - started).toBeLessThan(2000);
      const rendered = (): Promise<number> => page.evaluate(() => document.querySelectorAll('.nav-files-container .tree-item-self').length);
      expect(await rendered()).toBeLessThan(120);

      // The scrollbar stands for all rows.
      const metrics = await page.evaluate(() => {
        const view = (window as any).app.workspace.getLeavesOfType('file-explorer')[0].view;
        const el = view.filesEl as HTMLElement;
        const rowEl = el.querySelector('.nav-file-title') as HTMLElement;
        return { scrollHeight: el.scrollHeight, row: rowEl.getBoundingClientRect().height, rows: view.layout.length as number, padding: parseFloat(getComputedStyle(el).paddingBottom) };
      });
      expect(metrics.rows).toBeGreaterThan(10_000);
      expect(Math.abs(metrics.scrollHeight - (metrics.rows * metrics.row + metrics.padding))).toBeLessThan(2);

      // Scrolling a long way in animation frames: every frame draws rows, none takes long.
      const frames = await page.evaluate(async () => {
        const el = document.querySelector('.nav-files-container') as HTMLElement;
        const durations: number[] = [];
        let blank = 0;
        let last = performance.now();
        for (let i = 0; i < 120; i++) {
          el.scrollTop += 700;
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const now = performance.now();
          durations.push(now - last);
          last = now;
          // After the frame, rows cover the viewport.
          const box = el.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          if (!hit?.closest('.tree-item-self')) blank++;
        }
        durations.sort((a, b) => a - b);
        return { median: durations[60], worst: durations[durations.length - 1], blank, rows: document.querySelectorAll('.nav-files-container .tree-item-self').length };
      });
      console.log(`[core-files] 10,000 files: frame median ${frames.median.toFixed(1)} ms, worst ${frames.worst.toFixed(1)} ms, ${frames.rows} rows in the page`);
      expect(frames.blank).toBe(0);
      expect(frames.rows).toBeLessThan(120);
      // Generous limits: the machine that runs this is shared. A frame is 16.7 ms.
      expect(frames.median).toBeLessThan(50);
      expect(frames.worst).toBeLessThan(400);

      // Rows sit exactly where their index says: no drift after thousands of rows.
      const place = await page.evaluate(() => {
        const view = (window as any).app.workspace.getLeavesOfType('file-explorer')[0].view;
        const el = view.filesEl as HTMLElement;
        const rowEl = el.querySelector('.nav-file-title') as HTMLElement;
        const index = view.layout.indexOf(view.app.vault.getAbstractFileByPath(rowEl.getAttribute('data-path')));
        const tree = (el.firstElementChild as HTMLElement).getBoundingClientRect();
        return { expected: index * view.rowPx, actual: rowEl.getBoundingClientRect().top - tree.top };
      });
      expect(Math.abs(place.actual - place.expected)).toBeLessThan(1);

      // The end of the list is reachable and the last file is the last row.
      await page.evaluate(() => {
        const el = document.querySelector('.nav-files-container') as HTMLElement;
        el.scrollTop = el.scrollHeight;
      });
      await expect(row(page, 'Ten thousand/Note 09999.md')).toBeVisible();
      await expect(row(page, 'Ten thousand/Note 09999.md')).toBeInViewport();

      // Revealing a file in the middle scrolls straight to it.
      await page.evaluate(() => {
        const app = (window as any).app;
        app.internalPlugins.getPluginById('file-explorer').instance.revealInFolder(app.vault.getAbstractFileByPath('Ten thousand/Note 05000.md'));
      });
      await expect(row(page, 'Ten thousand/Note 05000.md')).toBeInViewport();
      await row(page, 'Ten thousand/Note 05000.md').click();
      await expect.poll(() => activeFile(page)).toBe('Ten thousand/Note 05000.md');
      await page.evaluate(() => (window as any).app.workspace.getLeaf(false).detach());
      await page.evaluate(() => {
        (document.querySelector('.nav-files-container') as HTMLElement).scrollTop = 0;
      });
      await row(page, 'Ten thousand').click();
    } finally {
      await rm(folder, { recursive: true, force: true });
      await expect
        .poll(async () => ((await (await request.get('/api/fs/tree')).json()) as { entries: unknown[] }).entries.length, { timeout: 90_000, intervals: [1000] })
        .toBeLessThan(1000);
    }
    expect(problems).toEqual([]);
  });
});

test.describe('bookmarks', () => {
  const bookmarkRow = (page: Page, dataPath: string): Locator => page.locator(`.workspace-leaf-content[data-type="bookmarks"] .tree-item[data-path="${dataPath}"] > .tree-item-self`);

  const showBookmarks = async (page: Page): Promise<void> => {
    await page.evaluate(() => (window as any).app.commands.executeCommandById('bookmarks:open'));
    await expect(page.locator('.workspace-leaf-content[data-type="bookmarks"] .view-content')).toBeVisible();
    await page.waitForTimeout(350);
  };

  const showFiles = async (page: Page): Promise<void> => {
    await page.evaluate(() => (window as any).app.commands.executeCommandById('file-explorer:open'));
    await expect(page.locator('.nav-files-container')).toBeVisible();
    await page.waitForTimeout(350);
  };

  /** The list as the pane's plugin holds it, as titles; groups as `[title, members]`. */
  const outline = (page: Page): Promise<unknown[]> =>
    page.evaluate(() => {
      const items = (window as any).app.internalPlugins.plugins.bookmarks.instance.items;
      const name = (item: any): string => item.title ?? item.path ?? item.query ?? item.url ?? item.type;
      const walk = (list: any[]): unknown[] => list.map((item) => (item.type === 'group' ? [name(item), walk(item.items)] : name(item) + (item.subpath ?? '')));
      return walk(items);
    });

  const reset = async (page: Page, items: unknown[]): Promise<void> => {
    await page.evaluate(async (list) => {
      const instance = (window as any).app.internalPlugins.plugins.bookmarks.instance;
      instance.items.splice(0, instance.items.length, ...(list as any[]));
      instance.changed();
    }, items);
  };

  test('bookmarks a note from the file tree, opens it from the pane and keeps bookmarks.json in the reference shape', async ({ page, request }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await reset(page, []);
    await showBookmarks(page);
    await expect(page.locator('.bookmarks-pane-empty')).toBeVisible();
    await expect(page.locator('.bookmarks-pane-empty')).toContainText('No bookmarks yet');

    await showFiles(page);
    await fileMenu(page, testInfo, 'Welcome.md');
    await menuItem(page, /^Bookmark$/).click();
    await expect(page.locator('.notice').filter({ hasText: 'Bookmarked' })).toBeVisible();
    await fileMenu(page, testInfo, 'Projects');
    await menuItem(page, /^Bookmark$/).click();
    // The same menu now offers the way back.
    await fileMenu(page, testInfo, 'Welcome.md');
    await expect(menuItem(page, 'Remove bookmark')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.menu')).toHaveCount(0);

    const stored = async (): Promise<any> => JSON.parse(await (await request.get(`/api/fs/file?path=${encodeURIComponent('.obsidian/bookmarks.json')}`)).text());
    await expect.poll(async () => (await stored()).items.map((item: any) => `${item.type}:${item.path}`)).toEqual(['file:Welcome.md', 'folder:Projects']);
    const file = await stored();
    expect(Object.keys(file)).toEqual(['items']);
    expect(Object.keys(file.items[0]).sort()).toEqual(['ctime', 'path', 'type']);
    expect(typeof file.items[0].ctime).toBe('number');
    // Other plugins read the list on the instance (Dataview does).
    expect(await page.evaluate(() => (window as any).app.internalPlugins.getPluginById('bookmarks').instance.items.map((item: any) => item.path))).toEqual(['Welcome.md', 'Projects']);

    await showBookmarks(page);
    await expect(bookmarkRow(page, 'Welcome.md')).toBeVisible();
    await expect(bookmarkRow(page, 'Welcome.md')).toHaveText('Welcome');
    const height = (await bookmarkRow(page, 'Welcome.md').boundingBox())!.height;
    expect(height).toBeGreaterThanOrEqual(isPhone(testInfo) ? 44 : 24);
    await page.evaluate(() => (window as any).app.workspace.getLeaf(false).setViewState({ type: 'empty' }));
    await bookmarkRow(page, 'Welcome.md').click();
    await expect.poll(() => activeFile(page)).toBe('Welcome.md');
    if (isPhone(testInfo)) {
      // Opening the note put the drawer away; it is brought back once that has happened.
      await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
      await showBookmarks(page);
    }
    await expect(bookmarkRow(page, 'Welcome.md')).toHaveClass(/is-active/);
    await expect(page.locator('.workspace-leaf-content[data-type="bookmarks"] .nav-action-button').first()).toHaveAttribute('aria-label', 'Remove the bookmark of the active tab');

    // A folder bookmark shows the folder in the file tree.
    await bookmarkRow(page, 'Projects').click();
    await expect(row(page, 'Projects')).toBeVisible();
    await expect(row(page, 'Projects')).toHaveClass(/is-selected/);

    // Renaming the note keeps its bookmark pointing at it.
    await page.evaluate(async () => {
      const app = (window as any).app;
      await app.vault.create('Bookmarked note.md', 'x');
      app.internalPlugins.plugins.bookmarks.instance.toggleFile(app.vault.getAbstractFileByPath('Bookmarked note.md'));
      await app.fileManager.renameFile(app.vault.getAbstractFileByPath('Bookmarked note.md'), 'Projects/Bookmarked and moved.md');
    });
    await expect.poll(async () => (await stored()).items.map((item: any) => item.path)).toEqual(['Welcome.md', 'Projects', 'Projects/Bookmarked and moved.md']);
    await page.evaluate(async () => {
      const app = (window as any).app;
      await app.vault.delete(app.vault.getAbstractFileByPath('Projects/Bookmarked and moved.md'));
    });
    await showBookmarks(page);
    // The file is gone: the bookmark stays, marked as pointing nowhere.
    await expect(bookmarkRow(page, 'Projects/Bookmarked and moved.md')).toHaveClass(/is-unresolved/);
    await reset(page, []);
    expect(problems).toEqual([]);
  });

  test('bookmarks the heading under the cursor and jumps to it', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await reset(page, []);
    const note = `Headings ${testInfo.project.name}.md`;
    await createFile(page, note, `# Top\n\nintro\n\n${'filler\n\n'.repeat(60)}## Far below\n\ntext ^anchor\n`);
    await page.waitForFunction((p) => (window as any).app.metadataCache.getCache(p)?.headings?.length === 2, note);
    await page.evaluate(async (p) => {
      const app = (window as any).app;
      await app.workspace.openLinkText(p, '', false, { state: { mode: 'source' } });
      const view = app.workspace.activeLeaf.view;
      const line = view.editor.lastLine() - 3;
      view.editor.setCursor({ line, ch: 0 });
      app.commands.executeCommandById('bookmarks:bookmark-current-heading');
    }, note);
    await expect.poll(() => outline(page)).toEqual([`${note}#Far below`]);
    await page.evaluate(async () => {
      const app = (window as any).app;
      app.workspace.activeLeaf.view.editor.setCursor({ line: 0, ch: 0 });
    });
    await showBookmarks(page);
    const heading = bookmarkRow(page, `${note}#Far below`);
    await expect(heading).toHaveText(`Headings ${testInfo.project.name} > Far below`);
    await heading.click();
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getMostRecentLeaf().view.editor?.getCursor().line ?? -1)).toBeGreaterThan(100);
    await reset(page, []);
    expect(problems).toEqual([]);
  });

  test('arranges bookmarks with the row menu: titles, groups, order, removal', async ({ page }, testInfo) => {
    const problems = watch(page);
    await boot(page, testInfo);
    await reset(page, [
      { type: 'file', ctime: 1, path: 'Welcome.md' },
      { type: 'file', ctime: 2, path: 'Markdown Tour.md' },
      { type: 'search', ctime: 3, query: 'tag:#idea' },
    ]);
    await showBookmarks(page);
    await page.locator('.workspace-leaf-content[data-type="bookmarks"] .nav-action-button[aria-label="New bookmark group"]').click();
    const promptInput = page.locator('.modal .modal-prompt-input');
    await expect(promptInput).toBeFocused();
    await promptInput.fill('Reading list');
    await page.keyboard.press('Enter');
    await expect.poll(() => outline(page)).toEqual(['Welcome.md', 'Markdown Tour.md', 'tag:#idea', ['Reading list', []]]);

    await openRowMenu(page, testInfo, bookmarkRow(page, 'Markdown Tour.md'));
    await menuItem(page, 'Move to group').click();
    await expect(page.locator('.prompt')).toBeVisible();
    await page.locator('.prompt .suggestion-item', { hasText: 'Reading list' }).click();
    await expect.poll(() => outline(page)).toEqual(['Welcome.md', 'tag:#idea', ['Reading list', ['Markdown Tour.md']]]);
    await expect(bookmarkRow(page, 'Markdown Tour.md')).toBeVisible();

    await openRowMenu(page, testInfo, bookmarkRow(page, 'Welcome.md'));
    await menuItem(page, 'Move down').click();
    await expect.poll(() => outline(page)).toEqual(['tag:#idea', 'Welcome.md', ['Reading list', ['Markdown Tour.md']]]);

    await openRowMenu(page, testInfo, bookmarkRow(page, 'Welcome.md'));
    await menuItem(page, 'Edit title').click();
    await expect(promptInput).toBeFocused();
    await promptInput.fill('Start here');
    await page.keyboard.press('Enter');
    await expect(bookmarkRow(page, 'Welcome.md')).toHaveText('Start here');

    // Folding a group hides its members and survives a redraw.
    await bookmarkRow(page, 'Reading list').click();
    await expect(bookmarkRow(page, 'Markdown Tour.md')).toHaveCount(0);
    await bookmarkRow(page, 'Reading list').click();
    await expect(bookmarkRow(page, 'Markdown Tour.md')).toBeVisible();

    await openRowMenu(page, testInfo, bookmarkRow(page, 'tag:#idea'));
    await menuItem(page, /^Remove$/).click();
    await expect.poll(() => outline(page)).toEqual(['Start here', ['Reading list', ['Markdown Tour.md']]]);
    // A group with members asks before it goes.
    await openRowMenu(page, testInfo, bookmarkRow(page, 'Reading list'));
    await menuItem(page, 'Remove group').click();
    await expect(page.locator('.modal-container.mod-confirmation')).toContainText('Reading list');
    await page.locator('.modal-container.mod-confirmation button.mod-warning').click();
    await expect.poll(() => outline(page)).toEqual(['Start here']);
    await reset(page, []);
    expect(problems).toEqual([]);
  });

  test('reorders and groups by dragging: the row lands where the line showed', async ({ page }, testInfo) => {
    test.skip(isPhone(testInfo), 'dragging needs a mouse; the phone arranges through the row menu');
    const problems = watch(page);
    await boot(page, testInfo);
    await reset(page, [
      { type: 'file', ctime: 1, path: 'Welcome.md' },
      { type: 'file', ctime: 2, path: 'Markdown Tour.md' },
      { type: 'search', ctime: 3, query: 'tag:#idea' },
      { type: 'group', ctime: 4, title: 'Shelf', items: [{ type: 'url', ctime: 5, url: 'https://example.com', title: 'Example' }] },
    ]);
    await showBookmarks(page);
    const indicator = page.locator('.bookmarks-drop-indicator');
    const drag = async (from: Locator, to: Locator, fraction: number, check?: () => Promise<void>): Promise<void> => {
      const a = (await from.boundingBox())!;
      const b = (await to.boundingBox())!;
      await page.mouse.move(a.x + 50, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + 60, a.y + a.height / 2 + 3, { steps: 3 });
      await page.mouse.move(b.x + 60, b.y + b.height * fraction, { steps: 5 });
      await page.mouse.move(b.x + 62, b.y + b.height * fraction, { steps: 2 });
      if (check) await check();
      await page.mouse.up();
    };

    // To below the search row: a line at that row's lower edge, and that is where it lands.
    const search = bookmarkRow(page, 'tag:#idea');
    await drag(bookmarkRow(page, 'Welcome.md'), search, 0.8, async () => {
      await expect(indicator).toBeVisible();
      const line = (await indicator.boundingBox())!;
      const target = (await search.boundingBox())!;
      expect(Math.abs(line.y + line.height / 2 - (target.y + target.height))).toBeLessThan(3);
    });
    await expect.poll(() => outline(page)).toEqual(['Markdown Tour.md', 'tag:#idea', 'Welcome.md', ['Shelf', ['Example']]]);
    await expect(indicator).toHaveCount(0);

    // Onto the group: the group lights up (no line) and takes the row as its first member.
    await drag(bookmarkRow(page, 'Markdown Tour.md'), bookmarkRow(page, 'Shelf'), 0.5, async () => {
      await expect(bookmarkRow(page, 'Shelf')).toHaveClass(/is-being-dragged-over/);
      await expect(indicator).toHaveCount(0);
    });
    await expect.poll(() => outline(page)).toEqual(['tag:#idea', 'Welcome.md', ['Shelf', ['Markdown Tour.md', 'Example']]]);

    // Out of the group, above the first row.
    await drag(bookmarkRow(page, 'Example'), bookmarkRow(page, 'tag:#idea'), 0.2, async () => {
      await expect(indicator).toBeVisible();
    });
    await expect.poll(() => outline(page)).toEqual(['Example', 'tag:#idea', 'Welcome.md', ['Shelf', ['Markdown Tour.md']]]);

    // A group cannot be dropped into itself: no line, no highlight, nothing moves.
    await drag(bookmarkRow(page, 'Shelf'), bookmarkRow(page, 'Markdown Tour.md'), 0.8, async () => {
      await expect(indicator).toHaveCount(0);
    });
    expect(await outline(page)).toEqual(['Example', 'tag:#idea', 'Welcome.md', ['Shelf', ['Markdown Tour.md']]]);
    await expect(page.locator('body')).not.toHaveClass(/is-grabbing/);

    // The keyboard does the same: Alt+arrows move the row that has the focus.
    await bookmarkRow(page, 'Example').focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => outline(page)).toEqual(['tag:#idea', 'Example', 'Welcome.md', ['Shelf', ['Markdown Tour.md']]]);
    await expect(bookmarkRow(page, 'Example')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(bookmarkRow(page, 'Welcome.md')).toBeFocused();
    await page.keyboard.press('Delete');
    await expect.poll(() => outline(page)).toEqual(['tag:#idea', 'Example', ['Shelf', ['Markdown Tour.md']]]);
    await expect(bookmarkRow(page, 'Shelf')).toBeFocused();
    await reset(page, []);
    expect(problems).toEqual([]);
  });
});
