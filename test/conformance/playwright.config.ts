import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// The conformance suite: real community plugins and a real theme in the built app, in real Chrome.
// Every scenario starts its own server on a fresh vault (see harness.ts), so there is no shared
// `webServer` here. Run with `npm run conformance`.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.HAKDOC_CONFORMANCE_PORT ?? process.env.HAKDOC_E2E_PORT ?? 14707);

export default defineConfig({
  testDir: '.',
  testMatch: ['*.spec.ts'],
  outputDir: path.join(root, 'test-results/conformance-artifacts'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // A control that is not there fails its own check instead of running out the whole scenario.
    actionTimeout: 10_000,
    // A service worker would answer requests out of sight of the request log.
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { ...devices['iPhone 15 Pro'], channel: 'chrome', defaultBrowserType: 'chromium' } },
  ],
});
