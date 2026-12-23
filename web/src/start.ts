// Start-up proper. The global helpers must exist before any other app module is evaluated, so the
// rest of the app is imported dynamically after they are installed.
import { installHostGlobals } from './obsidian/base/globals/host';
import { registerServiceWorker } from './shell/service-worker';
import { createSplash } from './shell/splash';

installHostGlobals(window);

// Offline shell and updates (shell/service-worker.ts); the dev server serves modules itself.
if (import.meta.env.PROD) registerServiceWorker();

void (async () => {
  let parts: [typeof import('./boot'), typeof import('./compose')];
  try {
    parts = await Promise.all([import('./boot'), import('./compose')]);
  } catch (error) {
    // The app's own code did not arrive (connection lost half-way, or a build replaced under a
    // page that was open): say so instead of leaving the splash up for ever.
    console.error('HakDoc failed to load', error);
    createSplash(document.body).fail(error);
    return;
  }
  const [{ boot }, { appParts, prepareHost }] = parts;
  prepareHost(window);
  // A failed start has already put its error screen on the page and logged the cause.
  await boot(appParts).catch(() => {});
})();
