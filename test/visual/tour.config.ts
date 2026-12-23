import { defineConfig, devices } from '@playwright/test';

// The tour drives the BUILT app (`npm run build` first) against a real server on a throwaway copy of
// the fixture vault, like the e2e suite, but lives with the other visual checks and writes its
// evidence to test-results/tour/. Run: npx playwright test -c test/visual/tour.config.ts
const port = Number(process.env.HAKDOC_E2E_PORT ?? 14708);

export default defineConfig({
  testDir: '.',
  testMatch: 'tour.spec.ts',
  outputDir: '../../test-results/tour-artifacts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 900_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    trace: 'off',
    actionTimeout: 8000,
    screenshot: 'off',
  },
  projects: [
    // The stock desktop descriptor identifies as Windows; the tour is the evidence for how this looks on a Mac.
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    },
    { name: 'phone', use: { ...devices['iPhone 15 Pro'], channel: 'chrome', defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: `node start-tour-server.mjs ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    // The file watcher alone can take ten seconds to be ready on a busy machine.
    timeout: 120_000,
  },
});
