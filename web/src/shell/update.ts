// Telling the user about a new version, and applying it when they say so. Nothing here reloads on
// its own: the notice has a button, and so have the sync panel and the command.
import type * as O from 'obsidian';
import type { AppInternal } from '../obsidian/internal';
import { Notice } from '../obsidian/ui/notice';
import { TextFileView, textWriteUnderWay } from '../obsidian/workspace/views';
import { applyUpdate, checkForUpdate, onUpdateState, updateState, type UpdateState } from './service-worker';
import { t } from './strings';

interface SavableView {
  dirty?: boolean;
  file?: O.TFile | null;
  save?: () => Promise<void>;
}

/** An open editor whose text could not be written. */
export interface UnsavedEditor {
  name: string;
  error: unknown;
}

/** Writes every open editor's text; resolves, once all of them have answered, with those that could not be written. */
export async function saveOpenEditors(app: AppInternal): Promise<UnsavedEditor[]> {
  const saves: Array<Promise<UnsavedEditor | null>> = [];
  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view as unknown as SavableView | undefined;
    if (!view || typeof view.save !== 'function') return;
    // Every text view, not only those with a `dirty` flag: a plugin's (Kanban) has only the delayed `requestSave`.
    if (!(view instanceof TextFileView) && view.dirty !== true) return;
    const name = view.file?.basename ?? leaf.getDisplayText();
    saves.push(
      // `save` may be a plugin's: one that throws before it returns, or returns no promise, is one failed save.
      Promise.resolve()
        .then(() => view.save?.())
        // A view with nothing new to write may still have a write on its way.
        .then(() => (view instanceof TextFileView ? textWriteUnderWay(view) : undefined))
        .then(
          () => null,
          (error: unknown) => {
            console.error(error);
            return { name, error };
          },
        ),
    );
  });
  return (await Promise.all(saves)).filter((entry): entry is UnsavedEditor => entry !== null);
}

/**
 * Switches to the waiting version, but only when nothing would be lost by it: the server answers
 * (the app cannot start without it, so a reload offline would end the session) and every open
 * editor is saved. Resolves `false`, after saying why in a notice, when it did not reload.
 */
export async function reloadForUpdate(app: AppInternal): Promise<boolean> {
  try {
    return await reloadWhenSafe(app);
  } catch (error) {
    // Never rejects: the callers put their button or notice back on `false`.
    console.error(error);
    new Notice(t('update.failed'));
    return false;
  }
}

async function reloadWhenSafe(app: AppInternal): Promise<boolean> {
  // Asked now: `vault.isOnline` may be stale.
  const probe = (app.vault.adapter as unknown as { probe?: () => Promise<boolean> }).probe;
  if (typeof probe === 'function' && !(await probe.call(app.vault.adapter).catch(() => false))) {
    new Notice(t('update.offline'));
    return false;
  }
  const unsaved = await saveOpenEditors(app);
  if (unsaved.length > 0) {
    new Notice(t('update.unsaved', { names: unsaved.map((entry) => `"${entry.name}"`).join(', ') }), 0);
    return false;
  }
  await applyUpdate();
  return true;
}

/** Shows the update notice when a version waits and registers the two commands. Returns the function that stops it. */
export function installUpdatePrompt(app: AppInternal): () => void {
  let notice: Notice | null = null;
  const reload = (): void => {
    void reloadForUpdate(app).then((reloading) => {
      // The click took the notice away; the version still waits.
      if (!reloading) show(updateState());
    });
  };

  const show = (state: UpdateState): void => {
    notice?.hide();
    notice = null;
    if (state === 'none') return;
    // Stays until dismissed: an update is not urgent, and a toast that vanishes would hide it for good.
    notice = new Notice(t(state === 'ready' ? 'update.ready' : 'update.elsewhere'), 0);
    notice.containerEl.addClass('mod-update');
    notice.addButton(t('update.reload'), reload);
  };

  app.commands.addCommand({
    id: 'hakdoc:apply-update',
    name: t('update.command'),
    icon: 'lucide-refresh-cw',
    checkCallback: (checking: boolean) => {
      if (updateState() === 'none') return false;
      if (!checking) reload();
      return true;
    },
  });
  app.commands.addCommand({
    id: 'hakdoc:check-for-update',
    name: t('update.check-command'),
    icon: 'lucide-refresh-cw',
    callback: () => {
      void checkForUpdate().then((found) => {
        if (!found) new Notice(t('update.none'));
      });
    },
  });

  const stop = onUpdateState(show);
  // A version may have been waiting since before the app existed.
  app.workspace.onLayoutReady(() => show(updateState()));
  return () => {
    stop();
    notice?.hide();
    app.commands.removeCommand('hakdoc:apply-update');
    app.commands.removeCommand('hakdoc:check-for-update');
  };
}
