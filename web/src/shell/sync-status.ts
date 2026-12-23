// What the app knows about the user's changes reaching the server, as one small state, and the
// indicator that shows it: an item in the status bar (pointer devices) and a button in every view
// header (touch devices, where the status bar is not shown). Both open the sync panel.
import type * as O from 'obsidian';
import { setIcon } from '../obsidian/icons/icons';
import type { AppInternal } from '../obsidian/internal';
import { anyPhase } from '../obsidian/internal';
import { plural, t } from './strings';

/**
 * `saved`: nothing is waiting. `saving`: an open editor has changes that are on their way.
 * `unsaved`: an editor has had changes for a while that were not written (a save was refused).
 * `sending`: the connection is back and queued changes are going out. `offline`: no connection;
 * changes are queued. `failed`: the server refused a queued change for good.
 */
export type SyncKind = 'saved' | 'saving' | 'unsaved' | 'sending' | 'offline' | 'failed';

export interface SyncSnapshot {
  online: boolean;
  /** Notes and files waiting in the offline queue. */
  pending: number;
  /** Settings and layout files waiting in the queue: sent like the rest, but not counted as the user's changes. */
  settingsPending: number;
  /** Queued writes the server refused, of either kind. */
  failed: number;
  /** An open editor holds changes that are not written yet. */
  unsaved: boolean;
  /** `unsaved` has been true for longer than a save takes. */
  stalled: boolean;
}

export interface SyncDisplay {
  kind: SyncKind;
  icon: string;
  /** Short, for the status bar and as the accessible name. */
  label: string;
  /** One sentence, for the tooltip and the panel. */
  detail: string;
}

/** The editor writes two seconds after the last keystroke. */
const SAVE_DEBOUNCE_MS = 2000;
/** What a request may take before the vault layer gives up on it and queues the write instead. */
const DEFAULT_WRITE_DEADLINE_MS = 15_000;
/** Slack on top of the two, so a write that is merely slow is never reported as stuck. */
const GRACE_MARGIN_MS = 5000;

/**
 * How long text may stay unwritten before that is worth telling: the editor's wait plus the time
 * the vault layer allows a request. Until then a save is on its way ("Saving…"); a connection that
 * hangs ends in the offline queue within that time, and only a refused save is left over after it.
 */
export function saveGraceMs(writeDeadlineMs: number = DEFAULT_WRITE_DEADLINE_MS): number {
  return SAVE_DEBOUNCE_MS + writeDeadlineMs + GRACE_MARGIN_MS;
}
const POLL_MS = 300;
/** Editing counts as unsaved for this long even before the view has marked itself dirty. */
const EDIT_SETTLE_MS = 600;

/** The one state to show for a snapshot: the most urgent thing wins. */
export function describeSync(snapshot: SyncSnapshot): SyncDisplay {
  if (snapshot.failed > 0) {
    return { kind: 'failed', icon: 'lucide-cloud-exclamation-point', label: plural('sync.failed', snapshot.failed), detail: t('sync.failed-detail') };
  }
  if (!snapshot.online) {
    const label = snapshot.pending > 0 ? plural('sync.offline', snapshot.pending) : t('sync.offline');
    return { kind: 'offline', icon: 'lucide-cloud-off', label, detail: t('sync.offline-detail') };
  }
  if (snapshot.pending > 0) {
    return { kind: 'sending', icon: 'lucide-cloud-upload', label: plural('sync.sending', snapshot.pending), detail: t('sync.sending-detail') };
  }
  if (snapshot.unsaved && snapshot.stalled) {
    return { kind: 'unsaved', icon: 'lucide-cloud-exclamation-point', label: t('sync.unsaved'), detail: t('sync.unsaved-detail') };
  }
  if (snapshot.unsaved || snapshot.settingsPending > 0) {
    return { kind: 'saving', icon: 'lucide-cloud-upload', label: t('sync.saving'), detail: t('sync.saving-detail') };
  }
  return { kind: 'saved', icon: 'lucide-cloud-check', label: t('sync.saved'), detail: t('sync.saved-detail') };
}

type Listener = (display: SyncDisplay, snapshot: SyncSnapshot) => void;

/** Whether a vault path is a settings or layout file (the config folder, or any dot folder) rather than the user's content. */
export function isSettingsPath(path: string, configDir: string = '.obsidian'): boolean {
  return path === configDir || path.startsWith(`${configDir}/`) || path.split('/').some((part) => part.startsWith('.'));
}

interface QueueEntry {
  path: string;
  state: 'pending' | 'failed';
}

interface DirtyView {
  dirty?: boolean;
  actionsEl?: HTMLElement;
  addAction?: (icon: string, title: string, callback: (evt: MouseEvent) => unknown) => HTMLElement;
}

/** Follows the vault and the open editors and tells its listeners when the state to show changes. */
export class SyncStatus {
  private app: AppInternal;
  private listeners = new Set<Listener>();
  private refs: Array<{ target: { offref(ref: O.EventRef): void }; ref: O.EventRef }> = [];
  private lastEditAt = 0;
  private unsavedSince = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue = { pending: 0, settingsPending: 0, failed: 0 };
  private current: SyncSnapshot;
  private shown: SyncDisplay;

  constructor(app: AppInternal) {
    this.app = app;
    this.readQueue();
    this.current = this.read();
    this.shown = describeSync(this.current);
    const vault = app.vault;
    const workspace = app.workspace;
    const listen = (target: O.Events, name: string, callback: () => void): void => {
      this.refs.push({ target, ref: target.on(name, callback) });
    };
    const queueChanged = (): void => {
      this.readQueue();
      this.refresh();
    };
    listen(vault, 'hakdoc:sync', queueChanged);
    listen(vault, 'hakdoc:write-failed', queueChanged);
    listen(vault, 'modify', () => this.refresh());
    listen(workspace, 'editor-change', () => {
      this.lastEditAt = Date.now();
      this.refresh();
    });
    listen(workspace, 'layout-change', () => this.refresh());
  }

  get snapshot(): SyncSnapshot {
    return this.current;
  }

  get display(): SyncDisplay {
    return this.shown;
  }

  /** Calls `listener` now and whenever the state changes; returns the function that unsubscribes. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.shown, this.current);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    for (const { target, ref } of this.refs.splice(0)) target.offref(ref);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  private anyDirty(): boolean {
    const workspace = this.app.workspace;
    if (!workspace || !anyPhase(workspace).rootSplit || typeof workspace.iterateAllLeaves !== 'function') return false;
    let dirty = false;
    workspace.iterateAllLeaves((leaf) => {
      if ((leaf.view as unknown as DirtyView | undefined)?.dirty === true) dirty = true;
    });
    return dirty;
  }

  /** Counts the queue by kind. Only when the queue changed: listing it measures every entry. */
  private readQueue(): void {
    const vault = this.app.vault;
    const adapter = vault.adapter as unknown as { queuedWrites?: () => QueueEntry[] };
    const counts = { pending: 0, settingsPending: 0, failed: 0 };
    if (typeof adapter?.queuedWrites !== 'function') {
      counts.pending = vault.pendingWrites ?? 0;
      counts.failed = vault.failedWrites ?? 0;
    } else {
      for (const entry of adapter.queuedWrites()) {
        if (entry.state === 'failed') counts.failed += 1;
        else if (isSettingsPath(entry.path, vault.configDir)) counts.settingsPending += 1;
        else counts.pending += 1;
      }
    }
    this.queue = counts;
  }

  private read(): SyncSnapshot {
    const vault = this.app.vault;
    const now = Date.now();
    const unsaved = this.anyDirty() || now - this.lastEditAt < EDIT_SETTLE_MS;
    if (!unsaved) this.unsavedSince = 0;
    else if (this.unsavedSince === 0) this.unsavedSince = now;
    // Typing keeps moving the save out; only quiet, unsaved text is stalled.
    const quietFor = now - Math.max(this.lastEditAt, this.unsavedSince);
    return {
      online: vault.isOnline !== false,
      pending: this.queue.pending,
      settingsPending: this.queue.settingsPending,
      failed: this.queue.failed,
      unsaved,
      stalled: unsaved && quietFor > saveGraceMs((vault.adapter as unknown as { writeDeadlineMs?: number })?.writeDeadlineMs),
    };
  }

  /** Re-reads the state and notifies when what is shown changed. `queue`: also recount the queue (after acting on it). */
  refresh(queue: boolean = false): void {
    if (queue) this.readQueue();
    const next = this.read();
    const display = describeSync(next);
    const changed = display.kind !== this.shown.kind || display.label !== this.shown.label;
    this.current = next;
    this.shown = display;
    if (changed) for (const listener of [...this.listeners]) listener(display, next);
    // While something is unsaved there is no event for "the save landed": look again shortly.
    if (this.timer) clearTimeout(this.timer);
    this.timer = next.unsaved ? setTimeout(() => this.refresh(), POLL_MS) : null;
  }
}

/** Fills an indicator element: icon, state attribute, count, accessible name (which is also its tooltip). */
function paint(el: HTMLElement, iconEl: HTMLElement, display: SyncDisplay, snapshot: SyncSnapshot): void {
  if (el.dataset.syncKind !== display.kind || !iconEl.firstChild) {
    el.dataset.syncKind = display.kind;
    setIcon(iconEl, display.icon);
  }
  const count = snapshot.failed > 0 ? snapshot.failed : snapshot.pending;
  if (count > 0) el.dataset.syncCount = count > 99 ? '99+' : String(count);
  else delete el.dataset.syncCount;
  const name = `${t('sync.label')}: ${display.label}`;
  if (el.getAttribute('aria-label') !== name) el.setAttribute('aria-label', name);
}

/**
 * Shows the state in the status bar and in the view headers. `open` is what a click does.
 * Returns the function that removes everything again.
 */
export function mountSyncIndicators(app: AppInternal, status: SyncStatus, open: () => void): () => void {
  // --- Status bar (shown where a precise pointer exists) ---
  const item = app.statusBar.registerStatusBarItem();
  item.addClasses(['mod-clickable', 'hakdoc-sync-status']);
  item.setAttribute('role', 'button');
  item.setAttribute('tabindex', '0');
  item.setAttribute('data-tooltip-position', 'top');
  const itemIcon = item.createSpan('status-bar-item-icon');
  const itemText = item.createSpan('status-bar-item-segment');
  item.addEventListener('click', open);
  item.addEventListener('keydown', (evt) => {
    if (evt.key !== 'Enter' && evt.key !== ' ') return;
    evt.preventDefault();
    open();
  });

  // --- View headers of the main area (the stylesheet shows it where the status bar is not). Side
  // panes keep their headers to themselves: one indicator per tab is enough. ---
  const buttons = new Map<object, { el: HTMLElement }>();
  const attach = (): void => {
    const workspace = app.workspace;
    if (!workspace || !anyPhase(workspace).rootSplit || typeof workspace.iterateRootLeaves !== 'function') return;
    const live = new Set<object>();
    workspace.iterateRootLeaves((leaf) => {
      const view = leaf.view as unknown as (DirtyView & object) | undefined;
      if (!view || !(view.actionsEl instanceof HTMLElement) || typeof view.addAction !== 'function') return;
      live.add(view);
      const existing = buttons.get(view);
      if (existing && existing.el.isConnected) return;
      let el: HTMLElement;
      try {
        el = view.addAction(status.display.icon, t('sync.label'), open);
      } catch (error) {
        console.error(error);
        return;
      }
      el.addClass('hakdoc-sync-status');
      el.dataset.syncKind = status.display.kind;
      paint(el, el, status.display, status.snapshot);
      buttons.set(view, { el });
    });
    for (const view of [...buttons.keys()]) if (!live.has(view)) buttons.delete(view);
  };

  const stop = status.onChange((display, snapshot) => {
    paint(item, itemIcon, display, snapshot);
    itemText.setText(display.label);
    for (const { el } of buttons.values()) paint(el, el, display, snapshot);
  });
  const refs = [app.workspace.on('layout-change', attach), app.workspace.on('active-leaf-change', attach)];
  app.workspace.onLayoutReady(attach);
  return () => {
    stop();
    for (const ref of refs) app.workspace.offref(ref);
    item.remove();
    for (const { el } of buttons.values()) el.remove();
    buttons.clear();
  };
}
