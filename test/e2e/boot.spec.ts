import { expect, test } from '@playwright/test';

// The integration gate: the built app starts on the fixture vault in a real browser.
test('the app boots on the fixture vault and reaches layout-ready', async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`);
  });

  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`http ${response.status()}: ${response.request().method()} ${response.url()}`);
  });
  await page.goto('/');
  const state = await page
    .waitForFunction(
      () => {
        const app = (window as unknown as { app?: any }).app;
        return app?.workspace?.layoutReady === true;
      },
      undefined,
      { timeout: 20_000 },
    )
    .then(() => 'ready')
    .catch(() => 'timeout');

  await page.waitForTimeout(1000);
  await page.screenshot({ path: testInfo.outputPath('boot.png') });
  const summary = await page.evaluate(() => {
    const app = (window as unknown as { app?: any }).app;
    return {
      hasApp: !!app,
      layoutReady: app?.workspace?.layoutReady ?? null,
      files: app?.vault?.getFiles?.().length ?? null,
      markdownFiles: app?.vault?.getMarkdownFiles?.().length ?? null,
      cacheInitialized: app?.metadataCache?.initialized ?? null,
      parseBackend: app?.metadataCache?.firstPassStats?.backend ?? null,
      leaves: (() => {
        const types: string[] = [];
        app?.workspace?.iterateAllLeaves?.((leaf: any) => types.push(leaf.view?.getViewType?.()));
        return types;
      })(),
      bodyClass: document.body.className,
      splash: document.querySelector('.app-splash')?.textContent ?? null,
      commands: Object.keys(app?.commands?.commands ?? {}).length,
    };
  });
  console.log('BOOT SUMMARY', JSON.stringify(summary, null, 2));
  console.log('PROBLEMS', JSON.stringify(problems, null, 2));
  expect(state).toBe('ready');
  expect(problems).toEqual([]);
});

test('a note opens in the editor, typing is saved, and the reading view renders it', async ({ page, request }, testInfo) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`error: ${message.text()}`);
  });
  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 20_000 });

  const note = `Boot ${testInfo.project.name}.md`;
  await page.evaluate(async (path) => {
    const app = (window as any).app;
    await app.vault.create(path, '# Heading\n\nA [[Welcome]] link and **bold**.\n');
    // A leaf keeps its mode when it navigates, and an earlier run may have left it in reading view.
    await app.workspace.openLinkText(path, '', false, { state: { mode: 'source' } });
  }, note);

  const content = page.locator('.workspace-leaf.mod-active .cm-content');
  await expect(content).toBeVisible({ timeout: 10_000 }).catch(async (error) => {
    const info = await page.evaluate(() => {
      const app = (window as any).app;
      const leaves: string[] = [];
      app.workspace.iterateAllLeaves((leaf: any) => {
        const r = leaf.containerEl.getBoundingClientRect();
        leaves.push(`${leaf.view.getViewType()} "${leaf.getDisplayText?.()}" class="${leaf.containerEl.className}" ${Math.round(r.width)}x${Math.round(r.height)} active=${leaf === app.workspace.activeLeaf} mode=${leaf.view.getMode?.()} cm=${leaf.containerEl.querySelectorAll('.cm-content').length}`);
      });
      return leaves;
    });
    throw new Error(`${error.message}\nLEAVES:\n${info.join('\n')}`);
  });
  await expect(content).toContainText('Heading');
  await content.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('typed by the test');
  await page.screenshot({ path: testInfo.outputPath('editor.png') });

  // Saved to the server without any explicit action.
  await expect
    .poll(async () => (await request.get(`/api/fs/file?path=${encodeURIComponent(note)}`)).text(), { timeout: 10_000 })
    .toContain('typed by the test');

  await page.evaluate(async () => {
    const app = (window as any).app;
    const leaf = app.workspace.activeLeaf;
    const state = leaf.getViewState();
    await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
  });
  const preview = page.locator('.workspace-leaf.mod-active .markdown-preview-view');
  await expect(preview.locator('h1')).toHaveText('Heading');
  await expect(preview.locator('a.internal-link')).toHaveText('Welcome');
  await expect(preview.locator('strong')).toHaveText('bold');
  await page.screenshot({ path: testInfo.outputPath('reading.png') });
  expect(problems).toEqual([]);
});
