import { expect, test } from './harness';

// Tasks: a query block collects tasks from several notes, and completing a task, from the query,
// from the note or from the editor, writes the done date into the note it lives in.
const notes = {
  'Chores/Kitchen.md': '# Kitchen\n\n- [ ] Descale the kettle 📅 2026-12-20\n- [x] Sharpen the knives ✅ 2026-12-01\n- [ ] Order coffee beans 🔁 every week 📅 2026-12-24\n- [ ] Wipe the shelves\n',
  'Chores/Garden.md': '# Garden\n\n- [ ] Prune the apple tree ⏫ 📅 2027-02-10\n- [ ] Clean the gutters\n- [ ] Oil the gate hinge\n',
  'Chores/Overview.md': [
    '# Overview',
    '',
    '```tasks',
    'not done',
    'path includes Chores',
    'sort by description',
    '```',
    '',
    '```tasks',
    'done',
    'path includes Chores',
    'sort by description',
    '```',
    '',
  ].join('\n'),
};

test('Tasks lists tasks across notes and completes them', async ({ open }) => {
  const s = await open({ name: 'tasks', plugins: ['tasks'], notes });
  const { page } = s;
  const today = await page.evaluate(() => (window as any).moment().format('YYYY-MM-DD'));
  await s.openNote('Chores/Overview.md', 'preview');
  const preview = page.locator('.workspace-leaf.mod-active .markdown-preview-view');
  const open_ = preview.locator('.block-language-tasks').nth(0);
  const done = preview.locator('.block-language-tasks').nth(1);
  const descriptions = (block: typeof open_): Promise<string[]> => block.locator('li.plugin-tasks-list-item .task-description').allTextContents();

  await s.check('a tasks query lists the open tasks of several notes, sorted, each with a link to its note', async () => {
    await expect(open_.locator('ul.plugin-tasks-query-result')).toBeVisible({ timeout: 15_000 });
    expect(await descriptions(open_)).toEqual(['Clean the gutters', 'Descale the kettle', 'Oil the gate hinge', 'Order coffee beans', 'Prune the apple tree', 'Wipe the shelves']);
    await expect(open_.locator('.task-count')).toHaveText('6 tasks');
    await expect(open_.locator('li', { hasText: 'Clean the gutters' }).locator('.tasks-backlink a')).toHaveText('Garden');
    await expect(open_.locator('li', { hasText: 'Descale the kettle' }).locator('.task-due')).toContainText('2026-12-20');
    expect(await descriptions(done)).toEqual(['Sharpen the knives']);
  });
  await s.shot('query results');

  await s.check('ticking a task in the query writes the done date into its note and moves it to the done query', async () => {
    await open_.locator('li', { hasText: 'Clean the gutters' }).locator('input.task-list-item-checkbox').click();
    await expect.poll(() => s.read('Chores/Garden.md'), { timeout: 10_000 }).toContain(`- [x] Clean the gutters ✅ ${today}`);
    await expect.poll(() => descriptions(open_), { timeout: 10_000 }).not.toContain('Clean the gutters');
    await expect.poll(() => descriptions(done), { timeout: 10_000 }).toEqual(['Clean the gutters', 'Sharpen the knives']);
    await expect(open_.locator('.task-count')).toHaveText('5 tasks');
  });

  await s.check('completing a recurring task writes the done date and adds the next occurrence', async () => {
    await open_.locator('li', { hasText: 'Order coffee beans' }).locator('input.task-list-item-checkbox').click();
    await expect
      .poll(() => s.read('Chores/Kitchen.md'), { timeout: 10_000 })
      .toContain(`- [ ] Order coffee beans 🔁 every week 📅 2026-12-31\n- [x] Order coffee beans 🔁 every week 📅 2026-12-24 ✅ ${today}`);
    await expect(open_.locator('li', { hasText: 'Order coffee beans' }).locator('.task-due')).toContainText('2026-12-31', { timeout: 10_000 });
  });
  await s.shot('after completing two tasks');

  await s.check('the filter box of a query narrows the list as the user types', async () => {
    await open_.locator('.plugin-tasks-toolbar input').fill('kettle');
    await expect.poll(() => descriptions(open_), { timeout: 5000 }).toEqual(['Descale the kettle']);
    await open_.locator('.plugin-tasks-toolbar input').fill('');
    await expect.poll(async () => (await descriptions(open_)).length, { timeout: 5000 }).toBe(5);
  });

  await s.check('the edit button opens the task editor and saving it rewrites the task line', async () => {
    await open_.locator('li', { hasText: 'Oil the gate hinge' }).locator('a.tasks-edit').click();
    const modal = page.locator('.modal-container .modal');
    await expect(modal).toBeVisible();
    const description = modal.locator('#description');
    await expect(description).toHaveValue('Oil the gate hinge');
    // The dialog's open animation must be over before it is measured and photographed.
    await page.waitForTimeout(400);
    await s.shot('edit task modal');
    const layout = await modal.evaluate((el) => {
      const rect = (selector: string): DOMRect => el.querySelector(selector)!.getBoundingClientRect();
      const fields = Array.from(el.querySelectorAll('form.tasks-modal > section:not(.tasks-modal-button-section)'), (section) => section.getBoundingClientRect());
      const apply = rect('.tasks-modal-button-section button');
      return {
        buttonsTop: rect('.tasks-modal-button-section').top,
        lastFieldBottom: Math.max(...fields.map((field) => field.bottom)),
        contentFits: el.querySelector('.modal-content')!.scrollHeight <= el.querySelector('.modal-content')!.clientHeight + 1,
        applyHeight: apply.height,
        applyBottom: apply.bottom,
        viewport: window.innerHeight,
      };
    });
    // With a real keyboard there is no on-screen one to make room for: the buttons close the form.
    if (!s.isPhone && layout.contentFits) expect(layout.buttonsTop).toBeGreaterThanOrEqual(layout.lastFieldBottom - 1);
    expect(layout.applyBottom).toBeLessThanOrEqual(layout.viewport);
    if (s.isPhone) expect(layout.applyHeight).toBeGreaterThanOrEqual(44);
    await description.fill('Oil the gate hinge and the latch');
    await modal.locator('#due').fill('2027-01-15');
    await modal.locator('button[type=submit], button.mod-cta').first().click();
    await expect(modal).toBeHidden();
    await expect.poll(() => s.read('Chores/Garden.md'), { timeout: 10_000 }).toContain('- [ ] Oil the gate hinge and the latch 📅 2027-01-15');
    await expect.poll(() => descriptions(open_), { timeout: 10_000 }).toContain('Oil the gate hinge and the latch');
  });

  await s.check('the link next to a task opens the note the task is in', async () => {
    await open_.locator('li', { hasText: 'Prune the apple tree' }).locator('.tasks-backlink a').click();
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path), { timeout: 10_000 }).toBe('Chores/Garden.md');
  });

  await s.openNote('Chores/Kitchen.md', 'preview');
  await s.check('reading view: ticking a task in its own note writes the done date', async () => {
    const item = preview.locator('li.plugin-tasks-list-item', { hasText: 'Wipe the shelves' });
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.locator('input.task-list-item-checkbox').click();
    await expect.poll(() => s.read('Chores/Kitchen.md'), { timeout: 10_000 }).toContain(`- [x] Wipe the shelves ✅ ${today}`);
  });

  await s.openNote('Chores/Kitchen.md', 'source');
  const editor = page.locator('.workspace-leaf.mod-active .cm-content');
  await s.check('live preview: ticking a task checkbox in the editor writes the done date', async () => {
    const line = editor.locator('.cm-line', { hasText: 'Descale the kettle' });
    await expect(line).toBeVisible({ timeout: 10_000 });
    await line.locator('input.task-list-item-checkbox').click();
    await expect(editor.locator('.cm-line', { hasText: 'Descale the kettle' })).toContainText(`✅ ${today}`, { timeout: 10_000 });
    await expect.poll(() => s.read('Chores/Kitchen.md'), { timeout: 10_000 }).toContain(`- [x] Descale the kettle 📅 2026-12-20 ✅ ${today}`);
  });

  await s.check('the "Toggle task done" command completes the task on the cursor line', async () => {
    await page.evaluate(() => {
      const app = (window as any).app;
      const editor = app.workspace.activeEditor.editor;
      editor.setValue(editor.getValue() + '- [ ] Empty the compost bin\n');
      const line = editor.getValue().split('\n').findIndex((text: string) => text.includes('Empty the compost bin'));
      editor.setCursor({ line, ch: 8 });
      editor.focus();
    });
    expect(await s.command('obsidian-tasks-plugin:toggle-done')).toBe(true);
    await expect.poll(() => s.read('Chores/Kitchen.md'), { timeout: 10_000 }).toContain(`- [x] Empty the compost bin ✅ ${today}`);
  });

  await s.check('typing in a task line offers the Tasks suggestions and choosing one inserts it', async () => {
    await page.evaluate(() => {
      const editor = (window as any).app.workspace.activeEditor.editor;
      editor.setValue(editor.getValue() + '- [ ] Buy a new sponge');
      const last = editor.lastLine();
      editor.setCursor({ line: last, ch: editor.getLine(last).length });
      editor.focus();
    });
    await page.keyboard.type(' ');
    const suggestions = page.locator('.suggestion-container .suggestion-item');
    await expect(suggestions.first()).toBeVisible({ timeout: 5000 });
    await expect(suggestions.filter({ hasText: 'due date' })).toHaveCount(1);
    await s.shot('editor suggestions');
    await suggestions.filter({ hasText: 'due date' }).click();
    await expect(editor.locator('.cm-line', { hasText: 'Buy a new sponge' })).toContainText('📅');
  });
  await s.shot('live preview');
});
