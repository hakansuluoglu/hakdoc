import { expect, test } from './harness';

// Calendar 1.5.10: the month view lives in the right sidebar, marks the days that have a daily note
// and creates or opens the note of the day that is clicked.
function isoDate(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test('Calendar shows the month in the sidebar and opens or creates daily notes', async ({ open }) => {
  // Two days of the current month that are never today and never each other: one with a note, one without.
  const now = new Date();
  const dayWithNote = now.getDate() === 10 ? 11 : 10;
  const dayWithout = now.getDate() === 20 ? 21 : 20;
  const withNote = isoDate(new Date(now.getFullYear(), now.getMonth(), dayWithNote));
  const without = isoDate(new Date(now.getFullYear(), now.getMonth(), dayWithout));
  const s = await open({
    name: 'calendar',
    plugins: ['calendar'],
    notes: { [`${withNote}.md`]: `# ${withNote}\n\nWalked along the canal before breakfast.\n` },
  });
  const { page } = s;
  const calendar = page.locator('.workspace-leaf-content[data-type="calendar"] #calendar-container');
  const dayCell = (day: number) => calendar.locator('td .day:not(.adjacent-month)', { hasText: new RegExp(`^\\s*${day}\\s*$`) });
  const activePath = (): Promise<string> => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? '');
  const showCalendar = async (): Promise<void> => {
    // The right sidebar holds other panes too (backlinks, outline, …): pick Calendar's, as its tab would.
    await page.evaluate(async () => {
      const app = (window as any).app;
      const leaf = app.workspace.getLeavesOfType('calendar')[0];
      if (leaf) await app.workspace.revealLeaf(leaf);
      else if (app.workspace.rightSplit.collapsed) app.commands.executeCommandById('app:toggle-right-sidebar');
    });
    await expect(calendar).toBeVisible();
  };
  // What the Daily notes core plugin is set to, or what Calendar assumes without it.
  const daily = await page.evaluate(() => {
    const plugin = (window as any).app.internalPlugins.getPluginById?.('daily-notes');
    const options = plugin?.enabled ? plugin.instance?.options : null;
    return { present: !!plugin?.enabled, folder: String(options?.folder ?? '').replace(/^\/+|\/+$/g, ''), format: String(options?.format || 'YYYY-MM-DD') };
  });
  const expectedPath = await page.evaluate(([date, folder, format]) => `${folder ? `${folder}/` : ''}${(window as any).moment(date).format(format)}.md`, [without, daily.folder, daily.format] as const);

  await s.check('the plugin puts its view into the right sidebar at start-up', async () => {
    const where = await page.evaluate(() => {
      const app = (window as any).app;
      const leaves = app.workspace.getLeavesOfType('calendar');
      return { count: leaves.length, inRightSidebar: leaves[0]?.getRoot() === app.workspace.rightSplit };
    });
    expect(where).toEqual({ count: 1, inRightSidebar: true });
  });
  await showCalendar();
  await s.check('the view shows the current month with today marked', async () => {
    const expected = await page.evaluate(() => {
      const moment = (window as any).moment;
      return { month: moment().format('MMM'), year: moment().format('YYYY'), today: String(moment().date()), days: moment().daysInMonth() };
    });
    await expect(calendar.locator('.title .month')).toHaveText(expected.month);
    await expect(calendar.locator('.title .year')).toHaveText(expected.year);
    await expect(calendar.locator('thead th')).toHaveCount(7);
    await expect(calendar.locator('td .day:not(.adjacent-month)')).toHaveCount(expected.days);
    await expect(calendar.locator('td .day.today')).toHaveText(new RegExp(`^\\s*${expected.today}\\s*$`));
  });
  await s.check('a day that has a daily note carries a dot, a day without one does not', async () => {
    await expect(dayCell(dayWithNote).locator('.dot')).toHaveCount(1);
    await expect(dayCell(dayWithout).locator('.dot')).toHaveCount(0);
  });
  await s.shot('calendar in the sidebar');

  await s.check('clicking a day that has a note opens that note', async () => {
    await dayCell(dayWithNote).click();
    await expect.poll(activePath, { timeout: 10_000 }).toBe(`${withNote}.md`);
    await expect(page.locator('.workspace-leaf.mod-active .view-content')).toContainText('Walked along the canal');
    await s.shot('existing daily note opened');
  });

  await showCalendar();
  await s.check('clicking a day without a note asks first, then creates the daily note and opens it', async () => {
    await dayCell(dayWithout).click();
    const modal = page.locator('.modal-container .modal');
    await expect(modal).toContainText('New Daily Note');
    await expect(modal).toContainText('does not exist. Would you like to create it?');
    await s.shot('confirm new daily note');
    await modal.locator('button', { hasText: 'Create' }).click();
    await expect(modal).toBeHidden();
    await expect.poll(activePath, { timeout: 10_000 }).toBe(expectedPath);
    await expect.poll(() => s.exists(expectedPath), { timeout: 10_000 }).toBe(true);
  });
  await showCalendar();
  await s.check('the new note is marked in the calendar and is the active day', async () => {
    await expect(dayCell(dayWithout).locator('.dot')).toHaveCount(1, { timeout: 10_000 });
    await expect(dayCell(dayWithout)).toHaveClass(/active/);
    await s.shot('calendar after creating a note');
  });

  await s.check('the arrows change the month and a tap on the title comes back to today', async () => {
    const names = await page.evaluate(() => {
      const moment = (window as any).moment;
      return { current: moment().format('MMM YYYY'), next: moment().add(1, 'month').format('MMM YYYY') };
    });
    const title = async (): Promise<string> => `${await calendar.locator('.title .month').innerText()} ${await calendar.locator('.title .year').innerText()}`;
    await calendar.locator('.arrow[aria-label="Next Month"]').click();
    await expect.poll(title).toBe(names.next);
    // The mobile layout of the plugin has no "Today" button; its title does the same.
    await calendar.locator('.title').click();
    await expect.poll(title).toBe(names.current);
  });

  if (!daily.present) {
    s.blocked(
      'the daily note is created in the folder, with the date format and from the template set in "Daily notes"',
      'needs the daily-notes core plugin (another unit of this wave); without it Calendar falls back to the vault root and YYYY-MM-DD, which is what was checked',
    );
    s.blocked('the "Open weekly note" command', 'weekly notes read their settings from the daily-notes core plugin or Periodic Notes; neither is present');
  }
});
