// Entry point. The global helpers must exist before any other app module is evaluated, so the rest
// of the app is imported dynamically after they are installed.
import './styles/index.css';
import.meta.glob('./styles/core/*.css', { eager: true });
import { installHostGlobals } from './obsidian/base/globals/host';

installHostGlobals(window);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Offline shell is an enhancement; the app works without it.
  });
}

void (async () => {
  const [{ boot }, { appParts, prepareHost }] = await Promise.all([import('./boot'), import('./compose')]);
  prepareHost(window);
  // A failed start has already put its error screen on the page and logged the cause.
  await boot(appParts).catch(() => {});
})();
