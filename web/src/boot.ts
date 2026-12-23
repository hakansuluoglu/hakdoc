// The start-up sequence (design/architecture.md "Start-up sequence", design/seams.md §2.1).
// Phases 1 and 2 happen here; `App` runs phases 3 to 8 in `app.boot()`.
import { installHostGlobals } from './obsidian/base/globals/host';
import { Platform } from './obsidian/base/platform';
import type * as I from './obsidian/internal';
import { App, resolveConfigDir } from './obsidian/plugin/app';
import { Notice } from './obsidian/ui/notice';
import { ApiError } from './server/api';
import { ServerEvents } from './server/events';
import { getServerApi } from './server/instance';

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
  'failed-title': 'HakDoc could not start',
  'offline-title': 'The HakDoc server cannot be reached',
  'offline-hint': 'Check that the server is running and that this device is on the same network, then try again.',
  'failed-hint': 'The details below help to find the cause. Reloading often helps after an update.',
  retry: 'Try again',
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

interface Splash {
  set(message: string): void;
  done(): void;
  fail(error: unknown): void;
}

/**
 * The screen shown until the workspace is there, and the one shown instead when start-up fails.
 * It carries a few inline declarations so that it is readable even when the stylesheet itself is
 * what failed to load; everything else about its look belongs to the stylesheet (`.app-splash`).
 */
function createSplash(containerEl: HTMLElement): Splash {
  const el = containerEl.createDiv({ cls: 'app-splash', attr: { role: 'status', 'aria-live': 'polite' } });
  el.style.cssText =
    'position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;' +
    // Theme colours when the stylesheet is there, system colours when it is not.
    'background:var(--background-primary, Canvas);color:var(--text-normal, CanvasText);';
  el.createDiv({ cls: 'app-splash-title', text: 'HakDoc' });
  const messageEl = el.createDiv({ cls: 'app-splash-message', text: t('starting') });
  return {
    set(message: string): void {
      messageEl.setText(message);
    },
    done(): void {
      el.remove();
    },
    fail(error: unknown): void {
      const offline = error instanceof ApiError && error.code === 'EOFFLINE';
      el.empty();
      el.addClass('mod-error');
      el.setAttr('role', 'alert');
      el.createEl('h1', { cls: 'app-splash-title', text: t(offline ? 'offline-title' : 'failed-title') });
      el.createEl('p', { cls: 'app-splash-message', text: t(offline ? 'offline-hint' : 'failed-hint') });
      const details = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      const pre = el.createEl('pre', { cls: 'app-splash-details', text: details });
      pre.style.cssText = 'max-width:100%;max-height:40vh;overflow:auto;text-align:left;white-space:pre-wrap;user-select:text;';
      const retry = el.createEl('button', { cls: 'mod-cta', text: t('retry'), attr: { type: 'button' } });
      retry.addEventListener('click', () => window.location.reload());
      retry.focus();
    },
  };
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

  const splash = createSplash(document.body);
  try {
    // Phase 2. The change feed starts before the tree request, so no change falls between the two.
    splash.set(t('connecting'));
    const api = getServerApi();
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
    const app = new App(
      {
        api,
        events,
        appId,
        vaultName,
        tree,
        configFiles,
        containerEl: document.body,
        onProgress: (phase) => splash.set(t(phase)),
      },
      appParts,
    );
    // Published before any asynchronous step: plugins use a bare `app`.
    (window as unknown as Record<string, unknown>).app = app;
    await app.boot();
    splash.done();
    return app;
  } catch (error) {
    console.error('HakDoc failed to start', error);
    splash.fail(error);
    throw error;
  }
}
