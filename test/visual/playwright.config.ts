import { defineConfig, devices } from '@playwright/test';

// The style gallery: one screenshot per surface and theme, plus layout assertions. It serves its
// own bundle through request interception, so it needs neither the build nor the app server.
// Run: npx playwright test -c test/visual/playwright.config.ts
export default defineConfig({
  testDir: '.',
  testMatch: 'gallery.spec.ts',
  outputDir: '../../test-results/gallery-artifacts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  reporter: [['list']],
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
    { name: 'phone', use: { ...devices['iPhone 15 Pro'], channel: 'chrome', defaultBrowserType: 'chromium' } },
  ],
});
