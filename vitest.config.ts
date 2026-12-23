import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['server/**/*.test.ts', 'shared/**/*.test.ts'],
          // File-watcher events arrive late on a busy machine; the waits inside the tests are the real limit.
          testTimeout: 30_000,
        },
      },
      {
        // Client modules exercised against a real server instance.
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 30_000,
        },
      },
      {
        extends: './web/vite.config.ts',
        test: {
          name: 'web',
          environment: 'happy-dom',
          include: ['web/src/**/*.test.ts'],
          setupFiles: ['web/src/test/setup.ts'],
        },
      },
    ],
  },
});
