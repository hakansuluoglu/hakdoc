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
