import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// A first look, before the full conformance suite exists: do the public bundles of the acceptance
// plugins load in the composed app? The bundles are third-party files kept outside the repository;
// the test is skipped when they are not there.
const BUNDLES = process.env.HAKDOC_PLUGIN_BUNDLES ?? path.resolve('.research/plugins');
const PLUGINS = ['dataview', 'templater-obsidian', 'calendar', 'obsidian-tasks-plugin', 'obsidian-kanban', 'obsidian-style-settings', 'copilot', 'voice'];

test('acceptance plugins load in the composed app', async ({ page, request }) => {
  test.skip(!(await fs.stat(BUNDLES).catch(() => null)), `no plugin bundles at ${BUNDLES}`);
  test.setTimeout(120_000);
  const ids: string[] = [];
  for (const folder of PLUGINS) {
    const dir = path.join(BUNDLES, folder);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    ids.push(manifest.id);
    for (const name of ['manifest.json', 'main.js', 'styles.css']) {
      const data = await fs.readFile(path.join(dir, name)).catch(() => null);
      if (!data) continue;
      const response = await request.put(`/api/fs/file?path=${encodeURIComponent(`.obsidian/plugins/${manifest.id}/${name}`)}`, {
        data,
        headers: { 'x-hakdoc-client': 'conformance', 'content-type': 'application/octet-stream' },
      });
      expect(response.ok()).toBe(true);
    }
  }
  await request.put('/api/fs/file?path=.obsidian%2Fcommunity-plugins.json', {
    data: JSON.stringify(ids),
    headers: { 'x-hakdoc-client': 'conformance', 'content-type': 'application/octet-stream' },
  });
  const { appId } = await (await request.get('/api/health')).json();
  await page.addInitScript((key) => localStorage.setItem(key, 'true'), `enable-plugin-${appId}`);

  const problems: string[] = [];
  const outside = new Set<string>();
  page.on('pageerror', (error) => problems.push(`pageerror: ${(error.stack ?? error.message).split('\n').slice(0, 4).join(' | ')}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 300)}`);
  });
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.hostname !== '127.0.0.1') outside.add(url.host);
  });
  // Nothing leaves the machine during this test.
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());

  await page.goto('/');
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 });
  await page.waitForTimeout(3000);
  const report = await page.evaluate((wanted) => {
    const app = (window as any).app;
    return {
      loaded: Object.keys(app.plugins.plugins),
      missing: wanted.filter((id: string) => !app.plugins.plugins[id]),
      loadErrors: app.plugins.loadErrors ?? null,
      views: Object.keys(app.viewRegistry.viewByType ?? {}),
      commands: Object.keys(app.commands.commands).length,
    };
  }, ids);
  console.log('PLUGIN REPORT', JSON.stringify(report, null, 1));
  console.log('PROBLEMS', JSON.stringify(problems, null, 1));
  console.log('OUTSIDE HOSTS', JSON.stringify([...outside]));
  expect(report.missing).toEqual([]);
});
