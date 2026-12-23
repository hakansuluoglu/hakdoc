#!/usr/bin/env node
// Start-up measurement: cold and warm start of the built app, on the fixture vault and on a
// generated vault, in a desktop profile and a throttled phone profile.
//
//   npm run build && node tools/perf/startup.mjs [--port 14706] [--runs 5] [--notes 3000] [--only fixture|generated] [--profile desktop|phone] [--json out.json]
//
// It starts its own server (the built one) on a throwaway copy of each vault and stops it again.
// Cold: a new browser context (no HTTP cache, no service worker, no metadata index).
// Warm: the same context opened a second time (everything cached, service worker in control).
// Times are milliseconds from navigation start; the table shows the median of the runs.
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const port = Number(option('port', process.env.HAKDOC_E2E_PORT ?? 14706));
const runs = Number(option('runs', 5));
const noteCount = Number(option('notes', 3000));
const jsonOut = option('json', '');
const only = option('only', '');
const onlyProfile = option('profile', '');
const base = `http://127.0.0.1:${port}`;

const PROFILES = [
  { name: 'desktop', context: { viewport: { width: 1440, height: 900 } }, cpu: 1, network: null },
  {
    // A mid-range phone on the tailnet: four times slower than this machine, 10 Mbit/s down, 40 ms away.
    name: 'phone (4x CPU, 10 Mbit/s, 40 ms)',
    context: { ...devices['iPhone 15 Pro'], defaultBrowserType: undefined },
    cpu: 4,
    network: { offline: false, latency: 40, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (5 * 1024 * 1024) / 8 },
  },
];

async function makeVault(kind) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), `hakdoc-perf-${kind}-`)));
  await cp(path.join(root, 'test/fixtures/vault'), dir, { recursive: true });
  if (kind === 'generated') {
    const { syntheticVault } = await import(path.join(root, 'web/src/obsidian/metadata/synthetic-vault.ts'));
    for (const note of syntheticVault(noteCount)) {
      const file = path.join(dir, note.path);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, note.text);
    }
  }
  return dir;
}

async function startServer(vault) {
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-perf-data-')));
  const child = spawn(process.execPath, [path.join(root, 'dist/server/index.mjs')], {
    env: { ...process.env, HAKDOC_PORT: String(port), HAKDOC_HOST: '127.0.0.1', HAKDOC_VAULT: vault, HAKDOC_DATA_DIR: dataDir },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`);
    if (Date.now() > deadline) throw new Error('server did not start within 30 s');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    async stop() {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** One page load; resolves with the timings once the workspace is ready. */
async function measure(context, profile) {
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  if (profile.cpu > 1) await session.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  if (profile.network) {
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', profile.network);
  }
  let transferred = 0;
  session.on('Network.loadingFinished', (event) => (transferred += event.encodedDataLength));
  await session.send('Network.enable');
  await page.addInitScript(() => {
    // The moment the workspace is ready, on the page's own clock.
    const started = performance.now();
    const poll = () => {
      const app = window.app;
      if (app?.workspace?.layoutReady === true) window.__ready = performance.now();
      else if (performance.now() - started < 120_000) requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  });
  await page.goto(base, { waitUntil: 'commit' });
  await page.waitForFunction(() => typeof window.__ready === 'number', undefined, { timeout: 120_000 });
  const result = await page.evaluate(() => {
    const paint = Object.fromEntries(performance.getEntriesByType('paint').map((entry) => [entry.name, entry.startTime]));
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      firstPaint: paint['first-paint'] ?? null,
      firstContentfulPaint: paint['first-contentful-paint'] ?? null,
      domContentLoaded: nav?.domContentLoadedEventEnd ?? null,
      ready: window.__ready,
      controlled: !!navigator.serviceWorker?.controller,
      files: window.app.vault.getFiles().length,
    };
  });
  result.transferredKb = Math.round(transferred / 1024);
  await page.close();
  return result;
}

function median(values) {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const rows = [];
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const kind of ['fixture', 'generated'].filter((name) => !only || name === only)) {
    const vault = await makeVault(kind);
    const server = await startServer(vault);
    try {
      for (const profile of PROFILES.filter((candidate) => !onlyProfile || candidate.name.startsWith(onlyProfile))) {
        const cold = [];
        const warm = [];
        for (let run = 0; run < runs; run++) {
          const context = await browser.newContext({ ...profile.context, baseURL: base });
          cold.push(await measure(context, profile));
          // Let a service worker finish installing and the metadata index reach its store.
          await new Promise((resolve) => setTimeout(resolve, 2500));
          warm.push(await measure(context, profile));
          await context.close();
        }
        for (const [start, samples] of [['cold', cold], ['warm', warm]]) {
          rows.push({
            vault: kind === 'fixture' ? 'fixture' : `${noteCount} notes`,
            files: samples[0].files,
            profile: profile.name,
            start,
            firstPaint: median(samples.map((sample) => sample.firstPaint)),
            firstContentfulPaint: median(samples.map((sample) => sample.firstContentfulPaint)),
            ready: median(samples.map((sample) => sample.ready)),
            transferredKb: median(samples.map((sample) => sample.transferredKb)),
            serviceWorker: samples.every((sample) => sample.controlled),
          });
        }
      }
    } finally {
      await server.stop();
      await rm(vault, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}

const round = (value) => (value === null ? '-' : String(Math.round(value)));
console.log(`\nMedian of ${runs} runs, ms from navigation start\n`);
console.log('| Vault | Profile | Start | First paint | First contentful paint | Workspace ready | Transferred (kB) | Served by service worker |');
console.log('|---|---|---|---|---|---|---|---|');
for (const row of rows) {
  console.log(
    `| ${row.vault} (${row.files} files) | ${row.profile} | ${row.start} | ${round(row.firstPaint)} | ${round(row.firstContentfulPaint)} | ${round(row.ready)} | ${round(row.transferredKb)} | ${row.serviceWorker ? 'yes' : 'no'} |`,
  );
}
if (jsonOut) await writeFile(jsonOut, JSON.stringify(rows, null, 2));
