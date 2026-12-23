import { expect, test } from './harness';

// Templater: a template that uses the date, the file title, a user prompt and a chooser is inserted
// through the plugin's own commands, the way a user does it.
const notes = {
  'Templates/Meeting.md': [
    '## <% tp.file.title %> on <% tp.date.now("YYYY-MM-DD") %>',
    '',
    'Tomorrow is <% tp.date.tomorrow("YYYY-MM-DD") %>.',
    'Attendees: <% await tp.system.prompt("Who attends?") %>',
    'Kind: <% await tp.system.suggester(["Weekly sync", "Retrospective"], ["weekly", "retro"]) %>',
    '',
    'Notes: <% tp.file.cursor() %>',
    '',
  ].join('\n'),
  'Templates/Stamp.md': 'Created in <% tp.file.folder(true) %> as "<% tp.file.title %>" in <% tp.date.now("YYYY") %>.\n',
  'Meetings/Planning.md': '# Planning\n\n',
  'Meetings/Inline.md': '---\nproject: Lighthouse\n---\n\nYear <% tp.date.now("YYYY") %>, project <% tp.frontmatter.project %>, file <% tp.file.title %>.\n',
};

test('Templater inserts a template with a date, the file title and a prompt', async ({ open }) => {
  const s = await open({ name: 'templater', plugins: ['templater'], notes, pluginData: { 'templater-obsidian': { templates_folder: 'Templates' } } });
  const { page } = s;
  const dates = await page.evaluate(() => {
    const moment = (window as any).moment;
    return { today: moment().format('YYYY-MM-DD'), tomorrow: moment().add(1, 'day').format('YYYY-MM-DD'), year: moment().format('YYYY') };
  });
  const editorText = (): Promise<string> => page.evaluate(() => (window as any).app.workspace.activeEditor?.editor?.getValue() ?? '');
  // On the phone profile every step is a tap; on the desktop profile every step is a key.
  const choose = async (label: string): Promise<void> => {
    const item = page.locator('.prompt .suggestion-item', { hasText: label });
    await expect(item).toBeVisible();
    if (s.isPhone) {
      await item.tap();
    } else {
      await page.locator('.prompt input.prompt-input').fill(label.slice(0, 4));
      await expect(page.locator('.prompt .suggestion-item.is-selected')).toHaveText(label);
      await page.keyboard.press('Enter');
    }
  };

  await s.openNote('Meetings/Planning.md', 'source');
  const editor = page.locator('.workspace-leaf.mod-active .cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');

  await s.check('the "Insert template" command lists the templates of the template folder', async () => {
    expect(await s.command('templater-obsidian:insert-templater')).toBe(true);
    await expect(page.locator('.prompt .suggestion-item')).toHaveText(['Daily', 'Meeting', 'Stamp']);
    await s.shot('template picker');
  });
  await s.check('a template asks its question in a prompt and offers its choices in a chooser', async () => {
    await choose('Meeting');
    const prompt = page.locator('.modal', { has: page.locator('.templater-prompt-input') });
    await expect(prompt.locator('.modal-title')).toHaveText('Who attends?');
    await expect(prompt.locator('.templater-prompt-input')).toBeFocused();
    await s.shot('prompt');
    await prompt.locator('.templater-prompt-input').fill('Ada and Grace');
    if (s.isPhone) await prompt.locator('button', { hasText: 'Submit' }).tap();
    else await page.keyboard.press('Enter');
    await expect(page.locator('.prompt .suggestion-item')).toHaveText(['Weekly sync', 'Retrospective']);
    await s.shot('chooser');
    await choose('Retrospective');
    await expect(page.locator('.modal-container')).toHaveCount(0);
  });
  await s.check('the inserted text carries the file title, the dates, the answer and the choice, and is saved', async () => {
    const expected = `## Planning on ${dates.today}\n\nTomorrow is ${dates.tomorrow}.\nAttendees: Ada and Grace\nKind: retro\n`;
    await expect.poll(editorText, { timeout: 10_000 }).toContain(expected);
    await expect.poll(() => s.read('Meetings/Planning.md'), { timeout: 10_000 }).toContain(expected);
    await s.shot('template inserted');
  });
  await s.check('"Jump to next cursor location" removes the cursor marker and typing continues there', async () => {
    expect(await editorText()).toContain('Notes: <% tp.file.cursor() %>');
    expect(await s.command('templater-obsidian:jump-to-next-cursor-location')).toBe(true);
    await expect.poll(editorText, { timeout: 5000 }).not.toContain('tp.file.cursor');
    await page.keyboard.type('agenda agreed');
    await expect.poll(editorText, { timeout: 5000 }).toContain('Notes: agenda agreed\n');
  });

  await s.check('"Replace templates in the active file" evaluates commands written in the note, frontmatter included', async () => {
    await s.openNote('Meetings/Inline.md', 'source');
    await expect(editor).toContainText('tp.date.now');
    expect(await s.command('templater-obsidian:replace-in-file-templater')).toBe(true);
    await expect.poll(() => s.read('Meetings/Inline.md'), { timeout: 10_000 }).toContain(`Year ${dates.year}, project Lighthouse, file Inline.`);
    await expect.poll(editorText, { timeout: 10_000 }).toContain(`Year ${dates.year}, project Lighthouse, file Inline.`);
  });

  await s.check('"Create new note from template" creates a note from the chosen template and opens it', async () => {
    const before = await page.evaluate(() => (window as any).app.vault.getMarkdownFiles().map((file: any) => file.path));
    expect(await s.command('templater-obsidian:create-new-note-from-template')).toBe(true);
    await choose('Stamp');
    await expect
      .poll(async () => {
        const active = await page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? '');
        return before.includes(active) ? '' : active;
      }, { timeout: 10_000 })
      .toMatch(/^Untitled.*\.md$/);
    const created = await page.evaluate(() => (window as any).app.workspace.getActiveFile().path);
    const title = created.replace(/\.md$/, '');
    await expect.poll(() => s.read(created), { timeout: 10_000 }).toBe(`Created in / as "${title}" in ${dates.year}.\n`);
    await s.shot('new note from template');
  });

  await s.check('the ribbon button of the plugin opens the template picker', async () => {
    await s.ribbon('Templater');
    await expect(page.locator('.prompt .suggestion-item')).toHaveText(['Daily', 'Meeting', 'Stamp']);
    await s.shot('picker from the ribbon');
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-container')).toHaveCount(0);
  });
});
