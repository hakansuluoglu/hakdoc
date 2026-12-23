// `app.foldManager`: fold state per file, kept on this device (design/compat/editor.md §4.5).
import type * as O from 'obsidian';
import type { AppInternal } from '../internal';
import type * as I from './internal';

function isFoldInfo(value: unknown): value is I.FoldInfo {
  if (!value || typeof value != 'object') return false;
  const info = value as { folds?: unknown; lines?: unknown };
  if (!Array.isArray(info.folds) || typeof info.lines != 'number') return false;
  return info.folds.every((fold) => !!fold && typeof fold == 'object' && typeof (fold as { from?: unknown }).from == 'number' && typeof (fold as { to?: unknown }).to == 'number');
}

export class FoldManager implements I.FoldManager {
  app: AppInternal;

  constructor(app: AppInternal) {
    this.app = app;
  }

  /** `<appId>-note-fold-<path>`: the observed key, so the id is read at call time. */
  private key(path: string): string {
    return `${this.app.appId}-note-fold-${path}`;
  }

  load(file: O.TFile): I.FoldInfo | null {
    return this.loadPath(file.path);
  }

  save(file: O.TFile, foldInfo: I.FoldInfo | null): void {
    this.savePath(file.path, foldInfo);
  }

  loadPath(path: string): I.FoldInfo | null {
    try {
      const raw = window.localStorage.getItem(this.key(path));
      if (raw == null) return null;
      const parsed: unknown = JSON.parse(raw);
      return isFoldInfo(parsed) ? parsed : null;
    } catch {
      // Unreadable JSON or storage that refuses access: there is simply no fold state.
      return null;
    }
  }

  savePath(path: string, foldInfo: I.FoldInfo | null): void {
    try {
      // An info without folds is stored as "nothing".
      if (!foldInfo || !Array.isArray(foldInfo.folds) || foldInfo.folds.length == 0) {
        window.localStorage.removeItem(this.key(path));
        return;
      }
      const folds = foldInfo.folds.map((fold) => ({ from: fold.from, to: fold.to }));
      window.localStorage.setItem(this.key(path), JSON.stringify({ folds, lines: foldInfo.lines }));
    } catch {
      // Quota exceeded or storage disabled: losing fold state is harmless.
    }
  }
}
