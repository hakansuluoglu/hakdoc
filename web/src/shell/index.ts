// The app shell: what makes the page behave like an installed app. Wired from boot.ts in two steps.
//
// `prepareShell(win)` needs no app and runs before anything is on screen: the context-menu guard,
// long press, zoom gestures.
// `installShell(app)` runs when every manager exists and before any plugin loads: sync status and
// panel, conflict notices, history "back", the on-screen keyboard, theme colour, update prompt,
// shortcut alternatives.
import type { AppInternal } from '../obsidian/internal';
import { showConflictNotice, showWriteFailedNotice } from './conflicts';
import { installContextMenuGuard } from './context-menu';
import { watchDisplayMode } from './display-mode';
import { installFileDropGuard, installGestureGuards } from './gestures';
import { goBackInApp, installHistoryBack } from './history-back';
import { applyTabSafeHotkeys } from './hotkeys';
import { installSoftKeyboard } from './keyboard';
import { installLongPress } from './long-press';
import type { Splash } from './splash';
import { t } from './strings';
import { SyncPanel } from './sync-panel';
import { mountSyncIndicators, SyncStatus } from './sync-status';
import { installThemeColor } from './theme-color';
import { checkForUpdate } from './service-worker';
import { installUpdatePrompt, saveOpenEditors } from './update';

const prepared = new WeakSet<Window>();

/** Page-level behaviour that needs no app. Idempotent per window. */
export function prepareShell(win: Window = window): void {
  if (prepared.has(win)) return;
  prepared.add(win);
  installContextMenuGuard(win);
  installLongPress(win);
  installGestureGuards(win);
  installFileDropGuard(win);
}

export interface ShellOptions {
  /** The start-up splash, to show the progress of the first indexing pass on. */
  splash?: Splash;
}

/** What `installShell` hands back, also published as `app.shell` for the console and for tests. */
export interface Shell {
  sync: SyncStatus;
  /** Opens the sync panel (a second call while it is open does nothing). */
  openSyncPanel(): void;
  /** One step back, as the Back button does; `false` when there was nothing to go back to. */
  goBack(): boolean;
  /** Removes everything the shell added. */
  destroy(): void;
}

const installed = new WeakMap<AppInternal, Shell>();

/** Wires the shell into a constructed app (boot step 3 done, no plugin loaded yet). Idempotent per app. */
export function installShell(app: AppInternal, options: ShellOptions = {}): Shell {
  const existing = installed.get(app);
  if (existing) return existing;
  const win = window;
  const disposers: Array<() => void> = [];

  // --- Sync status, panel, notices ---
  const sync = new SyncStatus(app);
  let panel: SyncPanel | null = null;
  const openSyncPanel = (): void => {
    if (panel?.containerEl.isConnected) return;
    panel = new SyncPanel(app, sync, () => saveOpenEditors(app));
    panel.open();
  };
  disposers.push(() => sync.destroy(), mountSyncIndicators(app, sync, openSyncPanel));
  app.commands.addCommand({ id: 'hakdoc:show-sync', name: t('sync.open-panel'), icon: 'lucide-cloud', callback: openSyncPanel });
  disposers.push(() => app.commands.removeCommand('hakdoc:show-sync'));

  // The vault layer announces conflicts and refused writes through these two; the shell's versions
  // carry the buttons ("Open both", "Details").
  const fileManager = app.fileManager as unknown as {
    announceConflict?: (info: { path: string; conflictPath: string }) => void;
    announceWriteFailed?: (info: { path: string; code: string; message: string }) => void;
  };
  fileManager.announceConflict = (info) => void showConflictNotice(app, info);
  fileManager.announceWriteFailed = (info) => void showWriteFailedNotice(info, openSyncPanel);

  // --- Platform glue ---
  const goBack = (): boolean => goBackInApp(app);
  disposers.push(installHistoryBack(win, goBack), installSoftKeyboard(app, win), installThemeColor(app, win.document), installUpdatePrompt(app));

  // The event stream reconnecting usually means the server was restarted: after a deployment that
  // is the moment a new version exists, so look for it now instead of at the next periodic check.
  const events = app.events as unknown as { on?: (type: 'open', listener: (info: { reconnected: boolean }) => void) => () => void } | undefined;
  if (typeof events?.on === 'function') {
    disposers.push(
      events.on('open', (info) => {
        if (info?.reconnected) void checkForUpdate();
      }),
    );
  }

  // The ground for an iPhone's white status-bar text on the light theme (shell.css decides when it shows).
  const scrim = win.document.body.createDiv({ cls: 'hakdoc-statusbar-scrim', attr: { 'aria-hidden': 'true' } });
  disposers.push(() => scrim.remove());

  // --- Shortcuts: once every core plugin and plugin has registered its commands, and on every display-mode switch ---
  let standalone = false;
  let commandsReady = false;
  disposers.push(
    watchDisplayMode(win, (value) => {
      standalone = value;
      if (commandsReady) applyTabSafeHotkeys(app, standalone);
    }),
  );
  app.workspace.onLayoutReady(() => {
    commandsReady = true;
    applyTabSafeHotkeys(app, standalone);
  });

  // --- The first indexing pass can take a while on a large vault: show how far it is ---
  const splash = options.splash;
  const cache = app.metadataCache as unknown as { on?: (name: string, callback: (progress: { done: number; total: number }) => void) => unknown; offref?: (ref: unknown) => void };
  if (splash && typeof cache?.on === 'function') {
    const ref = cache.on('index-progress', (progress) => {
      // Small vaults are done before a bar would be seen.
      if (progress && progress.total >= 200) {
        splash.progress(progress.done, progress.total);
        if (progress.done < progress.total) splash.set(t('start.indexing', { done: progress.done.toLocaleString('en'), total: progress.total.toLocaleString('en') }));
      }
    });
    app.workspace.onLayoutReady(() => cache.offref?.(ref));
  }

  const shell: Shell = {
    sync,
    openSyncPanel,
    goBack,
    destroy(): void {
      for (const dispose of disposers.splice(0)) dispose();
      installed.delete(app);
    },
  };
  installed.set(app, shell);
  (app as unknown as { shell?: Shell }).shell = shell;
  return shell;
}
