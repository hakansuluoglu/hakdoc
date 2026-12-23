import { expect, test } from './harness';

// Copilot: the acceptance criterion is that its chat view opens and takes input. Its agent mode
// needs a desktop process and is out of scope; no model is ever called here.
test('Copilot opens its chat view and renders its input', async ({ open }) => {
  const s = await open({
    name: 'copilot',
    plugins: ['copilot'],
    notes: { 'Ideas.md': '# Ideas\n\nA lighthouse keeper who catalogues the fog.\n' },
  });
  const { page } = s;
  const view = page.locator('.workspace-leaf-content[data-type="copilot-chat-view"]');
  const input = view.locator('[contenteditable="true"][data-lexical-editor="true"]');
  await s.openNote('Ideas.md', 'source');

  await s.check('the plugin starts without its "failed to start" notice and registers the chat views of the mobile profile', async () => {
    // Its start-up continues after `onload` returns.
    await page.waitForTimeout(3000);
    const state = await page.evaluate(() => {
      const app = (window as any).app;
      return {
        views: Object.keys(app.viewRegistry.viewByType).filter((type) => type.includes('copilot')).sort(),
        loaded: !!app.plugins.plugins.copilot,
        notices: ((window as any).__conformanceNotices as string[]).filter((text) => /copilot/i.test(text)),
        protocol: Array.from(app.workspace.protocolHandlers?.keys?.() ?? []).includes('copilot-chat'),
      };
    });
    expect(state).toEqual({ views: ['copilot-chat-view', 'copilot-relevant-notes-view', 'obsidian-copilot-apply-view'], loaded: true, notices: [], protocol: true });
  });

  await s.check('its ribbon button opens the chat view in the right sidebar, in view', async () => {
    await s.ribbon('Open Copilot Quick Chat');
    await expect(view).toBeVisible();
    const where = await page.evaluate(() => {
      const app = (window as any).app;
      const leaf = app.workspace.getLeavesOfType('copilot-chat-view')[0];
      return { inRightSidebar: leaf?.getRoot() === app.workspace.rightSplit, sidebarOpen: !app.workspace.rightSplit.collapsed };
    });
    expect(where).toEqual({ inRightSidebar: true, sidebarOpen: true });
  });

  await s.check('the chat view renders its input, the note in context and its controls', async () => {
    await expect(input).toBeVisible({ timeout: 15_000 });
    await expect(view).toContainText('Your AI assistant');
    await expect(view).toContainText('Ideas');
    await expect(view.locator('button[aria-label="New chat"]')).toBeVisible();
    await expect(view.locator('button[aria-label="Chat history"]')).toBeVisible();
    const box = (await input.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.width).toBeGreaterThan(150);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    // Nothing of the shell lies over the bottom of the pane, where the send row is. Asked until it
    // holds: on the phone the drawer is still sliding in, and what is under a point changes with it.
    const covered = (): Promise<string[]> =>
      view.evaluate((el) => {
        const content = el.querySelector('.view-content')!.getBoundingClientRect();
        const hits = [0.2, 0.5, 0.9].map((share) => document.elementFromPoint(content.left + content.width * share, content.bottom - 12));
        return hits.filter((hit) => !hit || !el.contains(hit)).map((hit) => (hit as HTMLElement | null)?.className ?? 'nothing');
      });
    await expect.poll(covered, { timeout: 5_000 }).toEqual([]);
    await s.shot('chat view');
  });

  await s.check('the input takes typed text', async () => {
    await input.click();
    await page.keyboard.type('What is this note about?');
    await expect(input).toContainText('What is this note about?');
    await s.shot('typed question');
  });

  await s.check('the settings tab of the plugin renders its sections', async () => {
    await page.evaluate(() => (window as any).app.setting.open());
    const dialog = page.locator('.modal.mod-settings');
    await dialog.locator('.vertical-tab-nav-item', { hasText: 'Copilot' }).click();
    await expect(dialog).toContainText('Copilot settings');
    await expect(dialog.getByRole('tab', { name: 'Basic' }).or(dialog.locator('button', { hasText: /^Basic$/ })).first()).toBeVisible();
    await expect(dialog).toContainText('Default model');
    await s.shot('settings tab');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  await s.check('the "toggle chat window" command closes the chat and opens it again', async () => {
    expect(await s.command('copilot:chat-toggle-window')).toBe(true);
    await expect(view).toHaveCount(0);
    expect(await s.command('copilot:chat-toggle-window')).toBe(true);
    await expect(view).toHaveCount(1);
  });

  s.blocked('a question is answered by a model', 'out of scope: no model is called in a conformance run, and none is configured');
  s.blocked('agent mode (Claude Code, Codex, OpenCode sessions)', 'out of scope by decision: it starts desktop processes, which a browser host cannot do; the plugin itself says "Agent settings are available on desktop"');
});
