import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The app shell in a real browser: installability and the offline shell, the update flow, the sync
// indicator with its panel and conflict notice, long press, the context-menu guard, history "back",
// and the frame (zoom, overscroll, theme colour). Engine-specific behaviour of Safari cannot be run
// here; design/manual-checklist.md lists it.

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/web');
const CLIENT = { 'X-Hakdoc-Client': 'shell-e2e' };

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 });
}

async function open(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  await page.goto('/');
  await ready(page);
  return problems;
}

/** Resolves once the service worker controls the page; returns the build version it reports. */
async function controlled(page: Page): Promise<string> {
  return page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    }
    return new Promise<string>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => resolve(event.data.version);
      navigator.serviceWorker.controller!.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    });
  });
}

async function putFile(request: APIRequestContext, vaultPath: string, data: string): Promise<void> {
  const response = await request.put(`/api/fs/file?path=${encodeURIComponent(vaultPath)}`, { data, headers: { ...CLIENT, 'Content-Type': 'application/octet-stream' } });
  expect(response.ok(), `PUT ${vaultPath}`).toBe(true);
}

async function serverText(request: APIRequestContext, vaultPath: string): Promise<string> {
  return (await request.get(`/api/fs/file?path=${encodeURIComponent(vaultPath)}`)).text();
}

/** Creates a note and opens it in the editor of the active tab. */
async function openNote(page: Page, notePath: string, text: string): Promise<void> {
  await page.evaluate(
    async ([file, body]) => {
      const app = (window as any).app;
      if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, body);
      await app.workspace.openLinkText(file, '', false, { state: { mode: 'source' } });
    },
    [notePath, text],
  );
  await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeVisible();
}

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.locator('.workspace-leaf.mod-active .cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

/** The indicator a user of this profile sees: the status bar item with a pointer, the header button on touch. */
function indicator(page: Page, phone: boolean) {
  return phone ? page.locator('.workspace-leaf.mod-active .view-action.hakdoc-sync-status') : page.locator('.status-bar-item.hakdoc-sync-status');
}

/** Resolves once the note's edit sits in the offline queue. */
async function queued(page: Page, notePath: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as any).app.vault.adapter.queuedWrites().map((entry: any) => entry.path)), { timeout: 30_000 })
    .toContain(notePath);
}

const cut = (page: Page): Promise<void> => page.route('**/api/fs/**', (route) => route.abort('internetdisconnected'));
const restore = (page: Page): Promise<void> => page.unroute('**/api/fs/**');

test.describe('installable app and offline shell', () => {
  test('the manifest, the icons and the page metadata are what installation needs', async ({ page, request }) => {
    await open(page);
    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
    const manifest = await (await request.get(manifestHref!)).json();
    expect(manifest).toMatchObject({ name: 'HakDoc', display: 'standalone', start_url: '/', scope: '/' });
    for (const icon of manifest.icons) {
      const response = await request.get(icon.src);
      expect(response.ok(), icon.src).toBe(true);
      expect(response.headers()['content-type']).toBe('image/png');
    }
    for (const href of await page.locator('link[rel="apple-touch-icon"], link[rel="icon"]').evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href))) {
      expect((await request.get(href)).ok(), href).toBe(true);
    }
    expect(await page.locator('meta[name="apple-mobile-web-app-capable"]').getAttribute('content')).toBe('yes');
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover');
  });

  test('the service worker precaches everything a start needs, and nothing of the vault', async ({ page, request }) => {
    const assets = new Set<string>();
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.startsWith('/assets/')) assets.add(url.pathname);
    });
    const problems = await open(page);
    const version = await controlled(page);
    const manifest = await (await request.get('/shell-manifest.json')).json();
    expect(version).toBe(manifest.version);

    // Every file the start asked for is on the precache list: a later start needs no network for the shell.
    expect([...assets].filter((asset) => !manifest.precache.includes(asset))).toEqual([]);
    // The on-demand chunks are not on it.
    expect(manifest.precache.filter((file: string) => /mermaid|tex-chtml|pdf|prism/.test(file))).toEqual([]);

    const caches = await page.evaluate(async () => {
      const out: Record<string, string[]> = {};
      for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((req) => new URL(req.url).pathname);
      return out;
    });
    const shell = caches[`hakdoc-shell-${version}`]!;
    expect(shell).toEqual(expect.arrayContaining(['/', '/manifest.webmanifest', ...manifest.precache]));
    expect(Object.values(caches).flat().filter((url) => url.startsWith('/api'))).toEqual([]);
    expect(Object.keys(caches).filter((name) => name.startsWith('hakdoc-shell-'))).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  test('an on-demand chunk is cached once it has been used', async ({ page }) => {
    await open(page);
    await controlled(page);
    const before = await page.evaluate(async () => (await (await caches.open('hakdoc-runtime')).keys()).length);
    // The fixture's tour has a diagram and maths: opening it in the reading view loads their chunks.
    await page.evaluate(async () => {
      await (window as any).app.workspace.openLinkText('Markdown Tour.md', '', false, { state: { mode: 'preview' } });
    });
    await expect
      .poll(async () => page.evaluate(async () => (await (await caches.open('hakdoc-runtime')).keys()).map((req) => new URL(req.url).pathname)), { timeout: 15_000 })
      .not.toHaveLength(before);
    const runtime = await page.evaluate(async () => (await (await caches.open('hakdoc-runtime')).keys()).map((req) => new URL(req.url).pathname));
    expect(runtime.every((url) => url.startsWith('/assets/'))).toBe(true);
  });

  test('with the server unreachable the app still opens, says so calmly, and starts by itself when the server is back', async ({ page, context }) => {
    await open(page);
    await controlled(page);
    await context.setOffline(true);
    const response = await page.reload();
    // The page came from the cache, not from a server that happened to answer.
    expect(response?.fromServiceWorker()).toBe(true);
    const screen = page.locator('.app-splash.mod-error.mod-offline');
    await expect(screen).toBeVisible({ timeout: 15_000 });
    await expect(screen.locator('h1')).toHaveText('The HakDoc server cannot be reached');
    await expect(screen.locator('.app-splash-status')).toHaveText('HakDoc opens by itself as soon as the server answers.');
    await expect(screen.getByRole('button', { name: 'Try again' })).toBeFocused();
    // The cause is there for whoever wants it, folded away.
    await expect(screen.locator('details')).not.toHaveAttribute('open', '');
    const box = await screen.getByRole('button', { name: 'Try again' }).boundingBox();
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44);

    await context.setOffline(false);
    await ready(page);
    await expect(page.locator('.app-splash')).toHaveCount(0);
  });
});

test.describe('updates', () => {
  test('a new deployment is announced and applied on the user\'s word, with the open note saved first', async ({ page, request }, testInfo) => {
    const swPath = path.join(dist, 'sw.js');
    const original = await readFile(swPath, 'utf8');
    try {
      await open(page);
      const version = await controlled(page);
      const note = `Shell update ${testInfo.project.name}.md`;
      await openNote(page, note, 'before the update\n');
      await page.evaluate(() => ((window as any).__sameDocument = true));

      // "Deploy": the same files under a new version.
      await writeFile(swPath, original.replace(`"version":"${version}"`, `"version":"${version}-next"`));
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        await registration!.update();
      });
      const notice = page.locator('.notice.mod-update');
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await expect(notice).toContainText('A new version of HakDoc is ready.');

      // Nothing reloads by itself, also not while typing.
      await typeAtEnd(page, 'typed while the update waits');
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
      await expect(notice).toBeVisible();

      // The command palette's way in is there too.
      expect(await page.evaluate(() => !!(window as any).app.commands.findCommand('hakdoc:apply-update'))).toBe(true);

      await notice.getByRole('button', { name: 'Reload' }).click();
      await page.waitForFunction(() => (window as any).__sameDocument === undefined, undefined, { timeout: 20_000 });
      await ready(page);
      expect(await controlled(page)).toBe(`${version}-next`);
      // The old version's cache is gone.
      expect(await page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith('hakdoc-shell-')))).toEqual([`hakdoc-shell-${version}-next`]);
      // What was typed a moment before the reload reached the server.
      expect(await serverText(request, note)).toContain('typed while the update waits');
      await expect(page.locator('.notice.mod-update')).toHaveCount(0);
    } finally {
      await writeFile(swPath, original);
    }
  });

  test('a waiting version that a newer deployment replaces leaves no cache behind', async ({ page }) => {
    const swPath = path.join(dist, 'sw.js');
    const original = await readFile(swPath, 'utf8');
    let version = '';
    const waitingVersion = (): Promise<string | null> =>
      page.evaluate(async () => {
        const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
        if (!waiting) return null;
        return new Promise<string>((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => resolve(event.data.version);
          waiting.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
        });
      });
    const deploy = async (next: string): Promise<void> => {
      await writeFile(swPath, original.replace(`"version":"${version}"`, `"version":"${next}"`));
      await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
      await expect.poll(waitingVersion, { timeout: 15_000 }).toBe(next);
    };
    try {
      await open(page);
      version = await controlled(page);
      // Two deployments while the notice is ignored: the first one waits and is then replaced.
      await deploy(`${version}-next`);
      await deploy(`${version}-later`);
      await expect
        .poll(() => page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith('hakdoc-shell-')).sort()))
        .toEqual([`hakdoc-shell-${version}`, `hakdoc-shell-${version}-later`]);
      // The open page still runs on its own version's files.
      expect(await controlled(page)).toBe(version);
    } finally {
      await writeFile(swPath, original);
    }
  });
});

test.describe('sync status', () => {
  test('saved, saving, offline with a count, and the panel with retry and discard', async ({ page, request }, testInfo) => {
    const phone = testInfo.project.name === 'phone';
    const problems = await open(page);
    const status = indicator(page, phone);
    // There from the first screen on, also when no note is open yet.
    await page.evaluate(() => {
      const workspace = (window as any).app.workspace;
      workspace.setActiveLeaf(workspace.getLeaf('tab'), { focus: true });
    });
    expect(await page.evaluate(() => (window as any).app.workspace.activeLeaf.view.getViewType())).toBe('empty');
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Saved');
    const note = `Shell sync ${testInfo.project.name}.md`;
    await openNote(page, note, 'start\n');
    await expect(status).toBeVisible();
    // One per tab of the main area, none in the side panes.
    expect(await page.locator('.workspace-drawer .hakdoc-sync-status').count()).toBe(0);
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Saved');
    if (phone) {
      const box = await status.boundingBox();
      expect(Math.round(Math.min(box!.width, box!.height))).toBeGreaterThanOrEqual(44);
    } else {
      await expect(status).toHaveText('Saved');
    }

    await typeAtEnd(page, 'first edit');
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Saving…');
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Saved', { timeout: 10_000 });
    expect(await serverText(request, note)).toContain('first edit');

    // The connection goes away: the edit is kept and counted.
    await cut(page);
    await typeAtEnd(page, ' offline edit');
    await queued(page, note);
    // Layout and settings files wait in the same queue; the count is of the user's own changes.
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Offline · 1 change waiting');
    if (phone) await expect(status).toHaveAttribute('data-sync-count', '1');

    // The panel: by pointer or finger from the indicator.
    await status.click();
    const panel = page.locator('.modal.mod-sync');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.sync-panel-state-label')).toHaveText('Offline · 1 change waiting');
    const row = panel.locator('.sync-panel-list:not(.mod-settings) .sync-panel-item[data-state="pending"]');
    await expect(row).toHaveCount(1);
    await expect(row.locator('.sync-panel-item-name')).toHaveText(note);
    await expect(row.locator('.sync-panel-item-state')).toHaveText('Waiting to be sent');
    await page.screenshot({ path: testInfo.outputPath('panel-offline.png') });
    if (phone) {
      for (const button of await panel.locator('button:visible').all()) {
        // Rounded: fractional device pixels put a 44 px box at 43.99998.
        expect(Math.round((await button.boundingBox())!.height), await button.textContent() ?? '').toBeGreaterThanOrEqual(44);
      }
    }

    // Back on line: "Check connection" sends what waited. (The app also finds the connection again
    // by itself, and then the button is gone before it can be pressed.)
    await restore(page);
    await panel.getByRole('button', { name: 'Check connection' }).click({ timeout: 3000 }).catch(() => undefined);
    await expect(panel.locator('.sync-panel-state-label')).toHaveText('Saved', { timeout: 15_000 });
    await expect(panel.locator('.sync-panel-empty')).toHaveText('Nothing is waiting to be sent.');
    expect(await serverText(request, note)).toContain('offline edit');

    // Discard: asked first, and gone only after "Discard".
    await cut(page);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await typeAtEnd(page, ' thrown away');
    await queued(page, note);
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Offline · 1 change waiting');
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc:show-sync'));
    await panel.getByRole('button', { name: `Discard the unsent change to ${note}` }).click();
    const question = page.locator('.modal-container.mod-confirmation');
    await expect(question).toContainText('exists only on this device');
    await question.getByRole('button', { name: 'Keep' }).click();
    await expect(row).toHaveCount(1);
    await panel.getByRole('button', { name: `Discard the unsent change to ${note}` }).click();
    await question.getByRole('button', { name: 'Discard' }).click();
    await expect(row).toHaveCount(0);
    await expect(panel.locator('.sync-panel-empty')).toBeVisible();
    await expect(panel.locator('.sync-panel-state-label')).toHaveText('Offline');
    await restore(page);
    await panel.getByRole('button', { name: 'Check connection' }).click({ timeout: 3000 }).catch(() => undefined);
    await expect(panel.locator('.sync-panel-state-label')).not.toHaveText('Offline', { timeout: 15_000 });
    expect(await serverText(request, note)).not.toContain('thrown away');
    expect(problems).toEqual([]);
  });

  test('an offline edit that meets a newer version becomes a copy, and "Open both" shows the two', async ({ page, request }, testInfo) => {
    const phone = testInfo.project.name === 'phone';
    await open(page);
    const note = `Shell conflict ${testInfo.project.name}.md`;
    await openNote(page, note, 'shared text\n');
    await cut(page);
    await typeAtEnd(page, 'my offline words');
    await queued(page, note);
    await expect(indicator(page, phone)).toHaveAttribute('aria-label', 'Sync status: Offline · 1 change waiting');
    // Another device changes the note meanwhile.
    await putFile(request, note, 'shared text\nwritten elsewhere\n');
    await restore(page);
    await page.evaluate(() => (window as any).app.vault.adapter.probe().then(() => (window as any).app.vault.adapter.flush()));

    const notice = page.locator('.notice.mod-sync-conflict');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(notice).toContainText('met a newer version from another device');
    // One notice per conflict, not two.
    await expect(page.locator('.notice', { hasText: 'met a newer version' })).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('conflict-notice.png') });
    await notice.getByRole('button', { name: 'Open both' }).click();

    const titles = async (): Promise<string[]> =>
      page.evaluate(() => {
        const out: string[] = [];
        (window as any).app.workspace.iterateRootLeaves((leaf: any) => out.push(leaf.view?.file?.path ?? ''));
        return out;
      });
    await expect.poll(titles).toEqual(expect.arrayContaining([note, expect.stringContaining('(conflict')]));
    // The copy is the one in front.
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.activeLeaf.view.file?.path ?? '')).toContain('(conflict');
    if (!phone) {
      // Side by side: two panes next to each other, the note on the left.
      const boxes = await page.evaluate(() => {
        const out: Array<{ path: string; left: number; width: number }> = [];
        (window as any).app.workspace.iterateRootLeaves((leaf: any) => {
          const rect = leaf.containerEl.getBoundingClientRect();
          if (leaf.view?.file && rect.width > 0) out.push({ path: leaf.view.file.path, left: rect.left, width: rect.width });
        });
        return out;
      });
      const original = boxes.find((box) => box.path === note)!;
      const copy = boxes.find((box) => box.path.includes('(conflict'))!;
      expect(copy.left).toBeGreaterThanOrEqual(original.left + original.width - 1);
    }
    await page.screenshot({ path: testInfo.outputPath('open-both.png') });
    // The copy holds the user's words; the note the other device's.
    const copyPath = (await titles()).find((title) => title.includes('(conflict'))!;
    expect(await serverText(request, copyPath)).toContain('my offline words');
    expect(await serverText(request, note)).toContain('written elsewhere');

    // The panel keeps the conflict listed after the notice is gone.
    await page.evaluate(() => (window as any).app.shell.openSyncPanel());
    await expect(page.locator('.modal.mod-sync').getByRole('button', { name: `Open ${note} and its conflict copy side by side` })).toBeVisible();
  });
});

test.describe('scrolling a note', () => {
  test('a note scrolled to its very end still shows its last line, below the header', async ({ page }, testInfo) => {
    await open(page);
    const lines = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}`).join('\n');
    await openNote(page, `Shell scroll ${testInfo.project.name}.md`, `${lines}\nThe last line`);
    const leaf = page.locator('.workspace-leaf.mod-active');
    const scroller = leaf.locator('.cm-scroller');
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const last = leaf.locator('.cm-line', { hasText: 'The last line' });
    await expect(last).toBeVisible();
    // Scrolled as far as it goes, settled.
    await expect.poll(() => scroller.evaluate((el) => Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight) < 2)).toBe(true);
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const at = await page.evaluate(() => {
      const pane = document.querySelector('.workspace-leaf.mod-active')!;
      const line = [...pane.querySelectorAll('.cm-line')].find((el) => el.textContent === 'The last line')!.getBoundingClientRect();
      const header = pane.querySelector('.view-header')!.getBoundingClientRect();
      const box = pane.querySelector('.cm-scroller')!.getBoundingClientRect();
      const hit = document.elementFromPoint(line.left + 20, line.top + line.height / 2);
      return { lineTop: line.top, lineBottom: line.bottom, headerBottom: header.bottom, boxTop: box.top, boxBottom: box.bottom, onLine: !!hit?.closest('.cm-line') };
    });
    // In view, under nothing: not above the pane, and not beneath the header that floats on a phone.
    expect(at.lineTop).toBeGreaterThanOrEqual(Math.max(at.boxTop, at.headerBottom));
    expect(at.lineBottom).toBeLessThanOrEqual(at.boxBottom);
    expect(at.onLine).toBe(true);
    // And it does get to the top part of the pane: the space after the text is still there.
    expect(at.lineTop - at.boxTop).toBeLessThan(0.4 * (at.boxBottom - at.boxTop));
  });

  test('the reading view shows text where the reader scrolls to, also while the note is still being rendered', async ({ page }, testInfo) => {
    await open(page);
    const body = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join('\n\n');
    const result = await page.evaluate(
      async ([file, text]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
        const reading = app.workspace.activeLeaf.view.previewMode;
        const unrendered = reading.sections.filter((section: any) => !section.rendered).length;
        // Far into the part that has no rendered section yet, as a fling or the scroll bar would.
        scroller.scrollTop = scroller.scrollHeight / 2;
        /** The paragraph nearest the middle of the pane, when paragraphs fill a fair part of it. */
        const middle = (): number | null => {
          const box = scroller.getBoundingClientRect();
          const mid = box.top + box.height / 2;
          let best: { distance: number; n: number } | null = null;
          let covered = 0;
          for (const p of scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.bottom < box.top || rect.top > box.bottom) continue;
            covered += Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
            const distance = Math.abs((rect.top + rect.bottom) / 2 - mid);
            if (!best || distance < best.distance) best = { distance, n: Number(/\d+/.exec(p.textContent ?? '')?.[0]) };
          }
          return best && covered > 0.25 * box.height ? best.n : null;
        };
        let framesToText = 0;
        let first: number | null = null;
        let last: number | null = null;
        let emptyAfterwards = 0;
        let furthest = 0;
        // Until the whole note is rendered, and a little longer for the heights to settle.
        for (let frames = 1, settled = 0; frames <= 1200 && settled < 10; frames++) {
          await frame();
          const n = middle();
          if (first === null) {
            if (n === null) continue;
            first = n;
            framesToText = frames;
          }
          if (n === null) emptyAfterwards++;
          else {
            last = n;
            furthest = Math.max(furthest, Math.abs(n - first));
          }
          if (reading.sections.every((section: any) => section.rendered)) settled++;
        }
        return { unrendered, framesToText, first, last, furthest, emptyAfterwards };
      },
      [`Shell long ${testInfo.project.name}.md`, body],
    );
    const seen = JSON.stringify(result);
    // The premise: the jump happened while most of the note was not rendered.
    expect(result.unrendered).toBeGreaterThan(2000);
    // What is on screen is rendered first, not after everything above it.
    expect(result.first, seen).not.toBeNull();
    expect(result.framesToText, seen).toBeLessThanOrEqual(4);
    // And it stays: the rest of the note is rendered and measured behind it without the pane going
    // empty or the text moving on to other paragraphs.
    expect(result.emptyAfterwards, seen).toBeLessThanOrEqual(1);
    expect(result.furthest, seen).toBeLessThanOrEqual(2);
  });

  test('a jump back up while the note is still being measured lands where it was aimed', async ({ page }, testInfo) => {
    await open(page);
    const body = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join('\n\n');
    const result = await page.evaluate(
      async ([file, text]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
        const reading = app.workspace.activeLeaf.view.previewMode;
        const shown = (): number[] => {
          const box = scroller.getBoundingClientRect();
          const out: number[] = [];
          for (const p of scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.bottom > box.top && rect.top < box.bottom) out.push(Number(/\d+/.exec(p.textContent ?? '')?.[0]));
          }
          return out;
        };
        // To the end first, as far as it goes for now, and wait for text there.
        scroller.scrollTop = scroller.scrollHeight;
        for (let i = 0; i < 40 && shown().length === 0; i++) await frame();
        const atEnd = shown();
        // Heights that have to be taken again, whatever the machine's speed: a theme or snippet
        // change does that to every section (so does a new pane width).
        app.workspace.trigger('css-change');
        const pending = reading.sections.filter((section: any) => !section.rendered || !section.measured).length;
        // Then far back up in one go, as the scroll bar does.
        scroller.scrollTop = Math.round(scroller.scrollTop / 3);
        const aimed = scroller.scrollTop;
        await frame();
        await frame();
        await frame();
        const after = { top: scroller.scrollTop, shown: shown() };
        for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
        for (let i = 0; i < 10; i++) await frame();
        return { atEnd: atEnd.slice(0, 2), pending, aimed, after: { top: after.top, shown: after.shown.slice(0, 3) }, settled: shown().slice(0, 3) };
      },
      [`Shell jump ${testInfo.project.name}.md`, body],
    );
    const seen = JSON.stringify(result);
    // The premise: sections were still waiting for their height when the jump back happened.
    expect(result.pending, seen).toBeGreaterThan(100);
    expect(result.atEnd.length, seen).toBeGreaterThan(0);
    // Not thrown to the top of the note: text is shown, and it is text from deep inside the note.
    expect(result.after.shown.length, seen).toBeGreaterThan(0);
    expect(result.after.shown[0], seen).toBeGreaterThan(200);
    expect(result.after.top, seen).toBeGreaterThan(result.aimed / 2);
    // And it is still that part of the note once everything has its height.
    expect(Math.abs((result.settled[0] ?? 0) - result.after.shown[0]!), seen).toBeLessThanOrEqual(3);
  });

  test('a text selection left behind and a hidden properties block do not upset the reading view', async ({ page }, testInfo) => {
    await open(page);
    const body = `---\ntags: [long]\n---\n` + Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join('\n\n');
    const result = await page.evaluate(
      async ([file, text]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        const reading = app.workspace.activeLeaf.view.previewMode;
        while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
        for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
        for (let i = 0; i < 10; i++) await frame();

        // The first paragraph's slot is its own height (and the space above it), not its distance
        // from the top of the window: the properties block before it is hidden and has no box.
        const firstText = reading.sections.find((section: any) => section.el.querySelector(':scope > p'));
        const firstSlot = { slot: firstText.height, box: firstText.el.getBoundingClientRect().height };

        const shown = (): number => {
          const box = scroller.getBoundingClientRect();
          let count = 0;
          for (const p of scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.bottom > box.top && rect.top < box.bottom) count++;
          }
          return count;
        };
        // Select a word near the top, as a long press does, and read on.
        const target = [...scroller.querySelectorAll('.markdown-preview-sizer > div > p')][4]!;
        const range = document.createRange();
        range.setStart(target.firstChild!, 0);
        range.setEnd(target.firstChild!, 9);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        let emptySteps = 0;
        let steps = 0;
        for (; steps < 40; steps++) {
          scroller.scrollTop += 300;
          await frame();
          await frame();
          await frame();
          if (shown() === 0) emptySteps++;
        }
        const far = scroller.scrollTop;
        const kept = window.getSelection()!.toString();
        return { firstSlot, emptySteps, steps, far, kept };
      },
      [`Shell selection ${testInfo.project.name}.md`, body],
    );
    const seen = JSON.stringify(result);
    expect(result.firstSlot.slot, seen).toBeLessThanOrEqual(result.firstSlot.box + 40);
    expect(result.far, seen).toBeGreaterThan(8000);
    expect(result.emptySteps, seen).toBe(0);
    // The selection is still the reader's.
    expect(result.kept, seen).toBe('Paragraph');
  });

  test('a change to the properties and to a paragraph far above leaves every height what it is', async ({ page }, testInfo) => {
    await open(page);
    const paragraphs = Array.from({ length: 300 }, (_, i) => `Paragraph ${i + 1} of a long note.`);
    const note = (updated: number, hundredth: string): string => `---\nupdated: ${updated}\n---\n` + paragraphs.map((p, i) => (i === 99 ? hundredth : p)).join('\n\n');
    const result = await page.evaluate(
      async ([file, before, after]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, before);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        const reading = app.workspace.activeLeaf.view.previewMode;
        const settle = async (): Promise<void> => {
          for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
          for (let i = 0; i < 10; i++) await frame();
        };
        while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
        await settle();
        const shown = (): number => {
          const box = scroller.getBoundingClientRect();
          let count = 0;
          for (const p of scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.bottom > box.top && rect.top < box.bottom) count++;
          }
          return count;
        };
        // Read on to about paragraph 250, then the note changes underneath: as a sync does.
        for (let i = 0; i < 40; i++) {
          scroller.scrollTop += 250;
          await frame();
          await frame();
        }
        await settle();
        const totalBefore = scroller.scrollHeight;
        await app.vault.modify(app.vault.getAbstractFileByPath(file), after);
        for (let i = 0; i < 60 && !reading.sections.some((section: any) => section.el.textContent === 'The hundredth, rewritten.'); i++) await frame();
        await settle();
        const changed = reading.sections.find((section: any) => section.el.textContent === 'The hundredth, rewritten.');
        const totalAfter = scroller.scrollHeight;
        let emptySteps = 0;
        for (let i = 0; i < 45 && scroller.scrollTop > 0; i++) {
          scroller.scrollTop -= 250;
          await frame();
          await frame();
          await frame();
          if (shown() === 0) emptySteps++;
        }
        return { found: !!changed, slot: changed?.height ?? -1, totalBefore, totalAfter, emptySteps, top: scroller.scrollTop };
      },
      [`Shell rewrite ${testInfo.project.name}.md`, note(1, paragraphs[99]!), note(2, 'The hundredth, rewritten.')],
    );
    const seen = JSON.stringify(result);
    expect(result.found, seen).toBe(true);
    // A paragraph's slot is a paragraph's size, not the run of sections above it.
    expect(result.slot, seen).toBeLessThan(120);
    expect(Math.abs(result.totalAfter - result.totalBefore), seen).toBeLessThan(200);
    expect(result.emptySteps, seen).toBe(0);
  });

  test('sections a style hid and shows again take their own room, not the room of what is above them', async ({ page }, testInfo) => {
    await open(page);
    // Two paragraphs, then a rule, 200 times over: a snippet hides the rules, then is turned off.
    const text = Array.from({ length: 200 }, (_, i) => `Paragraph ${2 * i + 1} of a long note.\n\nParagraph ${2 * i + 2} of a long note.\n\n---`).join('\n\n');
    const result = await page.evaluate(
      async ([file, content]) => {
        const app = (window as any).app;
        const style = document.head.createEl('style', { text: '.markdown-preview-sizer > .el-hr { display: none; }' });
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, content);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        const reading = app.workspace.activeLeaf.view.previewMode;
        const settle = async (): Promise<void> => {
          for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
          for (let i = 0; i < 10; i++) await frame();
        };
        while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
        await settle();
        const shown = (): number => {
          const box = scroller.getBoundingClientRect();
          let count = 0;
          for (const p of scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.bottom > box.top && rect.top < box.bottom) count++;
          }
          return count;
        };
        // A selection left at the top keeps its paragraph attached, far above the window.
        const first = scroller.querySelector('.markdown-preview-sizer > div > p')!;
        const range = document.createRange();
        range.selectNodeContents(first);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        let largest = 0;
        let emptySteps = 0;
        const totals: number[] = [];
        for (let round = 0; round < 4; round++) {
          for (let i = 0; i < 9; i++) {
            scroller.scrollTop += 310;
            await frame();
            await frame();
          }
          await settle();
          style.disabled = true;
          app.workspace.trigger('css-change');
          await settle();
          for (const section of reading.sections) largest = Math.max(largest, section.height);
          totals.push(scroller.scrollHeight);
          for (let i = 0; i < 6; i++) {
            scroller.scrollTop += 250;
            await frame();
            await frame();
            await frame();
            if (shown() === 0) emptySteps++;
          }
          style.disabled = false;
          app.workspace.trigger('css-change');
          await settle();
        }
        getSelection()!.removeAllRanges();
        style.remove();
        return { sections: reading.sections.length, largest, emptySteps, totals };
      },
      [`Shell unhide ${testInfo.project.name}.md`, text],
    );
    const seen = JSON.stringify(result);
    expect(result.sections, seen).toBe(600);
    // The tallest slot is a paragraph's or a rule's, not a run of sections above the window.
    expect(result.largest, seen).toBeLessThan(200);
    expect(Math.max(...result.totals) - Math.min(...result.totals), seen).toBeLessThan(400);
    expect(result.emptySteps, seen).toBe(0);
  });

  test('a note a few screens long stays in the document whole; a long one keeps screens of it either side', async ({ page }, testInfo) => {
    await open(page);
    const paragraphs = (count: number): string => Array.from({ length: count }, (_, i) => `Paragraph ${i + 1} of a note.`).join('\n\n');
    const result = await page.evaluate(
      async ([shortFile, shortText, longFile, longText]) => {
        const app = (window as any).app;
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const show = async (file: string, text: string) => {
          if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
          await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
          const pane = document.querySelector('.workspace-leaf.mod-active')!;
          const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
          const reading = app.workspace.activeLeaf.view.previewMode;
          while (!scroller.querySelector('.markdown-preview-sizer > div > p')) await frame();
          const settle = async (): Promise<void> => {
            for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
            for (let i = 0; i < 10; i++) await frame();
          };
          await settle();
          return { scroller, reading, settle };
        };
        // A note of about three screens: nothing is taken out of it, wherever the reader is.
        const short = await show(shortFile, shortText);
        const screens = short.scroller.scrollHeight / short.scroller.clientHeight;
        const detachedAt: number[] = [];
        const end = short.scroller.scrollHeight - short.scroller.clientHeight;
        for (const top of [0, end / 2, end]) {
          short.scroller.scrollTop = top;
          await short.settle();
          detachedAt.push(short.reading.sections.filter((section: any) => !section.el.isConnected).length);
        }
        // A long one: most of it is out, and what is in reaches well past the screen both ways.
        const long = await show(longFile, longText);
        long.scroller.scrollTop = (long.scroller.scrollHeight - long.scroller.clientHeight) / 2;
        await long.settle();
        const box = long.scroller.getBoundingClientRect();
        const attached = long.reading.sections.filter((section: any) => section.el.isConnected);
        const first = attached[0].el.getBoundingClientRect();
        const last = attached[attached.length - 1].el.getBoundingClientRect();
        return {
          screens,
          detachedAt,
          longSections: long.reading.sections.length,
          longAttached: attached.length,
          above: (box.top - first.top) / box.height,
          below: (last.bottom - box.bottom) / box.height,
        };
      },
      [`Shell short ${testInfo.project.name}.md`, paragraphs(45), `Shell window ${testInfo.project.name}.md`, paragraphs(1500)],
    );
    const seen = JSON.stringify(result);
    expect(result.screens, seen).toBeGreaterThan(2);
    expect(result.detachedAt, seen).toEqual([0, 0, 0]);
    expect(result.longAttached, seen).toBeLessThan(result.longSections / 2);
    expect(result.above, seen).toBeGreaterThan(2);
    expect(result.below, seen).toBeGreaterThan(2);
  });

  test('what the reader looks at stays put: a ticked box, an edit above, a taller block above, another width', async ({ page }, testInfo) => {
    await open(page);
    const size = page.viewportSize()!;
    const words = 'with enough words in it to run over more than one line when the pane is narrow';
    const list = Array.from({ length: 40 }, (_, i) => `- [ ] Task ${i + 1}`).join('\n');
    const tasks = ['Before the list.', list, ...Array.from({ length: 30 }, (_, i) => `After the list, paragraph ${i + 1}.`)].join('\n\n');
    const long = (changed: string): string => Array.from({ length: 300 }, (_, i) => (i === 134 ? changed : `Paragraph ${i + 1} of a long note, ${words}.`)).join('\n\n');
    const prepared = await page.evaluate(
      async ([taskFile, taskText, longFile, longText]) => {
        const app = (window as any).app;
        const w = window as any;
        w.__frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        w.__show = async (file: string, text: string) => {
          if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
          await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
          const pane = document.querySelector('.workspace-leaf.mod-active')!;
          w.__scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
          w.__reading = app.workspace.activeLeaf.view.previewMode;
          while (!w.__scroller.querySelector('.markdown-preview-sizer > div > *:not(.markdown-preview-pusher)')) await w.__frame();
          await w.__settle();
        };
        w.__settle = async (): Promise<void> => {
          for (let i = 0; i < 1200 && !w.__reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await w.__frame();
          for (let i = 0; i < 12; i++) await w.__frame();
        };
        /** The first paragraph that begins inside the pane, and where it is. */
        w.__reader = (): { text: string; top: number } | null => {
          const box = w.__scroller.getBoundingClientRect();
          for (const p of w.__scroller.querySelectorAll('.markdown-preview-sizer > div > p')) {
            const rect = p.getBoundingClientRect();
            if (rect.top >= box.top + 60) return { text: p.textContent!.slice(0, 24), top: rect.top - box.top };
          }
          return null;
        };
        w.__where = (text: string): number | null => {
          const box = w.__scroller.getBoundingClientRect();
          for (const p of w.__scroller.querySelectorAll('.markdown-preview-sizer > div > p')) if (p.textContent!.startsWith(text)) return p.getBoundingClientRect().top - box.top;
          return null;
        };

        // 1. A long list whose top is above the pane: tick a box in the middle of the screen.
        await w.__show(taskFile, taskText);
        const boxes = (): HTMLInputElement[] => Array.from(w.__scroller.querySelectorAll('input.task-list-item-checkbox'));
        const firstBox = boxes()[0]!.getBoundingClientRect().top - w.__scroller.getBoundingClientRect().top;
        w.__scroller.scrollTop += firstBox + 200;
        await w.__settle();
        const paneTop = w.__scroller.getBoundingClientRect().top;
        const index = boxes().findIndex((box) => box.getBoundingClientRect().top - paneTop > w.__scroller.clientHeight / 2);
        const before = boxes()[index]!.getBoundingClientRect().top;
        boxes()[index]!.click();
        for (let i = 0; i < 60 && !boxes()[index]?.checked; i++) await w.__frame();
        await w.__settle();
        const ticked = { index, checked: boxes()[index]?.checked === true, moved: boxes()[index]!.getBoundingClientRect().top - before };

        // 2. A long note, the reader in the middle of it.
        await w.__show(longFile, longText);
        const target = w.__reading.sections.find((section: any) => section.el.textContent.startsWith('Paragraph 150 '));
        w.__reading.applyScroll(target.start.line);
        await w.__settle();
        for (let i = 0; i < 30; i++) await w.__frame();
        return { ticked, file: longFile };
      },
      [`Shell tasks ${testInfo.project.name}.md`, tasks, `Shell stays ${testInfo.project.name}.md`, long(`Paragraph 135 of a long note, ${words}.`)],
    );
    expect.soft(prepared.ticked.checked, JSON.stringify(prepared)).toBe(true);
    expect.soft(Math.abs(prepared.ticked.moved), JSON.stringify(prepared)).toBeLessThan(2);

    // Edits fifteen paragraphs above the reader, as a sync from another device makes them: a longer
    // text, a code block in its place, the paragraph again.
    const edits = [`Paragraph 135, rewritten once, ${words}, ${words}, ${words}.`, '```\nParagraph 135 as code\nsecond line\nthird line\nfourth line\n```', `Paragraph 135 of a long note, ${words}.`];
    const moved: number[] = [];
    const editedAttached = await page.evaluate(() => (window as any).__reading.sections.some((section: any) => section.el.isConnected && section.el.textContent.startsWith('Paragraph 135 ')));
    expect.soft(editedAttached).toBe(true);
    for (const edit of edits) {
      moved.push(
        await page.evaluate(
          async ([file, text, mark]) => {
            const app = (window as any).app;
            const w = window as any;
            const reader = w.__reader();
            await app.vault.modify(app.vault.getAbstractFileByPath(file), text);
            for (let i = 0; i < 120 && !w.__reading.sections.some((section: any) => section.el.textContent.includes(mark)); i++) await w.__frame();
            await w.__settle();
            const now = w.__where(reader.text);
            return now === null ? Number.NaN : now - reader.top;
          },
          [prepared.file, long(edit), edit.replace(/```\n?/g, '').slice(0, 20)] as const,
        ),
      );
    }
    expect.soft(moved.every((shift) => Math.abs(shift) < 2), JSON.stringify(moved)).toBe(true);

    // A block two screens above grows by 300px, as an image does when it arrives.
    const grown = await page.evaluate(async () => {
      const w = window as any;
      const reader = w.__reader();
      const box = w.__scroller.getBoundingClientRect();
      const above = Array.from(w.__scroller.querySelectorAll('.markdown-preview-sizer > div > p') as NodeListOf<HTMLElement>).filter((p) => p.getBoundingClientRect().bottom < box.top - 1.5 * box.height);
      const block = above[above.length - 1];
      if (!block) return { attachedAbove: false, shift: 0 };
      block.style.height = `${block.getBoundingClientRect().height + 300}px`;
      await w.__settle();
      for (let i = 0; i < 20; i++) await w.__frame();
      const now = w.__where(reader.text);
      return { attachedAbove: true, shift: now === null ? Number.NaN : now - reader.top };
    });
    expect.soft(grown.attachedAbove, JSON.stringify(grown)).toBe(true);
    expect.soft(Math.abs(grown.shift), JSON.stringify(grown)).toBeLessThan(2);

    // Another width (a phone turned on its side, a sidebar dragged): the paragraph is still on screen.
    //    The paragraph at the top edge is half above it: it gets shorter, and must not carry the place away with it.
    const tracked = await page.evaluate(async () => {
      const w = window as any;
      const box = w.__scroller.getBoundingClientRect();
      const first = Array.from(w.__scroller.querySelectorAll('.markdown-preview-sizer > div > p') as NodeListOf<HTMLElement>).find((p) => p.getBoundingClientRect().bottom > box.top + 1)!;
      const rect = first.getBoundingClientRect();
      w.__scroller.scrollTop += rect.top - box.top + rect.height * 0.85;
      await w.__settle();
      return w.__reader().text;
    });
    const narrow = testInfo.project.name === 'phone' ? { width: size.height, height: size.width } : { width: Math.round(size.width * 0.55), height: size.height };
    await page.setViewportSize(narrow);
    const turned = await page.evaluate(async (text) => {
      const w = window as any;
      for (let i = 0; i < 20; i++) await w.__frame();
      await w.__settle();
      for (let i = 0; i < 20; i++) await w.__frame();
      return { top: w.__where(text), height: w.__scroller.clientHeight };
    }, tracked);
    await page.setViewportSize(size);
    const seen = JSON.stringify(turned);
    expect.soft(turned.top, seen).not.toBeNull();
    expect.soft(turned.top!, seen).toBeGreaterThan(-40);
    expect.soft(turned.top!, seen).toBeLessThan(turned.height - 20);
  });

  test('a footnote link goes to its footnote, also when that is far outside what is in the document', async ({ page }, testInfo) => {
    await open(page);
    const text = ['A claim with a footnote.[^1]', ...Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of a long note.`), '[^1]: The footnote itself.'].join('\n\n');
    const result = await page.evaluate(
      async ([file, content]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, content);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        const reading = app.workspace.activeLeaf.view.previewMode;
        while (!scroller.querySelector('a.footnote-link')) await frame();
        for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
        for (let i = 0; i < 10; i++) await frame();
        const attachedBefore = !!scroller.querySelector('.footnotes li');
        (scroller.querySelector('a.footnote-link') as HTMLElement).click();
        for (let i = 0; i < 40; i++) await frame();
        const item = scroller.querySelector('.footnotes li');
        const box = scroller.getBoundingClientRect();
        const rect = item?.getBoundingClientRect();
        return { attachedBefore, top: scroller.scrollTop, onScreen: !!rect && rect.top >= box.top && rect.bottom <= box.bottom };
      },
      [`Shell footnote ${testInfo.project.name}.md`, text],
    );
    const seen = JSON.stringify(result);
    expect(result.attachedBefore, seen).toBe(false);
    expect(result.onScreen, seen).toBe(true);
  });

  test('what the reader acts on stays put: the header growing at the top of a note, an item folded in a long list', async ({ page }, testInfo) => {
    await open(page);
    const outline = Array.from({ length: 90 }, (_, i) => `- Item ${i + 1}\n  - first under ${i + 1}\n  - second under ${i + 1}\n  - third under ${i + 1}`).join('\n');
    const withHeader = '---\ntopic: header\n---\n\n' + Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} under a header.`).join('\n\n');
    const result = await page.evaluate(
      async ([headerFile, headerText, listFile, listText]) => {
        const app = (window as any).app;
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const show = async (file: string, text: string) => {
          if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, text);
          await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
          const pane = document.querySelector('.workspace-leaf.mod-active')!;
          const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
          const reading = app.workspace.activeLeaf.view.previewMode;
          while (!scroller.querySelector('.markdown-preview-sizer > div > p, .markdown-preview-sizer > div > ul')) await frame();
          for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
          for (let i = 0; i < 12; i++) await frame();
          return { scroller, reading };
        };

        // 1. The header (title, properties) grows while it is on screen: it grows downwards.
        const top = await show(headerFile, headerText);
        const header = top.reading.headerEl as HTMLElement;
        const headerTop = header.getBoundingClientRect().top;
        const filler = header.createDiv();
        filler.style.height = '300px';
        for (let i = 0; i < 30; i++) await frame();
        const grownAtTop = { scrollTop: top.scroller.scrollTop, moved: header.getBoundingClientRect().top - headerTop, height: header.getBoundingClientRect().height };
        filler.remove();
        for (let i = 0; i < 30; i++) await frame();

        // 2. One long list, its top far above the screen: fold the item in the middle, unfold it again.
        const list = await show(listFile, listText);
        list.scroller.scrollTop += 4000;
        for (let i = 0; i < 30; i++) await frame();
        const box = list.scroller.getBoundingClientRect();
        const items = Array.from(list.scroller.querySelectorAll('.markdown-preview-sizer > div > ul > li') as NodeListOf<HTMLElement>);
        const item = items.find((li) => li.getBoundingClientRect().top - box.top > box.height * 0.4)!;
        const indicator = item.querySelector(':scope > .list-collapse-indicator') as HTMLElement;
        const before = item.getBoundingClientRect().top;
        const heightBefore = item.getBoundingClientRect().height;
        indicator.click();
        for (let i = 0; i < 30; i++) await frame();
        const folded = { moved: item.getBoundingClientRect().top - before, shorter: heightBefore - item.getBoundingClientRect().height };
        indicator.click();
        for (let i = 0; i < 30; i++) await frame();
        const unfolded = item.getBoundingClientRect().top - before;
        const sections = list.reading.sections.filter((section: any) => section.el.querySelector(':scope > ul')).length;
        return { grownAtTop, folded, unfolded, sections, listTopAbove: box.top - list.scroller.querySelector('.markdown-preview-sizer > div > ul')!.getBoundingClientRect().top };
      },
      [`Shell header ${testInfo.project.name}.md`, withHeader, `Shell outline ${testInfo.project.name}.md`, outline],
    );
    const seen = JSON.stringify(result);
    expect.soft(result.grownAtTop.height, seen).toBeGreaterThan(300);
    expect.soft(result.grownAtTop.scrollTop, seen).toBe(0);
    expect.soft(Math.abs(result.grownAtTop.moved), seen).toBeLessThan(2);
    expect.soft(result.sections, seen).toBe(1);
    expect.soft(result.listTopAbove, seen).toBeGreaterThan(1000);
    expect.soft(result.folded.shorter, seen).toBeGreaterThan(40);
    expect.soft(Math.abs(result.folded.moved), seen).toBeLessThan(2);
    expect.soft(Math.abs(result.unfolded), seen).toBeLessThan(2);
  });

  test('a block at the top edge that empties and fills again leaves the reader where they were', async ({ page }, testInfo) => {
    await open(page);
    // What a plugin does when it draws its output again: the block is empty for a few frames.
    const code = '```\n' + Array.from({ length: 70 }, (_, i) => `line ${i + 1} of a long block`).join('\n') + '\n```';
    const text = [...Array.from({ length: 20 }, (_, i) => `Before, paragraph ${i + 1}.`), code, ...Array.from({ length: 60 }, (_, i) => `After, paragraph ${i + 1}.`)].join('\n\n');
    const result = await page.evaluate(
      async ([file, content]) => {
        const app = (window as any).app;
        if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, content);
        await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
        const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const pane = document.querySelector('.workspace-leaf.mod-active')!;
        const scroller = pane.querySelector('.markdown-preview-view') as HTMLElement;
        const reading = app.workspace.activeLeaf.view.previewMode;
        while (!scroller.querySelector('.markdown-preview-sizer > div > pre')) await frame();
        for (let i = 0; i < 1200 && !reading.sections.every((section: any) => section.rendered && (section.measured || section.hidden)); i++) await frame();
        for (let i = 0; i < 12; i++) await frame();
        const block = scroller.querySelector('.markdown-preview-sizer > div > pre')!.parentElement as HTMLElement;
        const after = Array.from(scroller.querySelectorAll('.markdown-preview-sizer > div > p') as NodeListOf<HTMLElement>).find((p) => p.textContent === 'After, paragraph 1.')!;
        const box = scroller.getBoundingClientRect();
        // The block's last tenth is on screen, the rest of it above the edge.
        scroller.scrollTop += block.getBoundingClientRect().top - box.top + block.getBoundingClientRect().height * 0.9;
        for (let i = 0; i < 20; i++) await frame();
        const height = block.getBoundingClientRect().height;
        const before = { top: after.getBoundingClientRect().top - box.top, scrollTop: scroller.scrollTop };
        const kept = Array.from(block.childNodes);
        block.replaceChildren();
        for (let i = 0; i < 20; i++) await frame();
        const emptied = block.getBoundingClientRect().height;
        block.replaceChildren(...kept);
        for (let i = 0; i < 30; i++) await frame();
        return { height, emptied, before, moved: after.getBoundingClientRect().top - box.top - before.top, scrolled: scroller.scrollTop - before.scrollTop, viewport: box.height };
      },
      [`Shell transient ${testInfo.project.name}.md`, text],
    );
    const seen = JSON.stringify(result);
    expect(result.height, seen).toBeGreaterThan(result.viewport);
    expect(result.emptied, seen).toBeLessThan(40);
    expect(result.before.top, seen).toBeGreaterThan(0);
    expect(Math.abs(result.moved), seen).toBeLessThan(2);
    expect(Math.abs(result.scrolled), seen).toBeLessThan(2);
  });
});

test.describe('touch and platform glue', () => {
  test('a long press opens the context menu through a synthesised event, and releasing does not close it', async ({ page }, testInfo) => {
    const phone = testInfo.project.name === 'phone';
    await open(page);
    await openNote(page, `Shell press ${testInfo.project.name}.md`, 'press\n');
    // What a plugin does: show a menu from `contextmenu`. On the tablet profile the tab header has one built in.
    const selector = phone ? '.workspace-leaf.mod-active .view-header-left .sidebar-toggle-button' : '.workspace-tab-header.is-active';
    await page.evaluate((target) => {
      const el = document.querySelector(target) as HTMLElement;
      (window as any).__menus = [];
      el.addEventListener(
        'contextmenu',
        (evt) => {
          (window as any).__menus.push({ trusted: evt.isTrusted, synthetic: (evt as any).hakdocLongPress === true, x: evt.clientX, y: evt.clientY });
          if (!el.classList.contains('workspace-tab-header')) {
            evt.preventDefault();
            (window as any).app.workspace.activeLeaf.openPaneMenu(evt, 'tab-header');
          }
        },
        true,
      );
    }, selector);

    // A finger, as Safari reports it: touch events and nothing else.
    const press = async (holdMs: number, moveBy = 0): Promise<void> => {
      await page.evaluate(
        async ([target, hold, move]) => {
          const el = document.querySelector(target as string) as HTMLElement;
          const rect = el.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const fire = (type: string, dy: number, ended: boolean): boolean => {
            const point = new Touch({ identifier: 7, target: el, clientX: x, clientY: y + dy, screenX: x, screenY: y + dy });
            return el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: ended ? [] : [point], changedTouches: [point] }));
          };
          fire('touchstart', 0, false);
          if (move) fire('touchmove', move as number, false);
          await new Promise((resolve) => setTimeout(resolve, hold as number));
          (window as any).__releaseCancelled = !fire('touchend', move as number, true);
        },
        [selector, holdMs, moveBy] as const,
      );
    };

    // A tap and a scroll are not a press.
    await press(150);
    await press(700, 40);
    expect(await page.evaluate(() => (window as any).__menus)).toEqual([]);
    await expect(page.locator('.menu')).toHaveCount(0);

    await press(700);
    const events = await page.evaluate(() => (window as any).__menus);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ trusted: false, synthetic: true });
    const menu = page.locator('.menu');
    await expect(menu).toBeVisible();
    if (phone) await expect(menu).toHaveClass(/mod-sheet/);
    // The release was cancelled, so no click follows that would hit the menu or its backdrop.
    expect(await page.evaluate(() => (window as any).__releaseCancelled)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('long-press-menu.png') });
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  test('a real long touch gives exactly one menu that survives lifting the finger, and the pressed button is not clicked', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'needs a touch screen');
    await open(page);
    await openNote(page, 'Shell touch.md', 'touch\n');
    const button = page.locator('.workspace-leaf.mod-active .view-header-left .sidebar-toggle-button');
    await button.evaluate((el) => {
      (window as any).__count = 0;
      el.addEventListener('contextmenu', (evt) => {
        (window as any).__count += 1;
        evt.preventDefault();
        (window as any).app.workspace.activeLeaf.openPaneMenu(evt, 'tab-header');
      });
    });
    const box = (await button.boundingBox())!;
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(900);
    await expect(page.locator('.menu.mod-sheet')).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
    // Chrome sends its own event for a long touch as well; the page saw one of the two.
    expect(await page.evaluate(() => (window as any).__count)).toBe(1);
    // Lifting the finger neither closed the menu (its backdrop is under the finger now) nor
    // clicked the button that was pressed (the drawer stays shut).
    await expect(page.locator('.menu.mod-sheet')).toBeVisible();
    await expect(page.locator('.workspace')).not.toHaveClass(/is-left-sidedock-open/);
    await page.keyboard.press('Escape');

    // A short tap on the same button still is a tap.
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.workspace')).toHaveClass(/is-left-sidedock-open/);
  });

  test('the browser menu never shows on the app, and still does in a text field', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'a mouse test');
    await open(page);
    await page.evaluate(() => {
      (window as any).__prevented = [];
      window.addEventListener('contextmenu', (evt) => setTimeout(() => (window as any).__prevented.push(evt.defaultPrevented), 0));
      const field = document.body.appendChild(document.createElement('input'));
      field.id = 'shell-e2e-field';
      field.style.cssText = 'position:fixed;left:400px;top:400px;z-index:9999';
    });
    await page.locator('.workspace-leaf.mod-active .view-content').click({ button: 'right', position: { x: 300, y: 300 } });
    await page.locator('#shell-e2e-field').click({ button: 'right' });
    await expect.poll(() => page.evaluate(() => (window as any).__prevented)).toEqual([true, false]);
  });

  test('Back closes the topmost layer first, then steps back in the note history, and never leaves the app while it has something to undo', async ({ page }, testInfo) => {
    const phone = testInfo.project.name === 'phone';
    const problems = await open(page);
    await page.evaluate(() => ((window as any).__sameDocument = true));
    const first = `Shell back A ${testInfo.project.name}.md`;
    const second = `Shell back B ${testInfo.project.name}.md`;
    await openNote(page, first, 'first\n');
    await openNote(page, second, 'second\n');
    // A user gesture arms the guard entry.
    await page.locator('.workspace-leaf.mod-active .cm-content').click();
    const activePath = (): Promise<string> => page.evaluate(() => (window as any).app.workspace.activeLeaf.view.file?.path ?? '');
    expect(await activePath()).toBe(second);

    // A dialog.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc:show-sync'));
    const panel = page.locator('.modal.mod-sync');
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(panel).toHaveCount(0);
    expect(await activePath()).toBe(second);

    // A menu.
    await page.evaluate(() => {
      const leaf = (window as any).app.workspace.activeLeaf;
      const rect = leaf.view.headerEl.getBoundingClientRect();
      leaf.openPaneMenu(new MouseEvent('click', { clientX: rect.right - 20, clientY: rect.bottom }), 'more-options');
    });
    await expect(page.locator('.menu')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.menu')).toHaveCount(0);

    // The settings: on a phone one step back from an open tab to the list, then out.
    await page.evaluate(() => (window as any).app.setting.open());
    const settings = page.locator('.modal.mod-settings');
    await expect(settings).toBeVisible();
    if (phone) {
      await page.evaluate(() => {
        const setting = (window as any).app.setting;
        setting.openTab(setting.settingTabs[0]);
      });
      await expect(settings).toHaveClass(/is-tab-open/);
      await page.goBack();
      await expect(settings).not.toHaveClass(/is-tab-open/);
      await expect(settings).toBeVisible();
    }
    await page.goBack();
    await expect(settings).toHaveCount(0);

    // The tab switcher (phone).
    if (phone) {
      await page.evaluate(() => (window as any).app.mobileTabSwitcher.open());
      await expect(page.locator('.mobile-tab-switcher')).toBeVisible();
      await page.goBack();
      await expect(page.locator('.mobile-tab-switcher')).toHaveCount(0);
    }

    // A drawer that lies over the note (phone).
    if (phone) {
      await page.locator('.workspace-leaf.mod-active .view-header .sidebar-toggle-button.mod-left').click();
      await expect(page.locator('.workspace')).toHaveClass(/is-left-sidedock-open/);
      await page.goBack();
      await expect(page.locator('.workspace')).not.toHaveClass(/is-left-sidedock-open/);
    }

    // Nothing is open: the tab goes back to the note before.
    await page.goBack();
    await expect.poll(activePath).toBe(first);
    // All of it in the same document: the app never reloaded or left.
    expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
    expect(problems).toEqual([]);
  });

  test('tab shortcuts have alternatives that reach the page in a browser tab', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'a keyboard test');
    await open(page);
    const tabs = (): Promise<number> =>
      page.evaluate(() => {
        let count = 0;
        (window as any).app.workspace.iterateRootLeaves(() => (count += 1));
        return count;
      });
    const before = await tabs();
    await page.locator('.workspace-leaf.mod-active .view-content').click();
    await page.keyboard.press('Control+Alt+KeyT');
    await expect.poll(tabs).toBe(before + 1);
    await page.keyboard.press('Control+Alt+KeyW');
    await expect.poll(tabs).toBe(before);
    // In a tab the reachable shortcut is the one shown first.
    const shown = await page.evaluate(() => (window as any).app.hotkeyManager.getDefaultHotkeys('workspace:new-tab'));
    expect(shown[0]).toEqual({ modifiers: ['Ctrl', 'Alt'], key: 'T' });
    expect(shown[1]).toEqual({ modifiers: ['Mod'], key: 'T' });
    // No alternative takes a chord another command already has, whichever key Mod is on the device.
    const clashes = await page.evaluate(() => {
      const app = (window as any).app;
      const added = new Set<string>();
      const seen = new Map<string, string>();
      const out: string[] = [];
      for (const mod of ['Meta', 'Ctrl']) {
        seen.clear();
        for (const id of Object.keys(app.commands.commands)) {
          for (const hotkey of app.hotkeyManager.getDefaultHotkeys(id) ?? []) {
            const chord = [...new Set(hotkey.modifiers.map((name: string) => (name === 'Mod' ? mod : name)))].sort().join('+') + '+' + String(hotkey.key).toLowerCase();
            const other = seen.get(chord);
            if (other && other !== id) out.push(`${mod}: ${chord} is both ${other} and ${id}`);
            seen.set(chord, id);
            added.add(id);
          }
        }
      }
      return out.filter((line) => /Alt\+Ctrl\+/.test(line));
    });
    expect(clashes).toEqual([]);

    // The reference shortcut still works where the browser lets it through (an installed app window).
    // (This profile reports Windows, where Mod is Ctrl.)
    await page.keyboard.press('Control+KeyT');
    await expect.poll(tabs).toBe(before + 1);
  });

  test('the frame does not zoom, bounce or pull to refresh, and inputs are large enough not to trigger Safari\'s zoom', async ({ page }, testInfo) => {
    const phone = testInfo.project.name === 'phone';
    await open(page);
    const frame = await page.evaluate(() => {
      const html = getComputedStyle(document.documentElement);
      const body = getComputedStyle(document.body);
      const field = document.body.appendChild(document.createElement('input'));
      field.type = 'text';
      const size = parseFloat(getComputedStyle(field).fontSize);
      field.remove();
      return {
        htmlOverscroll: html.overscrollBehaviorY,
        bodyOverscroll: body.overscrollBehaviorY,
        htmlTouch: html.touchAction,
        htmlOverflow: html.overflowY,
        inputSize: size,
        scrollable: document.documentElement.scrollHeight > window.innerHeight || document.body.scrollHeight > window.innerHeight,
      };
    });
    expect(frame.htmlOverscroll).toBe('none');
    expect(frame.bodyOverscroll).toBe('none');
    expect(frame.htmlTouch).toBe('pan-x pan-y');
    expect(frame.htmlOverflow).toBe('hidden');
    expect(frame.scrollable).toBe(false);
    if (phone) expect(frame.inputSize).toBeGreaterThanOrEqual(16);
  });

});

test.describe('theme colour and the first frame', () => {
  // With a service worker the scripts come from its cache and cannot be held back from here.
  test.use({ serviceWorkers: 'block' });

  for (const scheme of ['dark', 'light'] as const) {
    test(`the browser chrome takes the ${scheme} theme's colour, and the next start paints its splash in it`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await expect(page.locator('body')).toHaveClass(new RegExp(`theme-${scheme}`));
      const colours = await page.evaluate(() => {
        const toHex = (value: string): string => '#' + (value.match(/\d+/g) ?? []).slice(0, 3).map((part) => Number(part).toString(16).padStart(2, '0')).join('');
        const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
        const strip = document.querySelector('.workspace-split.mod-root .workspace-tab-header-container');
        return {
          metas: metas.map((meta) => ({ content: meta.content, media: meta.media })),
          body: toHex(getComputedStyle(document.body).backgroundColor),
          strip: strip && document.body.classList.contains('is-tablet') ? toHex(getComputedStyle(strip).backgroundColor) : null,
          html: toHex(getComputedStyle(document.documentElement).backgroundColor),
          stored: localStorage.getItem('hakdoc-theme'),
        };
      });
      expect(colours.metas).toHaveLength(1);
      expect(colours.metas[0]!.media).toBe('');
      expect([colours.strip ?? colours.body, colours.body]).toContain(colours.metas[0]!.content);
      expect(colours.html).toBe(colours.body);
      // Recorded when it differs from what the splash assumed; absent means "as the system".
      expect([null, scheme]).toContain(colours.stored);

      // The next start: the splash is on the page before any script, on the same ground.
      await page.route('**/assets/*.js', (route) => route.abort());
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('body')).toHaveClass(`theme-${scheme}`);
      const splash = page.locator('#hakdoc-splash');
      await expect(splash).toBeVisible();
      const ground = (): Promise<string[]> =>
        page.evaluate(() => [getComputedStyle(document.getElementById('hakdoc-splash')!).backgroundColor, getComputedStyle(document.documentElement).backgroundColor]);
      const [splashGround, pageGround] = await ground();
      expect(splashGround).toBe(pageGround);

      // The theme the app used last wins over the system's scheme: no flash of the other theme.
      const other = scheme === 'dark' ? 'light' : 'dark';
      await page.evaluate((value) => localStorage.setItem('hakdoc-theme', value), other);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('body')).toHaveClass(`theme-${other}`);
      expect((await ground())[0]).not.toBe(splashGround);
    });
  }
});
