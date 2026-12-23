import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.HAKDOC_E2E_PORT ?? 14388);

// End-to-end tests run the built app (`npm run build` first) against a real server
// whose vault is a throwaway copy of test/fixtures/vault.
export default defineConfig({
  testDir: './test',
  // The conformance suite has its own configuration (test/conformance/playwright.config.ts).
  testMatch: ['e2e/**/*.spec.ts'],
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { ...devices['iPhone 15 Pro'], channel: 'chrome', defaultBrowserType: 'chromium' }, testMatch: ['e2e/**/*.spec.ts'] },
  ],
  webServer: {
    command: `node test/e2e/start-server.mjs ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
