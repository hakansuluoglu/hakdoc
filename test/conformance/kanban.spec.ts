import { expect, test } from './harness';

// Kanban: a board note opens as a board, cards are added and moved, and every change lands in the
// Markdown file in the plugin's own format.
const board = [
  '---',
  '',
  'kanban-plugin: board',
  '',
  '---',
  '',
  '## Backlog',
  '',
  '- [ ] Draft the itinerary',
  '- [ ] Book the ferry',
  '- [ ] Find a cat sitter',
  '',
  '',
  '## Doing',
  '',
  '- [ ] Renew the passports',
  '',
  '',
  '## Done',
  '',
  '**Complete**',
  '- [x] Pick the dates',
  '',
  '',
  '',
  '',
  '%% kanban:settings',
  '```',
  '{"kanban-plugin":"board"}',
  '```',
  '%%',
  '',
].join('\n');
const BOARD = 'Trips/Island trip.md';

/** The lanes of the board file: heading to card texts. */
function lanesOf(markdown: string): Record<string, string[]> {
  const lanes: Record<string, string[]> = {};
  let current: string[] | null = null;
  for (const line of markdown.split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) current = lanes[heading[1]!] = [];
    const card = /^- \[.\] (.+)$/.exec(line);
    if (card && current) current.push(card[1]!);
  }
  return lanes;
}

test('Kanban opens a board, adds and moves cards, and writes the Markdown file', async ({ open }) => {
  const s = await open({ name: 'kanban', plugins: ['kanban'], notes: { [BOARD]: board } });
  const { page } = s;
  const leaf = page.locator('.workspace-leaf.mod-active');
  const lane = (title: string) => leaf.locator('.kanban-plugin__lane', { has: page.locator('.kanban-plugin__lane-title', { hasText: title }) });
  const cards = (title: string): Promise<string[]> => lane(title).locator('.kanban-plugin__item-title').allTextContents();
  const fileLanes = async (): Promise<Record<string, string[]>> => lanesOf(await s.read(BOARD));

  await s.openNote(BOARD, 'source');
  await s.check('a note with the board frontmatter opens as a board with its lists and cards', async () => {
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'kanban', { timeout: 15_000 });
    await expect(leaf.locator('.kanban-plugin__lane-title')).toHaveText(['Backlog', 'Doing', 'Done']);
    await expect(leaf.locator('.kanban-plugin__lane-title-count')).toHaveText(['3', '1', '1']);
    expect(await cards('Backlog')).toEqual(['Draft the itinerary', 'Book the ferry', 'Find a cat sitter']);
    expect(await cards('Doing')).toEqual(['Renew the passports']);
    expect(await cards('Done')).toEqual(['Pick the dates']);
  });
  await s.check('cards and list titles are laid out as compact rows, clear of the view header', async () => {
    const layout = await leaf.evaluate((el) => {
      const rect = (selector: string): DOMRect => el.querySelector(selector)!.getBoundingClientRect();
      return {
        card: rect('.kanban-plugin__item').height,
        cardText: rect('.kanban-plugin__item-title p').height,
        laneHeader: rect('.kanban-plugin__lane-header-wrapper'),
        laneTitle: rect('.kanban-plugin__lane-title p').height,
        viewHeaderBottom: rect('.view-header').bottom,
      };
    });
    // One line of text plus the card's own padding; a touch target on the phone.
    expect(layout.card).toBeLessThan(s.isPhone ? 72 : 48);
    expect(layout.laneHeader.height).toBeLessThan(s.isPhone ? 72 : 48);
    expect(layout.laneHeader.top).toBeGreaterThanOrEqual(layout.viewHeaderBottom - 1);
  });
  await s.shot('board');

  await s.check('a card is added through "Add a card" and appears in the list and in the file', async () => {
    await lane('Backlog').locator('.kanban-plugin__new-item-button').click();
    const input = lane('Backlog').locator('.kanban-plugin__item-form .cm-content');
    await expect(input).toBeFocused();
    await page.keyboard.type('Pack the tent');
    await s.shot('adding a card');
    // The mobile profile shows a Submit button and keeps Enter for line breaks.
    await lane('Backlog').locator('.kanban-plugin__item-submit-button').click();
    await expect.poll(() => cards('Backlog'), { timeout: 10_000 }).toEqual(['Draft the itinerary', 'Book the ferry', 'Find a cat sitter', 'Pack the tent']);
    await expect(lane('Backlog').locator('.kanban-plugin__lane-title-count')).toHaveText('4');
    await expect.poll(async () => (await fileLanes()).Backlog, { timeout: 15_000 }).toEqual(['Draft the itinerary', 'Book the ferry', 'Find a cat sitter', 'Pack the tent']);
    await page.keyboard.press('Escape');
  });

  await s.check('the card menu moves a card to another list and the file follows', async () => {
    await lane('Backlog').locator('.kanban-plugin__item', { hasText: 'Book the ferry' }).locator('.kanban-plugin__item-postfix-button').click();
    const menu = page.locator('.menu');
    await expect(menu.locator('.menu-item', { hasText: 'Edit card' })).toBeVisible();
    await s.shot('card menu');
    if (!s.isPhone) {
      // A submenu on a wide screen; on a phone the lists are in the sheet itself.
      await menu.locator('.menu-item', { hasText: 'Move to list' }).hover();
      await page.keyboard.press('ArrowRight').catch(() => {});
    }
    const target = page.locator('.menu .menu-item', { hasText: /^Doing$/ });
    if (!(await target.isVisible().catch(() => false))) await menu.locator('.menu-item', { hasText: 'Move to list' }).click();
    await expect(target).toBeVisible();
    await target.click();
    await expect.poll(() => cards('Doing'), { timeout: 10_000 }).toContain('Book the ferry');
    await expect.poll(async () => (await fileLanes()).Backlog, { timeout: 15_000 }).toEqual(['Draft the itinerary', 'Find a cat sitter', 'Pack the tent']);
    // The plugin decides where in the list the card lands; the file must agree with the board.
    expect([...(await fileLanes()).Doing!].sort()).toEqual(['Book the ferry', 'Renew the passports']);
    expect((await fileLanes()).Doing).toEqual(await cards('Doing'));
    await expect(page.locator('.menu')).toHaveCount(0);
  });

  if (s.isPhone) {
    s.blocked('a card is dragged to another list', 'not exercised on the phone profile: the plugin starts a touch drag after a long press, which this suite does not synthesise; moving through the card menu is checked instead');
  } else {
    await s.check('a card is dragged to another list and the file follows', async () => {
      const from = (await lane('Backlog').locator('.kanban-plugin__item', { hasText: 'Draft the itinerary' }).boundingBox())!;
      const to = (await lane('Done').locator('.kanban-plugin__lane-items').boundingBox())!;
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 60, from.y + from.height / 2 + 6, { steps: 5 });
      await page.mouse.move(to.x + 60, to.y + 12, { steps: 25 });
      await s.shot('dragging a card');
      await page.mouse.up();
      await expect.poll(() => cards('Done'), { timeout: 10_000 }).toContain('Draft the itinerary');
      await expect.poll(async () => (await fileLanes()).Backlog, { timeout: 15_000 }).toEqual(['Find a cat sitter', 'Pack the tent']);
      expect((await fileLanes()).Done).toContain('Draft the itinerary');
    });
  }
  await s.shot('board after changes');
  // The drag is the only step the two profiles do not share.
  const backlog = s.isPhone ? ['Draft the itinerary', 'Find a cat sitter', 'Pack the tent'] : ['Find a cat sitter', 'Pack the tent'];

  await s.check('the file keeps the plugin format: frontmatter, headings, task lines and the settings block', async () => {
    const text = await s.read(BOARD);
    expect(text.startsWith('---\n\nkanban-plugin: board\n\n---\n')).toBe(true);
    expect(text).toContain(`## Backlog\n\n${backlog.map((card) => `- [ ] ${card}\n`).join('')}`);
    expect(text).toContain('**Complete**');
    expect(text).toContain('%% kanban:settings\n```\n{"kanban-plugin":"board"');
  });

  await s.check('"Open as Markdown" shows the note source and the toggle command brings the board back', async () => {
    expect(await s.command('obsidian-kanban:toggle-kanban-view')).toBe(true);
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'markdown', { timeout: 10_000 });
    await expect(leaf.locator('.cm-content')).toContainText('Pack the tent');
    await s.shot('board as markdown');
    expect(await s.command('obsidian-kanban:toggle-kanban-view')).toBe(true);
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'kanban', { timeout: 10_000 });
    await expect(leaf.locator('.kanban-plugin__lane-title')).toHaveText(['Backlog', 'Doing', 'Done']);
  });

  await s.check('the board is still a board after the app is reloaded', async () => {
    // The layout is saved a moment after the last change.
    await page.waitForTimeout(2500);
    await s.reload();
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'kanban', { timeout: 15_000 });
    await expect(leaf.locator('.kanban-plugin__lane-title')).toHaveText(['Backlog', 'Doing', 'Done']);
    expect(await cards('Backlog')).toEqual(backlog);
  });

  await s.check('"Create new board" makes a board note and opens it as an empty board', async () => {
    expect(await s.command('obsidian-kanban:create-new-kanban-board')).toBe(true);
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path ?? ''), { timeout: 10_000 }).toMatch(/Untitled Kanban.*\.md$/);
    const created = await page.evaluate(() => (window as any).app.workspace.getActiveFile().path);
    await expect(leaf.locator('.workspace-leaf-content')).toHaveAttribute('data-type', 'kanban', { timeout: 10_000 });
    await expect.poll(() => s.read(created), { timeout: 10_000 }).toContain('kanban-plugin: board');
    await s.shot('new board');
  });

  if (await page.evaluate(() => !(window as any).app.internalPlugins.getEnabledPluginById?.('global-search'))) {
    s.blocked('a tag on a card opens the search for that tag', 'needs the global-search core plugin, which another unit of this wave is building');
  }
});
