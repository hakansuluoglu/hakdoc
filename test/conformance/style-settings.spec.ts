import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './harness';

// Style Settings: the settings a snippet declares in its `@settings` comment are listed, and a
// change made there restyles the page at once and survives a reload.
const snippet = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/reading-room.css'), 'utf8');

test('Style Settings lists the settings a snippet declares and applies changes to the page', async ({ open }) => {
  const s = await open({
    name: 'style-settings',
    plugins: ['style-settings'],
    snippets: { 'reading-room': snippet },
    notes: { 'Room.md': '# The reading room\n\nQuiet, please. The long table by the window is free in the mornings.\n' },
    // The error of the known failure below, thrown by the plugin at start-up.
    allowPageErrors: [/view\.setSettings is not a function/],
    allowConsole: [/view\.setSettings is not a function/],
  });
  const { page } = s;
  // The note stays open in its own tab while the settings are changed in another one.
  const heading = page.locator('.workspace-leaf-content[data-type="markdown"] .markdown-preview-view h1', { hasText: 'The reading room' }).first();
  const headingStyle = (): Promise<{ size: string; rule: string; color: string; spacing: string }> =>
    heading.evaluate((el) => {
      const style = getComputedStyle(el);
      return { size: style.fontSize, rule: style.borderBottomStyle, color: style.color, spacing: style.letterSpacing };
    });
  const view = page.locator('.workspace-leaf-content[data-type="style-settings"]');
  const setting = (root: typeof view, name: string) => root.locator('.style-settings-container .setting-item', { has: page.locator('.setting-item-name', { hasText: name }) });

  await s.openNote('Room.md', 'preview');
  await s.check('the snippet is applied with its defaults before anything is changed', async () => {
    await expect(page.locator('body')).toHaveClass(/css-settings-manager/);
    expect(await headingStyle()).toMatchObject({ size: '30px', rule: 'solid', color: 'rgb(122, 62, 18)' });
    expect((await headingStyle()).spacing).not.toBe('4px');
  });

  await s.check('the Style Settings view lists the section and every setting the snippet declares', async () => {
    expect(await s.command('obsidian-style-settings:show-style-settings-leaf')).toBe(true);
    await expect(view).toBeVisible();
    const section = view.locator('.style-settings-heading[data-id="reading-room"]');
    await expect(section).toContainText('Reading room');
    await section.locator('.setting-item-name').click();
    await expect(view.locator('.style-settings-container .setting-item .setting-item-name')).toHaveText(['Spaced titles', 'Title size', 'Rule under titles', 'Title colour']);
    await expect(setting(view, 'Spaced titles').locator('.setting-item-description')).toContainText('wide letter spacing');
    await expect(setting(view, 'Title size').locator('.setting-item-description')).toContainText('Default: 30');
    await s.shot('settings view');
  });
  await s.check('the view is padded and each control sits right under its setting text', async () => {
    const layout = await view.evaluate((el) => {
      const content = el.querySelector('.view-content')!.getBoundingClientRect();
      const search = el.querySelector('.search-input-container')!.getBoundingClientRect();
      const gaps = Array.from(el.querySelectorAll('.style-settings-container .setting-item'), (item) => {
        const info = item.querySelector('.setting-item-info')!.getBoundingClientRect();
        const control = item.querySelector('.setting-item-control')!.getBoundingClientRect();
        return Math.round(control.top - info.bottom);
      });
      return { inset: Math.round(search.left - content.left), gaps };
    });
    expect(layout.inset).toBeGreaterThanOrEqual(12);
    for (const gap of layout.gaps) expect(gap).toBeLessThan(24);
  });

  await s.check('a class toggle adds its class to the page and the rule that depends on it applies', async () => {
    await setting(view, 'Spaced titles').locator('.checkbox-container').click();
    await expect(page.locator('body')).toHaveClass(/(^|\s)rr-spaced(\s|$)/);
    expect((await headingStyle()).spacing).toBe('4px');
  });
  await s.check('a number setting sets its variable and the heading is resized', async () => {
    const input = setting(view, 'Title size').locator('input[type="text"]');
    await expect(input).toHaveValue('30');
    await input.fill('44');
    await expect.poll(async () => (await headingStyle()).size, { timeout: 5000 }).toBe('44px');
    // The plugin keeps its variables in a stylesheet of its own.
    expect(await page.evaluate(() => document.getElementById('css-settings-manager')?.textContent ?? '')).toContain('--rr-title-size: 44px');
  });
  await s.check('a choice setting sets its variable and the heading rule changes', async () => {
    await setting(view, 'Rule under titles').locator('select').selectOption('dashed');
    await expect.poll(async () => (await headingStyle()).rule, { timeout: 5000 }).toBe('dashed');
  });
  await s.check('a colour setting opens its picker and the colour that is saved there is applied', async () => {
    await setting(view, 'Title colour').locator('.pcr-button').click();
    const picker = page.locator('.pcr-app.visible');
    await expect(picker).toBeVisible();
    await s.shot('colour picker');
    await picker.locator('input.pcr-result').fill('#0A5C36');
    await picker.locator('input.pcr-result').press('Enter');
    await picker.locator('input.pcr-save').click();
    await expect.poll(async () => (await headingStyle()).color, { timeout: 5000 }).toBe('rgb(10, 92, 54)');
  });

  await s.check('the note shows the changes', async () => {
    await page.evaluate(() => {
      const app = (window as any).app;
      app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('markdown')[0], { focus: true });
    });
    await expect(heading).toBeVisible();
    await s.shot('note restyled');
    expect(await headingStyle()).toMatchObject({ size: '44px', rule: 'dashed', spacing: '4px' });
  });

  await s.check('the changes are stored in the plugin data', async () => {
    await expect
      .poll(async () => ((await s.exists('.obsidian/plugins/obsidian-style-settings/data.json')) ? JSON.parse(await s.read('.obsidian/plugins/obsidian-style-settings/data.json')) : {}), { timeout: 10_000 })
      .toMatchObject({ 'reading-room@@rr-spaced': true, 'reading-room@@rr-title-size': 44, 'reading-room@@rr-rule': 'dashed' });
  });

  await s.known(
    'the changes are applied again after a reload while the Style Settings tab is still open behind the note',
    'the restored background tab is a deferred view, and Style Settings 1.0.9 calls view.setSettings on it before it applies the saved settings',
    async () => {
      // The note is in front, the plugin's tab behind it; the layout is saved a moment later.
      await page.waitForTimeout(2500);
      await s.reload();
      await expect(page.locator('body')).toHaveClass(/(^|\s)rr-spaced(\s|$)/, { timeout: 5000 });
    },
  );

  await s.check('the changes are applied again after a reload once the Style Settings tab is closed', async () => {
    await page.evaluate(() => (window as any).app.workspace.detachLeavesOfType('style-settings'));
    await page.waitForTimeout(2500);
    await s.reload();
    await expect(page.locator('body')).toHaveClass(/(^|\s)rr-spaced(\s|$)/);
    // The note's tab is in the background after the reload and is built when it is shown.
    await page.evaluate(() => {
      const app = (window as any).app;
      app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('markdown')[0], { focus: true });
    });
    await expect.poll(headingStyle, { timeout: 10_000 }).toMatchObject({ size: '44px', rule: 'dashed', spacing: '4px' });
  });

  await s.check('the same settings are in the plugin tab of the settings dialog, and its reset button restores a default', async () => {
    await page.evaluate(() => (window as any).app.setting.open());
    const dialog = page.locator('.modal.mod-settings');
    await expect(dialog).toBeVisible();
    await dialog.locator('.vertical-tab-nav-item', { hasText: 'Style Settings' }).click();
    const section = dialog.locator('.style-settings-heading[data-id="reading-room"]');
    await expect(section).toBeVisible();
    if (await section.evaluate((el) => el.classList.contains('is-collapsed'))) await section.locator('.setting-item-name').click();
    const size = setting(dialog as unknown as typeof view, 'Title size');
    await expect(size.locator('input[type="text"]')).toHaveValue('44');
    await s.shot('settings dialog tab');
    await size.locator('.setting-item-control .clickable-icon, .setting-item-control .extra-setting-button').first().click();
    await expect.poll(async () => (await headingStyle()).size, { timeout: 5000 }).toBe('30px');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
