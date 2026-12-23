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

/** Opens the "More options" menu of the active tab. */
async function moreOptions(page: Page, testInfo: TestInfo): Promise<void> {
  // On the phone the keyboard goes away first, as it does when the user taps outside the text.
  if (isPhone(testInfo)) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('.workspace-leaf.mod-active .view-actions [aria-label="More options"]').click();
}

test.describe('note composer', () => {
  test('a heading is extracted into a note of its own, and links to what moved follow', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const p = testInfo.project.name;
    const source = `Composer/Src ${p}.md`;
    const ref = `Composer/Ref ${p}.md`;
    const created = `Alpha ${p}.md`;
    const original = `# Plan\n\nSee [[#Alpha ${p}]] and [[#Deep part|deep]].\n\n## Alpha ${p}\n\nBody of alpha with a block. ^alpha-block\n\nBack to [[#Plan]].\n\n### Deep part\n\nDeep text.\n\n## Rest\n\nStays here.\n`;
    await putFile(request, source, original);
    await putFile(request, ref, `Links: [[Src ${p}#Alpha ${p}]] and [[Src ${p}#Deep part]] and [[Src ${p}#^alpha-block]] and [[Src ${p}#Rest]].\n`);
    await boot(page);
    try {
      await openNote(page, source);
      const heading = page.locator('.workspace-leaf.mod-active .cm-line', { hasText: new RegExp(`^(## )?Alpha ${p}$`) });
      await heading.click();
      // The editor's context menu on a heading line; a tab's "More options" offers the same by touch.
      if (isPhone(testInfo)) await moreOptions(page, testInfo);
      else await heading.click({ button: 'right' });
      await page.screenshot({ path: testInfo.outputPath('composer-menu.png') });
      await page.locator('.menu .menu-item', { hasText: 'Extract this heading...' }).click();

      // The heading is offered as the name of the new note.
      const prompt = page.locator('.modal-container .prompt');
      await expect(prompt.locator('input')).toHaveValue(`Alpha ${p}`);
      await expect(prompt.locator('.suggestion-item.is-selected')).toContainText('Create new note');
      await page.screenshot({ path: testInfo.outputPath('composer-picker.png') });
      if (isPhone(testInfo)) await prompt.locator('.suggestion-item.is-selected').tap();
      else await page.keyboard.press('Enter');
      await expect(page.locator('.notice', { hasText: `Moved to "Alpha ${p}". Updated 5 links.` })).toBeVisible();

      // The new note holds the section; its link back to a heading that stayed now names the source.
      await expect.poll(() => readFile(request, created)).toBe(`Body of alpha with a block. ^alpha-block\n\nBack to [[Src ${p}#Plan]].\n\n### Deep part\n\nDeep text.\n`);
      // The source keeps a link in place of the section, and its own links to what moved follow.
      const after = `# Plan\n\nSee [[Alpha ${p}]] and [[Alpha ${p}#Deep part|deep]].\n\n[[Alpha ${p}]]\n\n## Rest\n\nStays here.\n`;
      await expect.poll(() => readFile(request, source)).toBe(after);
      // So do links in other notes; a link to a heading that stayed is left alone.
      await expect.poll(() => readFile(request, ref)).toBe(`Links: [[Alpha ${p}]] and [[Alpha ${p}#Deep part]] and [[Alpha ${p}#^alpha-block]] and [[Src ${p}#Rest]].\n`);
      await page.screenshot({ path: testInfo.outputPath('composer-extracted.png') });

      // In the source it was one step: a single undo brings the section and the links back.
      await runCommand(page, 'editor:undo');
      await expect.poll(() => readFile(request, source)).toBe(original);
      expect(problems).toEqual([]);
    } finally {
      for (const file of [source, ref, created]) await removeFile(request, file);
      await removeFolder(request, 'Composer');
    }
  });

  test('a selection is moved to the end of an existing note, leaving an embed when the setting says so', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const p = testInfo.project.name;
    const source = `Selection source ${p}.md`;
    const target = `Selection target ${p}.md`;
    await putFile(request, source, 'Keep this.\n\nMove this sentence. ^moved\n\nKeep that too, see [[#^moved]].\n');
    await putFile(request, target, 'Already here.\n');
    await boot(page);
    try {
      await openSettingsTab(page, testInfo, 'Note composer');
      await settingRow(page, 'Text after extraction').locator('select').selectOption('embed');
      await page.screenshot({ path: testInfo.outputPath('composer-settings.png') });
      await closeSettings(page);
      await expectConfig(request, 'note-composer', { replacementText: 'embed' });

      await openNote(page, source);
      await page.locator('.workspace-leaf.mod-active .cm-content').click();
      // The middle paragraph, selected the way a triple click selects it.
      await page.evaluate(() => (window as any).app.workspace.activeEditor.editor.setSelection({ line: 2, ch: 0 }, { line: 2, ch: 26 }));
      await moreOptions(page, testInfo);
      await page.locator('.menu .menu-item', { hasText: 'Extract current selection...' }).click();
      const prompt = page.locator('.modal-container .prompt');
      await prompt.locator('input').fill(`selection target ${p}`);
      // A name that is already a note selects that note instead of offering a new one.
      await expect(prompt.locator('.suggestion-item.is-selected')).toHaveText(`Selection target ${p}`);
      if (isPhone(testInfo)) await prompt.locator('.suggestion-item.is-selected').tap();
      else await page.keyboard.press('Enter');

      await expect.poll(() => readFile(request, target)).toBe('Already here.\n\nMove this sentence. ^moved\n');
      await expect.poll(() => readFile(request, source)).toBe(`Keep this.\n\n![[Selection target ${p}]]\n\nKeep that too, see [[Selection target ${p}#^moved]].\n`);
      expect(problems).toEqual([]);
    } finally {
      for (const file of [source, target]) await removeFile(request, file);
      await restoreConfig(request, 'note-composer', null);
    }
  });

  test('a note is merged into another: content appended, properties merged, links retargeted, the merged note deleted', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const p = testInfo.project.name;
    const a = `Merge A ${p}.md`;
    const b = `Merge B ${p}.md`;
    const ref = `Merge Ref ${p}.md`;
    await putFile(request, a, '---\ntags:\n  - from-a\n---\n## From A\n\nA body with [[Welcome]].\n');
    await putFile(request, b, 'B body.\n');
    await putFile(request, ref, `See [[Merge A ${p}]], [[Merge A ${p}#From A|the section]] and [md](<Merge A ${p}.md>).\n`);
    await boot(page);
    try {
      await openNote(page, a);
      await moreOptions(page, testInfo);
      await page.locator('.menu .menu-item', { hasText: 'Merge entire file with...' }).click();
      const prompt = page.locator('.modal-container .prompt');
      // The note itself is not offered as its own target.
      await prompt.locator('input').fill(`Merge ${p}`);
      await expect(prompt.locator('.suggestion-item', { hasText: `Merge A ${p}` })).toHaveCount(0);
      await prompt.locator('input').fill(`Merge B ${p}`);
      await expect(prompt.locator('.suggestion-item.is-selected')).toHaveText(`Merge B ${p}`);
      if (isPhone(testInfo)) await prompt.locator('.suggestion-item.is-selected').tap();
      else await page.keyboard.press('Enter');

      // Merging deletes a note, so it asks first.
      const confirm = page.locator('.modal-container.mod-confirmation');
      await expect(confirm).toContainText(`"Merge A ${p}" will be added to the end of "Merge B ${p}" and then deleted.`);
      await page.screenshot({ path: testInfo.outputPath('composer-confirm.png') });
      await confirm.locator('button', { hasText: /^Merge$/ }).click();

      await expect(page.locator('.notice', { hasText: `Merged "Merge A ${p}" into "Merge B ${p}". Updated 3 links.` })).toBeVisible();
      await expect.poll(() => readFile(request, b)).toBe('---\ntags:\n  - from-a\n---\nB body.\n\n## From A\n\nA body with [[Welcome]].\n');
      await expect.poll(() => readFile(request, ref)).toBe(`See [[Merge B ${p}]], [[Merge B ${p}#From A|the section]] and [md](<Merge B ${p}.md>).\n`);
      await expect.poll(() => readFile(request, a)).toBeNull();
      // The tab that showed the merged note now shows the note it became part of.
      await expect.poll(() => activePath(page)).toBe(b);
      await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toContainText('A body with');
      expect(problems).toEqual([]);
    } finally {
      for (const file of [a, b, ref, `.trash/Merge A ${p}.md`]) await removeFile(request, file);
    }
  });
});

test.describe('file recovery', () => {
  test('edits are snapshotted on the device and an earlier version is restored from the browser of snapshots', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const p = testInfo.project.name;
    const note = `Recovery ${p}.md`;
    const original = 'The text as it was at first.\n\nA paragraph that stays.\n';
    await putFile(request, note, original);
    // Time runs on, and can be moved forward to get past the snapshot interval.
    await page.clock.install({ time: new Date(today(testInfo).iso) });
    await boot(page);
    try {
      // Opening a note keeps its text; an edit inside the interval waits for the next pass.
      await openNote(page, note);
      await caretToEnd(page);
      await page.keyboard.type('Typed and then regretted.');
      await expect.poll(() => readFile(request, note)).toBe(`${original}Typed and then regretted.`);
      const count = (): Promise<number> =>
        page.evaluate(async (path) => (await (window as any).app.internalPlugins.plugins['file-recovery'].instance.store.list(path)).length, note);
      await expect.poll(count).toBe(1);
      await page.clock.fastForward('06:00');
      await expect.poll(count).toBe(2);

      await moreOptions(page, testInfo);
      await page.locator('.menu .menu-item', { hasText: 'Saved snapshots...' }).click();
      const modal = page.locator('.modal.mod-file-recovery');
      await expect(modal.locator('.mod-files .file-recovery-item.is-active')).toContainText(`Recovery ${p}`);
      const versions = modal.locator('.mod-versions .file-recovery-item');
      await expect(versions).toHaveCount(2);
      await expect(versions.nth(0)).toContainText('Same as the note now');
      await versions.nth(1).click();
      await expect(modal.locator('.file-recovery-plain')).toHaveText(original);

      // What restoring would change, line by line.
      await modal.locator('.file-recovery-toggle .checkbox-container').click();
      await expect(modal.locator('.file-recovery-line.mod-removed')).toHaveText(['−Typed and then regretted.']);
      await expect(modal.locator('.file-recovery-line.mod-same')).toHaveCount(3);
      await page.screenshot({ path: testInfo.outputPath('recovery.png') });
      await modal.locator('button', { hasText: 'Restore this version' }).click();
      await expect(page.locator('.modal-container')).toHaveCount(0);
      await expect(page.locator('.notice', { hasText: `Restored "Recovery ${p}"` })).toBeVisible();
      await expect.poll(() => readFile(request, note)).toBe(original);
      await expect(page.locator('.workspace-leaf.mod-active .cm-content')).not.toContainText('regretted');

      // A deleted note is still listed, and restoring brings it back.
      await page.evaluate((path) => {
        const app = (window as any).app;
        return app.vault.delete(app.vault.getAbstractFileByPath(path));
      }, note);
      await expect.poll(() => readFile(request, note)).toBeNull();
      expect(await runCommand(page, 'file-recovery:open')).toBe(true);
      await modal.locator('input[type="search"]').fill(`recovery ${p}`);
      const row = modal.locator('.mod-files .file-recovery-item');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('deleted');
      await row.click();
      // Newest first: the text that was restored over, then the original.
      await expect(versions).toHaveCount(2);
      await versions.nth(1).click();
      await expect(modal.locator('.file-recovery-hint')).toHaveText('This note no longer exists. Restoring creates it again.');
      await modal.locator('button', { hasText: 'Restore this version' }).click();
      await expect.poll(() => readFile(request, note)).toBe(original);
      expect(problems).toEqual([]);
    } finally {
      await removeFile(request, note);
      await removeFile(request, `.trash/${note}`);
    }
  });
});

/** Switches a core plugin on or off in Settings → Core plugins. */
async function toggleCorePlugin(page: Page, testInfo: TestInfo, name: string, on: boolean): Promise<void> {
  await openSettingsTab(page, testInfo, 'Core plugins');
  const toggle = settingRow(page, name).locator('.checkbox-container');
  if ((await toggle.getAttribute('class'))?.includes('is-enabled') !== on) await toggle.click();
  await expect(settingRow(page, name).locator('.checkbox-container')).toHaveClass(on ? /is-enabled/ : /^(?!.*is-enabled)/);
  await closeSettings(page);
}

test.describe('random note and unique notes', () => {
  test('both are off until switched on; then a random note opens and unique notes get names of their own', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    const { iso, day } = today(testInfo);
    const stamp = `${day.replace(/-/g, '')}0930`;
    const next = `${day.replace(/-/g, '')}0931`;
    await page.clock.setFixedTime(new Date(iso));
    await boot(page);
    const corePlugins = await readFile(request, '.obsidian/core-plugins.json');
    try {
      expect(await runCommand(page, 'random-note')).toBe(false);
      expect(await runCommand(page, 'zk-prefixer')).toBe(false);
      await toggleCorePlugin(page, testInfo, 'Random note', true);
      await toggleCorePlugin(page, testInfo, 'Unique note creator', true);

      await page.evaluate(() => (window as any).app.workspace.openLinkText('Welcome', '', false));
      await expect.poll(() => activePath(page)).toBe('Welcome.md');
      await ribbon(page, testInfo, 'Open random note');
      await expect.poll(() => activePath(page)).not.toBe('Welcome.md');
      expect(await activePath(page)).toMatch(/\.md$/);

      // The template's title is the generated name; a name that is taken moves on by a minute.
      await openSettingsTab(page, testInfo, 'Unique note creator');
      await expect(settingRow(page, 'Unique prefix format').locator('.setting-item-format-sample b')).toHaveText(stamp);
      await settingRow(page, 'Template file location').locator('input').fill('Templates/Daily');
      await closeSettings(page);
      await expectConfig(request, 'zk-prefixer', { template: 'Templates/Daily' });
      await ribbon(page, testInfo, 'Create new unique note');
      await expect.poll(() => activePath(page)).toBe(`${stamp}.md`);
      await expect.poll(() => readFile(request, `${stamp}.md`)).toContain(`from the template "${stamp}".`);
      await ribbon(page, testInfo, 'Create new unique note');
      await expect.poll(() => activePath(page)).toBe(`${next}.md`);

      await toggleCorePlugin(page, testInfo, 'Random note', false);
      await toggleCorePlugin(page, testInfo, 'Unique note creator', false);
      expect(await runCommand(page, 'random-note')).toBe(false);
      expect(problems).toEqual([]);
    } finally {
      for (const file of [`${stamp}.md`, `${next}.md`]) await removeFile(request, file);
      await restoreConfig(request, 'zk-prefixer', null);
      if (corePlugins !== null) await putFile(request, '.obsidian/core-plugins.json', corePlugins);
    }
  });
});

interface GraphInfo {
  mode: string;
  nodes: string[];
  links: number;
  scale: number;
  layoutActive: boolean;
  positioned: boolean;
}

async function graphInfo(page: Page, type: 'graph' | 'localgraph' = 'graph'): Promise<GraphInfo> {
  return page.evaluate((viewType) => {
    const view = (window as any).app.workspace.getLeavesOfType(viewType)[0]?.view;
    if (!view?.model) return { mode: 'none', nodes: [], links: 0, scale: 0, layoutActive: false, positioned: false };
    return {
      mode: view.layoutMode,
      nodes: view.model.nodes.map((node: any) => `${node.type}:${node.id}`).sort(),
      links: view.model.links.length,
      scale: view.scale,
      layoutActive: view.layoutActive,
      positioned: view.model.nodes.length > 0 && view.model.nodes.every((node: any) => view.screenPosition(node.id) !== null),
    };
  }, type);
}

/** Where a node is on the page, once the layout has come to rest. */
async function nodePoint(page: Page, id: string, type: 'graph' | 'localgraph' = 'graph'): Promise<{ x: number; y: number }> {
  await expect.poll(async () => (await graphInfo(page, type)).positioned && !(await graphInfo(page, type)).layoutActive, { timeout: 20_000 }).toBe(true);
  const point = await page.evaluate(
    ([viewType, nodeId]) => {
      const view = (window as any).app.workspace.getLeavesOfType(viewType)[0].view;
      const at = view.screenPosition(nodeId);
      const rect = view.canvasEl.getBoundingClientRect();
      return at ? { x: rect.left + at.x, y: rect.top + at.y } : null;
    },
    [type, id],
  );
  expect(point, `node ${id}`).not.toBeNull();
  return point as { x: number; y: number };
}

const FIXTURE_NOTES = [
  'note:Daily/2026-12-22.md',
  'note:Daily/2026-12-23.md',
  'note:Markdown Tour.md',
  'note:Projects/HakDoc/Agent Ideas.md',
  'note:Projects/HakDoc/Roadmap.md',
  'note:Reference/Glossary.md',
  'note:Reference/Günlük Notlar.md',
  'note:Templates/Daily.md',
  'note:Welcome.md',
];

test.describe('graph', () => {
  test('the vault is drawn as a graph that can be moved, zoomed, filtered, coloured and clicked', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    await restoreConfig(request, 'graph', null);
    await boot(page);
    const phone = isPhone(testInfo);
    try {
      await ribbon(page, testInfo, 'Open graph view');
      const canvas = page.locator('.workspace-leaf.mod-active canvas.graph-view-canvas');
      await expect(canvas).toBeVisible();
      // Other specs may have left notes of their own in the shared vault; the fixture's must all be there.
      await expect.poll(async () => (await graphInfo(page)).nodes).toEqual(expect.arrayContaining([...FIXTURE_NOTES, 'unresolved:Unwritten Note']));
      // The layout runs off the page's thread.
      expect((await graphInfo(page)).mode).toBe('worker');
      const box = (await canvas.boundingBox())!;
      const welcome = await nodePoint(page, 'Welcome.md');
      expect(welcome.x).toBeGreaterThan(box.x);
      expect(welcome.x).toBeLessThan(box.x + box.width);
      await page.screenshot({ path: testInfo.outputPath('graph.png') });

      // Colours come from the theme's graph variables: a theme that sets one recolours the dots.
      const colorAt = (point: { x: number; y: number }): Promise<number[]> =>
        page.evaluate(({ x, y }) => {
          const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
          const rect = view.canvasEl.getBoundingClientRect();
          const ratio = view.canvasEl.width / rect.width;
          return Array.from(view.canvasEl.getContext('2d').getImageData(Math.round((x - rect.left) * ratio), Math.round((y - rect.top) * ratio), 1, 1).data as Uint8ClampedArray);
        }, point);
      await page.evaluate(() => {
        document.body.style.setProperty('--graph-node', 'rgb(12, 200, 90)');
        (window as any).app.workspace.trigger('css-change');
      });
      await expect.poll(() => colorAt(welcome)).toEqual([12, 200, 90, 255]);
      await page.evaluate(() => {
        document.body.style.removeProperty('--graph-node');
        (window as any).app.workspace.trigger('css-change');
      });

      if (!phone) {
        // Pointing at a note lights up the note and the notes it is linked with.
        await page.mouse.move(welcome.x, welcome.y);
        await expect
          .poll(() =>
            page.evaluate(() => {
              const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
              return view.active >= 0 ? { id: view.model.nodes[view.active].id, neighbours: view.neighbours.size } : null;
            }),
          )
          .toMatchObject({ id: 'Welcome.md' });
        await page.screenshot({ path: testInfo.outputPath('graph-hover.png') });

        // The wheel zooms around the pointer: the note under it stays under it.
        const before = (await graphInfo(page)).scale;
        await page.mouse.wheel(0, -240);
        await expect.poll(async () => (await graphInfo(page)).scale).toBeGreaterThan(before * 1.3);
        const zoomed = await nodePoint(page, 'Welcome.md');
        expect(Math.hypot(zoomed.x - welcome.x, zoomed.y - welcome.y)).toBeLessThan(2);

        // Dragging the background moves the picture; dragging a note moves the note.
        const empty = { x: box.x + 40, y: box.y + box.height - 60 };
        await page.mouse.move(empty.x, empty.y);
        await page.mouse.down();
        await page.mouse.move(empty.x + 70, empty.y - 50, { steps: 5 });
        await page.mouse.up();
        const panned = await nodePoint(page, 'Welcome.md');
        expect(Math.round(panned.x - zoomed.x)).toBe(70);
        expect(Math.round(panned.y - zoomed.y)).toBe(-50);

        const glossary = await nodePoint(page, 'Reference/Glossary.md');
        await page.mouse.move(glossary.x, glossary.y);
        await page.mouse.down();
        await page.mouse.move(glossary.x + 90, glossary.y + 60, { steps: 6 });
        const held = await page.evaluate(() => {
          const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
          const at = view.screenPosition('Reference/Glossary.md');
          const rect = view.canvasEl.getBoundingClientRect();
          return { x: rect.left + at.x, y: rect.top + at.y };
        });
        expect(Math.hypot(held.x - (glossary.x + 90), held.y - (glossary.y + 60))).toBeLessThan(3);
        await page.mouse.up();
        // A drag is not a click: no note was opened.
        expect(await activePath(page)).toBeNull();
        await page.keyboard.press('Escape');
      } else {
        // Two fingers moving apart zoom in; the point between them stays between them.
        const client = await page.context().newCDPSession(page);
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height * 0.6;
        const before = (await graphInfo(page)).scale;
        const fingers = (spread: number): Array<{ x: number; y: number; id: number }> => [
          { x: cx - spread, y: cy, id: 0 },
          { x: cx + spread, y: cy, id: 1 },
        ];
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) });
        for (const spread of [50, 60, 70, 80]) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(spread) });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(async () => (await graphInfo(page)).scale).toBeCloseTo(before * 2, 1);
        await page.screenshot({ path: testInfo.outputPath('graph-pinched.png') });
        // One finger drags the picture.
        const start = await nodePoint(page, 'Welcome.md');
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 30, y: box.y + box.height - 200, id: 0 }] });
        for (const step of [10, 20, 30, 40]) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + 30 + step, y: box.y + box.height - 200 - step, id: 0 }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const moved = await nodePoint(page, 'Welcome.md');
        expect(Math.round(moved.x - start.x)).toBe(40);
        expect(Math.round(moved.y - start.y)).toBe(-40);
      }

      // The settings panel: closed at first on the phone, where it would cover the graph.
      const panel = page.locator('.workspace-leaf.mod-active .graph-controls');
      if (phone) {
        await expect(panel).toBeHidden();
        await page.locator('.workspace-leaf.mod-active .graph-controls-button.mod-open').tap();
      }
      await expect(panel).toBeVisible();
      const section = (modifier: string) => panel.locator(`.graph-control-section.${modifier}`);
      const toggleOf = (modifier: string, name: string) =>
        section(modifier).locator('.setting-item').filter({ has: page.locator('.setting-item-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.checkbox-container');

      await section('mod-filter').locator('.graph-control-section-header').click();
      await section('mod-filter').locator('input[type="search"]').fill('path:Projects');
      await expect.poll(async () => (await graphInfo(page)).nodes).toEqual(['note:Projects/HakDoc/Agent Ideas.md', 'note:Projects/HakDoc/Roadmap.md']);
      await section('mod-filter').locator('input[type="search"]').fill('');
      await expect.poll(async () => (await graphInfo(page)).nodes).toContain('unresolved:Unwritten Note');
      await toggleOf('mod-filter', 'Existing files only').click();
      await expect.poll(async () => (await graphInfo(page)).nodes.filter((node) => node.startsWith('unresolved:'))).toEqual([]);
      expect((await graphInfo(page)).nodes).toEqual(expect.arrayContaining(FIXTURE_NOTES));
      await toggleOf('mod-filter', 'Orphans').click();
      await expect.poll(async () => (await graphInfo(page)).nodes).not.toContain('note:Templates/Daily.md');
      await toggleOf('mod-filter', 'Tags').click();
      await expect.poll(async () => (await graphInfo(page)).nodes).toContain('tag:#journal');
      await toggleOf('mod-filter', 'Attachments').click();
      await expect.poll(async () => (await graphInfo(page)).nodes).toContain('attachment:Attachments/pixel.png');
      await toggleOf('mod-filter', 'Tags').click();
      await toggleOf('mod-filter', 'Attachments').click();
      await section('mod-filter').locator('.graph-control-section-header').click();

      // A group colours the notes its query finds.
      await section('mod-color-groups').locator('.graph-control-section-header').click();
      await section('mod-color-groups').locator('button', { hasText: 'New group' }).click();
      await section('mod-color-groups').locator('.graph-color-group input[type="text"]').fill('path:Projects');
      await section('mod-color-groups').locator('.graph-color-group input[type="color"]').fill('#3366ff');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
            const coloured = view.model.nodes.filter((_node: any, index: number) => view.groupColors[index]).map((node: any) => node.id);
            return { coloured: coloured.sort(), others: coloured.filter((id: string) => !id.startsWith('Projects/')) };
          }),
        )
        .toEqual({ coloured: ['Projects/HakDoc/Agent Ideas.md', 'Projects/HakDoc/Roadmap.md'], others: [] });
      const roadmap = await nodePoint(page, 'Projects/HakDoc/Roadmap.md');
      if (await panel.evaluate((el, point) => !el.contains(document.elementFromPoint(point.x, point.y)), roadmap)) {
        await expect.poll(() => colorAt(roadmap)).toEqual([0x33, 0x66, 0xff, 255]);
      }
      await page.screenshot({ path: testInfo.outputPath('graph-groups.png') });
      await section('mod-color-groups').locator('.graph-control-section-header').click();

      // Sliders work from the keyboard; a force slider sets the layout in motion again.
      await section('mod-display').locator('.graph-control-section-header').click();
      const nodeSize = section('mod-display').locator('.setting-item').filter({ hasText: 'Node size' }).locator('input.slider');
      await nodeSize.focus();
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
      await expect(nodeSize).toHaveValue('1.5');
      await section('mod-display').locator('.graph-control-section-header').click();
      await section('mod-forces').locator('.graph-control-section-header').click();
      const distance = section('mod-forces').locator('.setting-item').filter({ hasText: 'Link distance' }).locator('input.slider');
      await distance.fill('400');
      await page.screenshot({ path: testInfo.outputPath('graph-controls.png') });
      await section('mod-forces').locator('.graph-control-section-header').click();

      // Everything is kept in the reference file, under the reference key names.
      await expect
        .poll(async () => JSON.parse((await readFile(request, '.obsidian/graph.json')) ?? '{}'))
        .toMatchObject({
          search: '',
          showTags: false,
          showAttachments: false,
          hideUnresolved: true,
          showOrphans: false,
          colorGroups: [{ query: 'path:Projects', color: { a: 1, rgb: 0x3366ff } }],
          nodeSizeMultiplier: 1.5,
          linkDistance: 400,
          'collapse-filter': true,
          'collapse-forces': true,
        });

      // A click (a tap) on a note opens it.
      if (phone) await page.locator('.workspace-leaf.mod-active .graph-controls-button.mod-close').tap();
      await page.locator('.workspace-leaf.mod-active .graph-controls-button.mod-fit').click();
      const tour = await nodePoint(page, 'Markdown Tour.md');
      if (phone) await page.touchscreen.tap(tour.x, tour.y);
      else await page.mouse.click(tour.x, tour.y);
      await expect.poll(() => activePath(page)).toBe('Markdown Tour.md');
      expect(problems).toEqual([]);
    } finally {
      await restoreConfig(request, 'graph', null);
    }
  });

  test('the canvas fills its tab, on the phone too, so the drawing is not squashed and a tap lands on the node under it', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    await restoreConfig(request, 'graph', null);
    await boot(page);
    await ribbon(page, testInfo, 'Open graph view');
    await expect(page.locator('.workspace-leaf.mod-active canvas.graph-view-canvas')).toBeVisible();
    // The view lays the drawing out over the height of `.view-content`; padding there shows the
    // canvas smaller than that, which nodePoint() above cannot notice.
    const sizes = await page.evaluate(() => {
      const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
      const content = view.contentEl as HTMLElement;
      const style = getComputedStyle(content);
      return { padding: [style.paddingTop, style.paddingBottom], content: content.getBoundingClientRect().height, canvas: view.canvasEl.getBoundingClientRect().height };
    });
    expect(sizes.padding).toEqual(['0px', '0px']);
    expect(Math.abs(sizes.canvas - sizes.content)).toBeLessThan(1);
    expect(problems).toEqual([]);
  });

  test('the local graph shows the notes around the active note and follows it', async ({ page, request }, testInfo) => {
    const problems = watchProblems(page);
    await boot(page);
    await openNote(page, 'Welcome.md');
    await moreOptions(page, testInfo);
    await page.locator('.menu .menu-item', { hasText: 'Open local graph' }).click();
    await expect(page.locator('.workspace-leaf-content[data-type="localgraph"] canvas.graph-view-canvas')).toBeVisible();
    await expect
      .poll(async () => (await graphInfo(page, 'localgraph')).nodes)
      .toEqual(expect.arrayContaining(['note:Daily/2026-12-23.md', 'note:Markdown Tour.md', 'note:Projects/HakDoc/Roadmap.md', 'note:Reference/Glossary.md', 'note:Welcome.md', 'unresolved:Unwritten Note']));
    // Only what is one link away: the note two links off and the note without links are not in it.
    const around = (await graphInfo(page, 'localgraph')).nodes;
    expect(around).not.toContain('note:Projects/HakDoc/Agent Ideas.md');
    expect(around).not.toContain('note:Templates/Daily.md');
    await page.screenshot({ path: testInfo.outputPath('local-graph.png') });

    // Another note becomes active: the graph is about that note now.
    await page.evaluate(() => (window as any).app.workspace.openLinkText('Projects/HakDoc/Agent Ideas', '', false));
    await expect.poll(async () => (await graphInfo(page, 'localgraph')).nodes).toContain('note:Projects/HakDoc/Agent Ideas.md');
    await expect.poll(async () => (await graphInfo(page, 'localgraph')).nodes).not.toContain('unresolved:Unwritten Note');
    const title = await page.evaluate(() => (window as any).app.workspace.getLeavesOfType('localgraph')[0].view.getDisplayText());
    expect(title).toBe('Graph of Agent Ideas');
    // Leave the sidebar as a fresh vault has it.
    await page.evaluate(() => (window as any).app.workspace.detachLeavesOfType('localgraph'));
    expect(problems).toEqual([]);
    void request;
  });

  test('5,000 notes stay interactive while the layout runs', async ({ page, request }, testInfo) => {
    test.setTimeout(90_000);
    const problems = watchProblems(page);
    await restoreConfig(request, 'graph', null);
    await boot(page);
    try {
      await ribbon(page, testInfo, 'Open graph view');
      await expect.poll(async () => (await graphInfo(page)).positioned).toBe(true);
      const stats = await page.evaluate(async () => {
        const view = (window as any).app.workspace.getLeavesOfType('graph')[0].view;
        const n = 5000;
        const files = Array.from({ length: n }, (_unused, i) => ({ path: `Notes/Note ${i}.md`, note: true, tags: [] }));
        const resolvedLinks: Record<string, Record<string, number>> = {};
        for (let i = 0; i < n; i++) {
          const links: Record<string, number> = {};
          if (i > 0) links[`Notes/Note ${Math.floor(Math.sqrt(i * 7) * 13) % i}.md`] = 1;
          if (i % 3 === 0) links[`Notes/Note ${(i * 31 + 7) % n}.md`] = 1;
          resolvedLinks[`Notes/Note ${i}.md`] = links;
        }
        // The fixture vault is small; the view is fed a vault-sized link index instead.
        view.source = () => ({ files, resolvedLinks, unresolvedLinks: {} });
        const gaps: number[] = [];
        let last = performance.now();
        let running = true;
        const frame = (): void => {
          const now = performance.now();
          gaps.push(now - last);
          last = now;
          if (running) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        const started = performance.now();
        view.rebuild();
        let firstPositions = 0;
        let moving = 0;
        while (performance.now() - started < 4000) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          if (!firstPositions && view.model.nodes.length === n && view.screenPosition('Notes/Note 0.md')) firstPositions = performance.now() - started;
          if (view.layoutActive) moving += 1;
          // The user zooms and pans while the layout is still settling.
          view.zoomAt(200, 200, 1.004);
        }
        running = false;
        gaps.sort((a, b) => a - b);
        return {
          mode: view.layoutMode,
          nodes: view.model.nodes.length,
          links: view.model.links.length,
          firstPositions: Math.round(firstPositions),
          moving,
          frames: gaps.length,
          median: Math.round(gaps[Math.floor(gaps.length * 0.5)] as number),
          p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] as number),
        };
      });
      console.log('GRAPH 5000', JSON.stringify(stats));
      expect(stats.mode).toBe('worker');
      expect(stats.nodes).toBe(5000);
      expect(stats.firstPositions).toBeGreaterThan(0);
      expect(stats.firstPositions).toBeLessThan(1500);
      // The layout was really running during the measurement.
      expect(stats.moving).toBeGreaterThan(10);
      // Frames keep coming at the display's pace; the limit leaves room for a busy test machine.
      expect(stats.median).toBeLessThan(34);
      expect(stats.p95).toBeLessThan(80);
      await page.screenshot({ path: testInfo.outputPath('graph-5000.png') });
      expect(problems).toEqual([]);
    } finally {
      await restoreConfig(request, 'graph', null);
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
      // An installed plugin makes the next visitor answer the trust question: take it out again.
      await removeFolder(request, `.obsidian/plugins/${manifest.id}`);
      await putFile(request, '.obsidian/community-plugins.json', '[]');
      await restoreConfig(request, 'daily-notes', null);
    }
  });
});
