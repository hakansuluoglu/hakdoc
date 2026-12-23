import { expect, test } from './harness';

// Dataview: queries render with the right rows, in the reading view and in live preview, and follow
// the vault when a note changes.
const notes = {
  'Library/Dune.md': '---\nauthor: Frank Herbert\nrating: 5\npages: 612\ntags: [book]\n---\n\nA desert planet and the people who cross it.\n\nstatus:: finished\n',
  'Library/Solaris.md': '---\nauthor: Stanisław Lem\nrating: 4\npages: 204\ntags: [book]\n---\n\nAn ocean that answers back.\n\nstatus:: reading\n',
  'Library/Ubik.md': '---\nauthor: Philip K. Dick\nrating: 3\npages: 202\ntags: [book]\n---\n\nTime runs backwards in the half-life.\n\nstatus:: queued\n\n- [ ] Return Ubik to the library\n',
  'Library/Shelf.md': [
    '# Shelf',
    '',
    '```dataview',
    'TABLE author, rating, status FROM "Library" WHERE rating SORT rating DESC',
    '```',
    '',
    '```dataview',
    'LIST FROM #book SORT file.name ASC',
    '```',
    '',
    'This note is called `= this.file.name` and six times seven is `= 6 * 7`.',
    '',
    '```dataviewjs',
    'const books = dv.pages(\'"Library"\').where((page) => page.pages);',
    'dv.paragraph("Total pages: " + books.pages.array().reduce((sum, pages) => sum + pages, 0));',
    'dv.table(["Title", "Pages"], books.sort((page) => page.pages, "desc").map((page) => [page.file.name, page.pages]));',
    '```',
    '',
    '```dataview',
    'TASK FROM "Library"',
    '```',
    '',
  ].join('\n'),
};

test('Dataview renders queries and follows the vault', async ({ open }) => {
  const s = await open({ name: 'dataview', plugins: ['dataview'], notes, pluginData: { dataview: { enableDataviewJs: true } } });
  const { page } = s;
  await s.openNote('Library/Shelf.md', 'preview');
  const preview = page.locator('.workspace-leaf.mod-active .markdown-preview-view');
  const table = preview.locator('table.dataview.table-view-table').first();
  const rows = (): Promise<string[]> => table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()).join(' | ')));

  await s.check('reading view: a TABLE query renders one row per matching note, sorted, with frontmatter and inline fields', async () => {
    await expect(table).toBeVisible({ timeout: 15_000 });
    await expect(table.locator('thead th')).toHaveText([/^File\s*3$/, 'author', 'rating', 'status']);
    expect(await rows()).toEqual(['Dune | Frank Herbert | 5 | finished', 'Solaris | Stanisław Lem | 4 | reading', 'Ubik | Philip K. Dick | 3 | queued']);
  });
  await s.check('reading view: a LIST query renders the tagged notes as links', async () => {
    const items = preview.locator('ul.dataview.list-view-ul > li');
    await expect(items).toHaveText(['Dune', 'Solaris', 'Ubik']);
    await expect(items.first().locator('a.internal-link')).toHaveAttribute('data-href', 'Library/Dune.md');
  });
  await s.check('reading view: inline queries are replaced by their values', async () => {
    await expect(preview.locator('.dataview-inline-query')).toHaveText(['Shelf', '42']);
    await expect(preview.locator('.dataview-error')).toHaveCount(0);
  });
  await s.check('reading view: a dataviewjs block runs and renders a paragraph and a table', async () => {
    const block = preview.locator('.block-language-dataviewjs');
    await expect(block).toContainText('Total pages: 1018');
    await expect(block.locator('table tbody tr')).toHaveText([/Dune\s*612/, /Solaris\s*204/, /Ubik\s*202/]);
  });
  await s.shot('reading view');

  await s.check('results update after a note is changed in the app', async () => {
    await page.evaluate(async () => {
      const app = (window as any).app;
      const file = app.vault.getAbstractFileByPath('Library/Ubik.md');
      await app.vault.process(file, (text: string) => text.replace('rating: 3', 'rating: 6').replace('status:: queued', 'status:: finished'));
    });
    await expect.poll(rows, { timeout: 15_000 }).toEqual(['Ubik | Philip K. Dick | 6 | finished', 'Dune | Frank Herbert | 5 | finished', 'Solaris | Stanisław Lem | 4 | reading']);
  });
  await s.check('results update after a note is added on the server by another client', async () => {
    await s.writeOutside('Library/Roadside Picnic.md', '---\nauthor: Arkady and Boris Strugatsky\nrating: 2\npages: 224\ntags: [book]\n---\n\nstatus:: queued\n');
    await expect.poll(rows, { timeout: 20_000 }).toContain('Roadside Picnic | Arkady and Boris Strugatsky | 2 | queued');
    await expect(preview.locator('ul.dataview.list-view-ul > li')).toHaveText(['Dune', 'Roadside Picnic', 'Solaris', 'Ubik']);
    await expect(preview.locator('.block-language-dataviewjs')).toContainText('Total pages: 1242');
  });
  await s.shot('reading view after changes');

  await s.check('a TASK query lists a task from another note and ticking it rewrites that note', async () => {
    const task = preview.locator('.block-language-dataview li.task-list-item', { hasText: 'Return Ubik to the library' });
    await expect(task).toBeVisible();
    await task.locator('input[type=checkbox]').click();
    await expect.poll(() => s.read('Library/Ubik.md'), { timeout: 10_000 }).toContain('- [x] Return Ubik to the library');
  });

  await s.openNote('Library/Shelf.md', 'source');
  const editor = page.locator('.workspace-leaf.mod-active .cm-content');
  await s.check('live preview: the same blocks render as widgets inside the editor', async () => {
    await expect(editor.locator('.cm-preview-code-block table.dataview.table-view-table').first().locator('tbody tr')).toHaveCount(4, { timeout: 15_000 });
    await expect(editor.locator('.cm-preview-code-block ul.dataview.list-view-ul > li')).toHaveCount(4);
    await expect(editor.locator('.dataview.dataview-inline')).toHaveText(['Shelf', '42']);
    await expect(editor.locator('.cm-preview-code-block .block-language-dataviewjs')).toContainText('Total pages: 1242');
  });
  await s.shot('live preview');

  await s.check('a link in a result opens the note it points to', async () => {
    await editor.locator('.cm-preview-code-block ul.dataview.list-view-ul a.internal-link', { hasText: 'Solaris' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path)).toBe('Library/Solaris.md');
  });
});
