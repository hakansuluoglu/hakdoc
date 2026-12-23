// What happens when an offline change could not be applied: the vault saved it as a conflict copy
// next to the note, or the server refused it. The user is told once, with a way to act on it, and
// the sync panel keeps both listed afterwards.
import type * as O from 'obsidian';
import { Platform } from '../obsidian/base/platform';
import type { AppInternal } from '../obsidian/internal';
import { Notice } from '../obsidian/ui/notice';
import { t } from './strings';

/** Long enough to read two file names and reach the button; the panel keeps the entry afterwards. */
const NOTICE_MS = 20_000;

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function findFile(app: AppInternal, path: string): O.TFile | null {
  const file = app.vault.getAbstractFileByPath(path);
  return file && 'extension' in file ? (file as O.TFile) : null;
}

/**
 * Opens the note and its conflict copy: side by side where the screen can split, as two tabs
 * (the copy in front) on a phone. Resolves `false` when one of the two no longer exists.
 */
export async function openBoth(app: AppInternal, path: string, conflictPath: string): Promise<boolean> {
  const note = findFile(app, path);
  const copy = findFile(app, conflictPath);
  if (!note || !copy) {
    // One of them was renamed or deleted since; open what is left.
    const left = note ?? copy;
    if (left) await app.workspace.getLeaf('tab').openFile(left);
    return false;
  }
  const workspace = app.workspace;
  // The tab that already shows the note is reused; otherwise a new one, so nothing on screen is replaced.
  let noteLeaf: O.WorkspaceLeaf | null = null;
  workspace.iterateRootLeaves((leaf) => {
    const file = (leaf.view as { file?: O.TFile | null } | undefined)?.file;
    if (!noteLeaf && file === note) noteLeaf = leaf;
  });
  const first: O.WorkspaceLeaf = noteLeaf ?? workspace.getLeaf('tab');
  if (!noteLeaf) await first.openFile(note);
  const second = Platform.canSplit ? workspace.createLeafBySplit(first, 'vertical') : workspace.getLeaf('tab');
  await second.openFile(copy);
  workspace.setActiveLeaf(second, { focus: true });
  return true;
}

/** The notice for a new conflict copy, with "Open both". */
export function showConflictNotice(app: AppInternal, info: { path: string; conflictPath: string }): Notice {
  const notice = new Notice(t('conflict.notice', { name: baseName(info.path), copy: baseName(info.conflictPath) }), NOTICE_MS);
  notice.addButton(t('conflict.open-both'), () => {
    void openBoth(app, info.path, info.conflictPath).catch((error: unknown) => console.error(error));
  });
  notice.containerEl.addClass('mod-sync-conflict');
  return notice;
}

/** The notice for a change the server refused, with a way to the list where it can be retried or discarded. */
export function showWriteFailedNotice(info: { path: string; code: string }, openPanel: () => void): Notice {
  const notice = new Notice(t('failed.notice', { name: baseName(info.path), reason: info.code }), NOTICE_MS);
  notice.addButton(t('failed.details'), openPanel);
  notice.containerEl.addClass('mod-sync-failed');
  return notice;
}
