import { ALL_PLUGINS, expect, test } from './harness';

// Everything at once: the eight plugins and the Minimal theme in one vault. Each plugin does its
// main thing again here, next to the others; the per-plugin scenarios go deeper.
const board = ['---', '', 'kanban-plugin: board', '', '---', '', '## To read', '', '- [ ] The Dispossessed', '', '', '## Reading', '', '- [ ] Piranesi', '', '', '', '', '%% kanban:settings', '```', '{"kanban-plugin":"board"}', '```', '%%', ''].join('\n');
const notes = {
  'Desk/Dune.md': '---\nauthor: Frank Herbert\nrating: 5\ntags: [book]\n---\n\n# Dune\n\n- [ ] Return Dune to the library 📅 2027-01-10\n',
  'Desk/Solaris.md': '---\nauthor: Stanisław Lem\nrating: 4\ntags: [book]\n---\n\n# Solaris\n\n- [ ] Lend Solaris to Mira\n',
  'Desk/Overview.md': [
    '# Overview',
    '',
    '```dataview',
    'TABLE author, rating FROM #book SORT rating DESC',
    '```',
    '',
    '```tasks',
    'not done',
    'path includes Desk',
    'sort by description',
    '```',
    '',
  ].join('\n'),
  'Desk/Reading board.md': board,
  'Desk/Log.md': '# Log\n\n',
  'Templates/Entry.md': 'Entry for <% tp.file.title %> written in <% tp.date.now("YYYY") %>.\n',
};

test('all eight plugins and the Minimal theme work side by side', async ({ open }) => {
  test.setTimeout(180_000);
  const s = await open({
    name: 'combined',
    plugins: ALL_PLUGINS,
    theme: 'Minimal',
    notes,
    pluginData: { 'templater-obsidian': { templates_folder: 'Templates' } },
  });
  const { page } = s;
  const leaf = page.locator('.workspace-leaf.mod-active');
  const today = await page.evaluate(() => (window as any).moment().format('YYYY-MM-DD'));
  const year = today.slice(0, 4);

  await s.check('all eight plugins are loaded and each has registered its views and commands', async () => {
    const state = await page.evaluate(() => {
      const app = (window as any).app;
      const commands = Object.keys(app.commands.commands);
      return {
        loaded: Object.keys(app.plugins.plugins).sort(),
        views: ['calendar', 'kanban', 'style-settings', 'copilot-chat-view', 'voice-player-view'].filter((type) => type in app.viewRegistry.viewByType),
        commandOwners: ['dataview', 'templater-obsidian', 'calendar', 'obsidian-tasks-plugin', 'obsidian-kanban', 'obsidian-style-settings', 'copilot', 'voice'].filter((id) => commands.some((command) => command.startsWith(`${id}:`))),
        theme: app.customCss.theme,
      };
    });
    expect(state.loaded).toEqual(['calendar', 'copilot', 'dataview', 'obsidian-kanban', 'obsidian-style-settings', 'obsidian-tasks-plugin', 'templater-obsidian', 'voice']);
    expect(state.views).toHaveLength(5);
    expect(state.commandOwners).toHaveLength(8);
    expect(state.theme).toBe('Minimal');
  });

  // Voice greets a new vault with its release notes.
  const whatsNew = page.locator('.modal-container .modal', { hasText: "What's new in Voice" });
  if (await whatsNew.isVisible().catch(() => false)) await whatsNew.locator('button', { hasText: /^Close$/ }).click();

  await s.openNote('Desk/Overview.md', 'preview');
  const preview = leaf.locator('.markdown-preview-view');
  await s.check('Dataview: the table lists the tagged notes, set in the theme', async () => {
    const table = preview.locator('table.dataview.table-view-table');
    await expect(table.locator('tbody tr')).toHaveText([/Dune\s*Frank Herbert\s*5/, /Solaris\s*Stanisław Lem\s*4/], { timeout: 15_000 });
  });
  await s.check('Tasks: the query lists the tasks of the notes and the cards of the board, and ticking one writes the done date', async () => {
    const result = preview.locator('.block-language-tasks');
    // The cards of a Kanban board are task lines, so the query finds them too.
    await expect(result.locator('li.plugin-tasks-list-item .task-description')).toHaveText(['Lend Solaris to Mira', 'Piranesi', 'Return Dune to the library', 'The Dispossessed'], { timeout: 15_000 });
    await result.locator('li', { hasText: 'Lend Solaris to Mira' }).locator('input.task-list-item-checkbox').click();
    await expect.poll(() => s.read('Desk/Solaris.md'), { timeout: 10_000 }).toContain(`- [x] Lend Solaris to Mira ✅ ${today}`);
    await expect(result.locator('li.plugin-tasks-list-item .task-description')).toHaveText(['Piranesi', 'Return Dune to the library', 'The Dispossessed'], { timeout: 10_000 });
  });
  await s.check('Minimal: the rendered note is set in the theme', async () => {
    const heading = await preview.locator('h1').first().evaluate((el) => ({ size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight }));
    expect(heading).toEqual({ size: '18px', weight: '600' });
    expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--line-width').trim())).toBe('40rem');
  });
  await s.shot('overview with dataview and tasks');

  await s.check('Templater: a template is inserted into a note through the command', async () => {
    await s.openNote('Desk/Log.md', 'source');
    await leaf.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    expect(await s.command('templater-obsidian:insert-templater')).toBe(true);
    const item = page.locator('.prompt .suggestion-item', { hasText: 'Entry' });
    await expect(item).toBeVisible();
    await item.click();
    await expect.poll(() => s.read('Desk/Log.md'), { timeout: 10_000 }).toContain(`Entry for Log written in ${year}.`);
  });

  await s.check('Kanban: the board note opens as a board and a card is added', async () => {
    await s.openNote('Desk/Reading board.md', 'source');
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'kanban', { timeout: 15_000 });
    await expect(leaf.locator('.kanban-plugin__lane-title')).toHaveText(['To read', 'Reading']);
    const lane = leaf.locator('.kanban-plugin__lane', { has: page.locator('.kanban-plugin__lane-title', { hasText: 'To read' }) });
    await lane.locator('.kanban-plugin__new-item-button').click();
    await page.keyboard.type('The Left Hand of Darkness');
    // With Tasks enabled its suggestions open in the card editor (a card is a task line); on a wide
    // screen they are a popup over the Submit button, and Escape puts them away.
    const suggestions = page.locator('.suggestion-container');
    if (!s.isPhone) await expect(suggestions.locator('.suggestion-item', { hasText: 'due date' })).toBeVisible();
    // The list follows the typing with a short delay; a reader of it presses Escape after that.
    await page.waitForTimeout(600);
    if (await suggestions.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await expect(suggestions).toBeHidden();
    }
    await lane.locator('.kanban-plugin__item-submit-button').click();
    await expect.poll(() => s.read('Desk/Reading board.md'), { timeout: 15_000 }).toContain('- [ ] The Dispossessed\n- [ ] The Left Hand of Darkness\n');
    await page.keyboard.press('Escape');
    await s.shot('kanban board');
  });

  await s.check('Calendar: the month view is in the right sidebar and marks today', async () => {
    await page.evaluate(async () => {
      const app = (window as any).app;
      await app.workspace.revealLeaf(app.workspace.getLeavesOfType('calendar')[0]);
    });
    const calendar = page.locator('.workspace-leaf-content[data-type="calendar"] #calendar-container');
    await expect(calendar).toBeVisible();
    await expect(calendar.locator('td .day.today')).toHaveCount(1);
    await s.shot('calendar');
  });

  await s.check('Voice: the player pane opens next to the calendar', async () => {
    expect(await s.command('voice:open-player')).toBe(true);
    const player = page.locator('.workspace-leaf-content[data-type="voice-player-view"]');
    await expect(player).toBeVisible();
    await expect(player.locator('button.voice-player-play')).toBeVisible();
  });

  await s.check('Copilot: the chat view opens and shows its input', async () => {
    expect(await s.command('copilot:chat-open-window')).toBe(true);
    const chat = page.locator('.workspace-leaf-content[data-type="copilot-chat-view"]');
    await expect(chat.locator('[contenteditable="true"][data-lexical-editor="true"]')).toBeVisible({ timeout: 15_000 });
    await s.shot('copilot chat');
  });

  await s.check('Style Settings: the view lists the sections of the theme and of the plugins that declare settings', async () => {
    expect(await s.command('obsidian-style-settings:show-style-settings-leaf')).toBe(true);
    const view = page.locator('.workspace-leaf-content[data-type="style-settings"]');
    const sections = view.locator('.style-settings-heading[data-level="0"] .setting-item-name');
    await expect(sections.filter({ hasText: /^Minimal$/ })).toHaveCount(1);
    await expect(sections.filter({ hasText: /^Minimal Cards$/ })).toHaveCount(1);
    await expect(sections.filter({ hasText: /^Minimal Advanced Settings$/ })).toHaveCount(1);
    await expect(view.locator('.style-settings-error')).toHaveCount(0);
    await s.shot('style settings');
  });

  await s.check('after a reload the plugins are back and the board is still a board', async () => {
    await page.evaluate(() => (window as any).app.workspace.detachLeavesOfType('style-settings'));
    await s.openNote('Desk/Reading board.md', 'source');
    await page.waitForTimeout(2500);
    await s.reload();
    expect(await page.evaluate(() => Object.keys((window as any).app.plugins.plugins).length)).toBe(8);
    await expect(page.locator('.workspace-leaf-content[data-type="kanban"] .kanban-plugin__lane-title').first()).toHaveText('To read', { timeout: 15_000 });
  });
});
