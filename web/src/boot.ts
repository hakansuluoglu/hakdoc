// The start-up sequence (design/architecture.md "Start-up sequence", design/seams.md §2.1).
// Phases 1 and 2 happen here; `App` runs phases 3 to 8 in `app.boot()`.
import { installHostGlobals } from './obsidian/base/globals/host';
import { Platform } from './obsidian/base/platform';
import type * as I from './obsidian/internal';
import { App, resolveConfigDir } from './obsidian/plugin/app';
import { Notice } from './obsidian/ui/notice';
import { ServerEvents } from './server/events';
import { getServerApi } from './server/instance';
// App shell (web/src/shell): the splash and failure screens, and everything `installShell` wires.
import { installShell, prepareShell } from './shell';
import { createSplash } from './shell/splash';

const STRINGS = {
  starting: 'Starting…',
  connecting: 'Connecting to the server…',
  config: 'Reading settings…',
  'core-plugins': 'Starting core features…',
  plugins: 'Loading plugins…',
  vault: 'Reading the vault…',
  metadata: 'Indexing notes…',
  layout: 'Restoring the workspace…',
  ready: 'Ready',
} as const;

function t(key: keyof typeof STRINGS): string {
  return STRINGS[key];
}

/** The names of the config files fetched in one round trip before the app exists. */
function prefetchPaths(configDir: string): string[] {
  // One layout file on every device (seams Decision 25); the desktop file is only ever imported.
  return [
    'app.json',
    'appearance.json',
    'core-plugins.json',
    'community-plugins.json',
    'hotkeys.json',
    'types.json',
    'workspace-mobile.json',
    'workspace.json',
  ].map(
    (name) => `${configDir}/${name}`,
  );
}

/**
 * Starts the app: globals, server connection, `App`, `window.app`, then the eight phases. Resolves
 * with the app once the workspace layout is ready. When the server is unreachable or a phase throws,
 * a readable error screen replaces the splash and the promise rejects.
 */
export async function boot(appParts: I.AppParts): Promise<I.AppInternal> {
  // Phase 1. Nothing else may run before the globals exist.
  installHostGlobals(window);
  // The same binding the `obsidian` module exports; plugins also reach it as a bare global.
  (window as unknown as Record<string, unknown>).Notice = Notice;

  const splash = createSplash(document.body, t('starting'));
  // Shell: page-level behaviour that needs no app (context menu, long press, zoom gestures).
  prepareShell(window);
  const api = getServerApi();
  try {
    // Phase 2. The change feed starts before the tree request, so no change falls between the two.
    splash.set(t('connecting'));
    const events = new ServerEvents(api.eventsUrl());
    events.start();
    const { appId, vaultName } = await api.health();
    const tree = api.tree();
    const configFiles = api.readMany(prefetchPaths(resolveConfigDir(appId)));
    // Both are awaited later, inside `app.boot()`; a failure before that must not surface as an
    // unhandled rejection on top of the error screen.
    tree.catch(() => {});
    configFiles.catch(() => {});

    // Phase 3 onwards.
    const created = new App(
      {
        api,
        events,
        appId,
        vaultName,
        tree,
        configFiles,
        containerEl: document.body,
        onProgress: (phase) => {
          splash.set(t(phase));
          // Shell: every manager exists from the first plugin phase on, and no plugin has run yet.
          if (phase === 'core-plugins') installShell(created, { splash });
        },
      },
      appParts,
    );
    const app = created;
    // Published before any asynchronous step: plugins use a bare `app`.
    (window as unknown as Record<string, unknown>).app = app;
    await app.boot();
    splash.done();
    return app;
  } catch (error) {
    console.error('HakDoc failed to start', error);
    // Shell: an unreachable server gets the calm screen that keeps looking for it.
    splash.fail(error, { probe: () => api.health().then(() => true, () => false) });
    throw error;
  }
}
