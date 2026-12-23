// Telling the user about a new version, and applying it when they say so. Nothing here reloads on
// its own: the notice has a button, and so have the sync panel and the command.
import type { AppInternal } from '../obsidian/internal';
import { Notice } from '../obsidian/ui/notice';
import { applyUpdate, checkForUpdate, onUpdateState, updateState, type UpdateState } from './service-worker';
import { t } from './strings';

interface SavableView {
  dirty?: boolean;
  save?: () => Promise<void>;
}

/** Writes every open editor that has unsaved text; resolves when all of them have answered. */
export async function saveOpenEditors(app: AppInternal): Promise<void> {
  const saves: Array<Promise<unknown>> = [];
  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view as unknown as SavableView | undefined;
    if (view?.dirty === true && typeof view.save === 'function') saves.push(view.save().catch((error: unknown) => console.error(error)));
  });
  await Promise.all(saves);
}

/** Shows the update notice when a version waits and registers the two commands. Returns the function that stops it. */
export function installUpdatePrompt(app: AppInternal): () => void {
  let notice: Notice | null = null;
  const reload = (): void => void applyUpdate(() => saveOpenEditors(app));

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
