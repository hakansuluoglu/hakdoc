import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

// Drives the note-taking core plugins in the built app the way a user would: through the ribbon (the
// navigation bar's menu on the phone), menus, dialogs and the settings screen. Both projects share
// one server and one vault copy, so every test uses its own notes and puts the configuration back.

// A missing element fails at its own line instead of running into the test's time limit.
test.use({ actionTimeout: 10_000 });

const HEADERS = { 'x-hakdoc-client': 'core-notes-e2e', 'content-type': 'application/octet-stream' };

function fileUrl(vaultPath: string): string {
  return `/api/fs/file?path=${encodeURIComponent(vaultPath)}`;
}

async function putFile(request: APIRequestContext, vaultPath: string, data: string | Buffer): Promise<void> {
  const response = await request.put(fileUrl(vaultPath), { data, headers: HEADERS });
  expect(response.ok(), `PUT ${vaultPath}`).toBe(true);
}

async function readFile(request: APIRequestContext, vaultPath: string): Promise<string | null> {
  const response = await request.get(`${fileUrl(vaultPath)}&quiet=1`);
  return response.status() === 200 ? response.text() : null;
}

async function removeFile(request: APIRequestContext, vaultPath: string): Promise<void> {
  await request.post('/api/fs/remove', { data: { path: vaultPath }, headers: { 'x-hakdoc-client': HEADERS['x-hakdoc-client'] } });
}

async function removeFolder(request: APIRequestContext, vaultPath: string): Promise<void> {
  await request.post('/api/fs/rmdir', { data: { path: vaultPath, recursive: true }, headers: { 'x-hakdoc-client': HEADERS['x-hakdoc-client'] } });
}

/** Collects what must never happen during a test: uncaught errors and console errors. */
function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${(error.stack ?? error.message).split('\n').slice(0, 4).join(' | ')}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 400)}`);
  });
  return problems;
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 });
}

function isPhone(testInfo: TestInfo): boolean {
  return testInfo.project.name === 'phone';
}

/** Runs a ribbon action: its icon on wide screens, the navigation bar's menu on the phone. */
async function ribbon(page: Page, testInfo: TestInfo, title: string): Promise<void> {
  if (isPhone(testInfo)) {
    // The navigation bar gives way to the editing toolbar while the keyboard is up; put it away first.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('.mobile-navbar-action-menu .clickable-icon').tap();
    await page.locator('.menu .menu-item', { hasText: title }).tap();
  } else {
    await page.locator(`.side-dock-ribbon-action[aria-label="${title}"]`).click();
  }
}

/** Opens the settings screen on the tab of one core plugin. */
async function openSettingsTab(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (isPhone(testInfo)) {
    await page.locator('.mobile-navbar-action-menu .clickable-icon').tap();
    await page.locator('.menu .menu-item', { hasText: 'Settings' }).tap();
  } else {
    await page.locator('.workspace-drawer-header-icon.mod-settings').click();
  }
  const tab = page.locator('.modal-container .vertical-tab-nav-item', { hasText: name });
  await tab.click();
  await expect(page.locator('.modal-container .vertical-tab-content .setting-item').first()).toBeVisible();
}

async function closeSettings(page: Page): Promise<void> {
  await page.evaluate(() => (window as any).app.setting.close());
  await expect(page.locator('.modal-container')).toHaveCount(0);
}

function settingRow(page: Page, name: string) {
  return page.locator('.modal-container .setting-item').filter({ has: page.locator('.setting-item-name', { hasText: new RegExp(`^${name}$`) }) });
}

async function activePath(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? null);
}

async function runCommand(page: Page, id: string): Promise<boolean> {
  return page.evaluate((commandId) => (window as any).app.commands.executeCommandById(commandId), id);
}

/** Waits until a core plugin's options file on the server holds `expected`. */
async function expectConfig(request: APIRequestContext, name: string, expected: unknown): Promise<void> {
  await expect
    .poll(async () => {
      const text = await readFile(request, `.obsidian/${name}.json`);
      return text === null ? null : JSON.parse(text);
    })
    .toEqual(expected);
}

/** Puts a config file back to what a fresh fixture vault has (absent, or the given text). */
async function restoreConfig(request: APIRequestContext, name: string, text: string | null): Promise<void> {
  if (text === null) await removeFile(request, `.obsidian/${name}.json`);
  else await putFile(request, `.obsidian/${name}.json`, text);
}

// One day per project, far from the fixture's own daily notes (2026-12-22 and 2026-12-23).
function today(testInfo: TestInfo): { iso: string; day: string } {
  const day = isPhone(testInfo) ? '2032-04-06' : '2031-03-05';
  return { iso: `${day}T09:30:00`, day };
}

test.describe('daily notes', () => {
  test('the note of the day is created from the template, reopened afterwards, and its neighbours are one step away', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const { iso, day } = today(testInfo);
    const note = `Daily/${day}.md`;
    await page.clock.setFixedTime(new Date(iso));
    await boot(page);
    try {
      // The settings a user fills in once: the folder (picked from the suggestions) and the template.
      await openSettingsTab(page, testInfo, 'Daily notes');
      await expect(settingRow(page, 'Date format').locator('.setting-item-format-sample b')).toHaveText(day);
      const folder = settingRow(page, 'New file location').locator('input');
      await folder.click();
      await folder.pressSequentially('Dai');
      await page.locator('.suggestion-container .suggestion-item', { hasText: /^Daily$/ }).click();
      await expect(folder).toHaveValue('Daily');
      const template = settingRow(page, 'Template file location').locator('input');
      await template.fill('Templates/Nope');
      await expect(settingRow(page, 'Template file location').locator('.setting-item-error')).toHaveText('This file does not exist.');
      await template.fill('Templates/Daily');
      await expect(settingRow(page, 'Template file location').locator('.setting-item-error')).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('daily-settings.png') });
      await closeSettings(page);
      await expectConfig(request, 'daily-notes', { folder: 'Daily', template: 'Templates/Daily' });

      await ribbon(page, testInfo, "Open today's daily note");
      await expect.poll(() => activePath(page)).toBe(note);
      // `{{date}}` and `{{time}}` are the current moment, `{{title}}` the note's name (vault-format §6.4).
      const expected = `# ${day}\n\n## Plan\n\n- [ ] \n\n## Notes\n\nCreated at 09:30 from the template "${day}".\n`;
      await expect.poll(() => readFile(request, note)).toBe(expected);
      const content = page.locator('.workspace-leaf.mod-active .cm-content');
      await expect(content).toContainText('Created at 09:30');

      // What is written into it stays: asking for today's note again opens the same file.
      await content.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type('kept across reopening');
      await expect.poll(() => readFile(request, note)).toContain('kept across reopening');
      await page.evaluate(() => (window as any).app.workspace.openLinkText('Welcome', '', false));
      await expect.poll(() => activePath(page)).toBe('Welcome.md');
      await ribbon(page, testInfo, "Open today's daily note");
      await expect.poll(() => activePath(page)).toBe(note);
      await expect(page.locator('.workspace-leaf.mod-active .cm-content, .workspace-leaf.mod-active .markdown-preview-view').first()).toContainText('kept across reopening');
      expect(await readFile(request, note)).toContain('kept across reopening');
      await page.screenshot({ path: testInfo.outputPath('daily-note.png') });

      // Previous and next walk the existing notes, skipping the days in between.
      expect(await runCommand(page, 'daily-notes:goto-prev')).toBe(true);
      await expect.poll(() => activePath(page)).toBe('Daily/2026-12-23.md');
      await runCommand(page, 'daily-notes:goto-prev');
      await expect.poll(() => activePath(page)).toBe('Daily/2026-12-22.md');
      await runCommand(page, 'daily-notes:goto-prev');
      await expect(page.locator('.notice', { hasText: 'There is no earlier daily note.' })).toBeVisible();
      expect(await activePath(page)).toBe('Daily/2026-12-22.md');
      await runCommand(page, 'daily-notes:goto-next');
      await expect.poll(() => activePath(page)).toBe('Daily/2026-12-23.md');
      await runCommand(page, 'daily-notes:goto-next');
      await expect.poll(() => activePath(page)).toBe(note);

      // What other plugins read and call (Calendar, Kanban, Templater).
      const seen = await page.evaluate(async () => {
        const app = (window as any).app;
        const wrapper = app.internalPlugins.getPluginById('daily-notes');
        const instance = app.internalPlugins.getEnabledPluginById('daily-notes');
        const dates: string[] = [];
        instance.iterateDailyNotes((_file: unknown, date: any) => dates.push(date.format('YYYY-MM-DD')));
        return {
          enabled: wrapper.enabled,
          same: wrapper.instance === instance,
          options: instance.options,
          format: instance.getFormat(),
          folder: instance.getFolder().path,
          todays: (await instance.getDailyNote()).path,
          dates,
        };
      });
      expect(seen).toEqual({
        enabled: true,
        same: true,
        options: { folder: 'Daily', template: 'Templates/Daily' },
        format: 'YYYY-MM-DD',
        folder: 'Daily',
        todays: note,
        dates: ['2026-12-22', '2026-12-23', day],
      });
      expect(problems).toEqual([]);
    } finally {
      await removeFile(request, note);
      await restoreConfig(request, 'daily-notes', null);
    }
  });

  test('a format with folders files the note below the daily folder, and a missing folder is reported', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const { iso, day } = today(testInfo);
    const [year, month] = day.split('-');
    const note = `Daily/${year}/${month}/${day}.md`;
    await putFile(request, '.obsidian/daily-notes.json', JSON.stringify({ folder: 'Daily', format: 'YYYY/MM/YYYY-MM-DD', template: 'Templates/Daily.md' }));
    await page.clock.setFixedTime(new Date(iso));
    await boot(page);
    try {
      await ribbon(page, testInfo, "Open today's daily note");
      await expect.poll(() => activePath(page)).toBe(note);
      // `{{title}}` is the whole formatted name, folder part included.
      await expect.poll(() => readFile(request, note)).toContain(`from the template "${year}/${month}/${day}".`);

      await page.evaluate(() => (window as any).app.internalPlugins.plugins['daily-notes'].instance.setOption('folder', 'No Such Folder'));
      await ribbon(page, testInfo, "Open today's daily note");
      await expect(page.locator('.notice', { hasText: 'the folder "No Such Folder" does not exist' })).toBeVisible();
      expect(await readFile(request, `No Such Folder/${year}/${month}/${day}.md`)).toBeNull();
      expect(problems).toEqual([]);
    } finally {
      await removeFolder(request, `Daily/${year}`);
      await restoreConfig(request, 'daily-notes', null);
    }
  });

  test('"open daily note on startup" opens today\'s note when the app starts', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const { iso, day } = today(testInfo);
    const note = `Daily/${day}.md`;
    const appJson = (await readFile(request, '.obsidian/app.json')) ?? '{}';
    await putFile(request, '.obsidian/daily-notes.json', JSON.stringify({ folder: 'Daily' }));
    await page.clock.setFixedTime(new Date(iso));
    await boot(page);
    try {
      await openSettingsTab(page, testInfo, 'Daily notes');
      const toggle = settingRow(page, 'Open daily note on startup').locator('.checkbox-container');
      await toggle.click();
      await expect(toggle).toHaveClass(/is-enabled/);
      await closeSettings(page);
      await expect.poll(async () => JSON.parse((await readFile(request, '.obsidian/app.json')) ?? '{}').openBehavior).toBe('daily');

      await page.evaluate(() => (window as any).app.workspace.openLinkText('Welcome', '', false));
      await expect.poll(() => activePath(page)).toBe('Welcome.md');
      await boot(page);
      await expect.poll(() => activePath(page)).toBe(note);
      // No template is configured: the note starts empty.
      expect(await readFile(request, note)).toBe('');
      expect(problems).toEqual([]);
    } finally {
      await removeFile(request, note);
      await putFile(request, '.obsidian/app.json', appJson);
      await restoreConfig(request, 'daily-notes', null);
    }
  });
});

async function openNote(page: Page, vaultPath: string): Promise<void> {
  await page.evaluate((target) => (window as any).app.workspace.openLinkText(target, '', false, { state: { mode: 'source' } }), vaultPath);
  await expect.poll(() => activePath(page)).toBe(vaultPath);
  await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeVisible();
}

/** Puts the caret at the end of the active note, as a click below the last line does. */
async function caretToEnd(page: Page): Promise<void> {
  await page.locator('.workspace-leaf.mod-active .cm-content').click();
  await page.evaluate(() => {
    const editor = (window as any).app.workspace.activeEditor.editor;
    editor.setCursor(editor.lastLine(), editor.getLine(editor.lastLine()).length);
  });
}

test.describe('templates', () => {
  test('a template is picked from the folder and inserted with its variables, its properties merged into the note', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const project = testInfo.project.name;
    const note = `Template target ${project}.md`;
    const template = `Templates/Meeting ${project}.md`;
    await putFile(request, template, '---\ntags:\n  - meeting\ntype: note\n---\n## Agenda for {{title}}\n\nHeld on {{date}} at {{time}} ({{date:dddd}}).\n');
    await putFile(request, note, '---\ntags:\n  - mine\n---\nIntro line\n');
    await page.clock.setFixedTime(new Date(today(testInfo).iso));
    await boot(page);
    try {
      // Without a template folder the command explains what is missing instead of doing nothing.
      await openNote(page, note);
      await ribbon(page, testInfo, 'Insert template');
      await expect(page.locator('.notice', { hasText: 'No template folder is set.' })).toBeVisible();

      await openSettingsTab(page, testInfo, 'Templates');
      const folder = settingRow(page, 'Template folder location').locator('input');
      await folder.fill('Templates');
      await page.keyboard.press('Escape');
      const dateFormat = settingRow(page, 'Date format').locator('input');
      await dateFormat.fill('DD.MM.YYYY');
      const expectedDate = today(testInfo).day.split('-').reverse().join('.');
      await expect(settingRow(page, 'Date format').locator('.setting-item-format-sample b')).toHaveText(expectedDate);
      await page.screenshot({ path: testInfo.outputPath('templates-settings.png') });
      await closeSettings(page);
      await expectConfig(request, 'templates', { folder: 'Templates', dateFormat: 'DD.MM.YYYY' });

      await caretToEnd(page);
      await ribbon(page, testInfo, 'Insert template');
      const prompt = page.locator('.modal-container .prompt');
      // Every note of the folder is offered by its name (the other project's template may be among them).
      await expect(prompt.locator('.suggestion-item', { hasText: /^Daily$/ })).toBeVisible();
      await expect(prompt.locator('.suggestion-item', { hasText: `Meeting ${project}` })).toBeVisible();
      await prompt.locator('input').fill(`meet ${project}`);
      await expect(prompt.locator('.suggestion-item')).toHaveCount(1);
      await page.screenshot({ path: testInfo.outputPath('templates-picker.png') });
      if (isPhone(testInfo)) await prompt.locator('.suggestion-item').tap();
      else await page.keyboard.press('Enter');
      await expect(page.locator('.modal-container')).toHaveCount(0);

      const weekday = isPhone(testInfo) ? 'Tuesday' : 'Wednesday';
      const merged = `---\ntags:\n  - mine\n  - meeting\ntype: note\n---\nIntro line\n## Agenda for Template target ${project}\n\nHeld on ${expectedDate} at 09:30 (${weekday}).\n`;
      await expect.poll(() => readFile(request, note)).toBe(merged);
      await expect(page.locator('.workspace-leaf.mod-active .metadata-container')).toContainText('meeting');
      await page.screenshot({ path: testInfo.outputPath('templates-inserted.png') });

      // The insertion is one step: a single undo takes the body and the merged properties back out.
      await runCommand(page, 'editor:undo');
      await expect.poll(() => readFile(request, note)).toBe('---\ntags:\n  - mine\n---\nIntro line\n');

      // The date and time commands use the configured formats.
      await caretToEnd(page);
      expect(await runCommand(page, 'insert-current-date')).toBe(true);
      await page.keyboard.type(' ');
      await runCommand(page, 'insert-current-time');
      await expect.poll(() => readFile(request, note)).toBe(`---\ntags:\n  - mine\n---\nIntro line\n${expectedDate} 09:30`);
      expect(problems).toEqual([]);
    } finally {
      await removeFile(request, note);
      await removeFile(request, template);
      await restoreConfig(request, 'templates', null);
    }
  });
});

// The public bundles of the acceptance plugins live outside the repository; found by walking up
// from the working directory (a worktree sits two levels below the main checkout).
async function findBundles(): Promise<string | null> {
  if (process.env.HAKDOC_PLUGIN_BUNDLES) return process.env.HAKDOC_PLUGIN_BUNDLES;
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, '.research/plugins');
    if (await fs.stat(candidate).catch(() => null)) return candidate;
    dir = path.dirname(dir);
  }
  return null;
}

test.describe('with the Calendar community plugin', () => {
  test('a click on a day ends in that day\'s daily note, created from the template', async ({ page, request }, testInfo) => {
    const bundles = await findBundles();
    test.skip(!bundles, 'no plugin bundles on this machine');
    const dir = path.join(bundles as string, 'calendar');
    test.skip(!(await fs.stat(dir).catch(() => null)), 'no Calendar bundle on this machine');
    const problems = watchProblems(page);
    const { iso, day } = today(testInfo);
    const clicked = `${day.slice(0, 8)}17`;
    const note = `Daily/${clicked}.md`;

    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    for (const name of ['manifest.json', 'main.js', 'styles.css']) {
      const data = await fs.readFile(path.join(dir, name)).catch(() => null);
      if (data) await putFile(request, `.obsidian/plugins/${manifest.id}/${name}`, data);
    }
    await putFile(request, '.obsidian/community-plugins.json', JSON.stringify([manifest.id]));
    await putFile(request, '.obsidian/daily-notes.json', JSON.stringify({ folder: 'Daily', template: 'Templates/Daily' }));
    const { appId } = await (await request.get('/api/health')).json();
    await page.addInitScript((key) => localStorage.setItem(key, 'true'), `enable-plugin-${appId}`);
    // Nothing leaves the machine during this test.
    await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
    await page.clock.setFixedTime(new Date(iso));
    await boot(page);
    try {
      await expect.poll(() => page.evaluate((id) => !!(window as any).app.plugins.plugins[id], manifest.id)).toBe(true);
      // Calendar puts its view into the right sidebar without opening it; show it.
      const showCalendar = async (): Promise<void> => {
        await runCommand(page, 'calendar:show-calendar-view');
        await page.evaluate(() => {
          const app = (window as any).app;
          return app.workspace.revealLeaf(app.workspace.getLeavesOfType('calendar')[0]);
        });
      };
      await showCalendar();
      const cell = page.locator('#calendar-container .day:not(.adjacent-month)').filter({ hasText: /^\s*17\s*$/ });
      await expect(cell).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('calendar.png') });
      await cell.click();
      // Calendar asks before it creates a note.
      await page.locator('.modal-container button', { hasText: 'Create' }).click();
      await expect.poll(() => activePath(page)).toBe(note);
      // Calendar fills the template itself: its `{{date}}` is the clicked day.
      await expect.poll(() => readFile(request, note)).toContain(`# ${clicked}`);
      // The day now has a note: the same click opens it instead of asking again.
      await page.evaluate(() => (window as any).app.workspace.openLinkText('Welcome', '', false));
      await expect.poll(() => activePath(page)).toBe('Welcome.md');
      await showCalendar();
      await cell.click();
      await expect.poll(() => activePath(page)).toBe(note);
      await expect(page.locator('.modal-container')).toHaveCount(0);
      expect(problems).toEqual([]);
    } finally {
      await removeFile(request, note);
      await putFile(request, '.obsidian/community-plugins.json', '[]');
      await restoreConfig(request, 'daily-notes', null);
    }
  });
});
