// What can be done to files, independent of where it was asked for (the tree, a menu, a command).
// Renames and moves go through the file manager (`renameFile`, `renameFileInBatch`), so links follow.
import { Notice, TFile, TFolder, normalizePath } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { confirm } from '@obsidian/ui/widgets';
import type * as O from 'obsidian';
import type { App } from 'obsidian';
import { topLevelOnly } from './layout';
import { breaksLinks, cleanName, FORBIDDEN_CHARS, nameProblem } from './names';
import { t } from './strings';

const ROOT = '/';
/** The largest body the server takes for one file (`express.raw` limit in server/http/fs-routes.ts). */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

function join(folder: string, name: string): string {
  return folder === ROOT || folder === '' ? name : `${folder}/${name}`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A file dropped from the desktop, with the folders it sat in below the dropped folder. */
export interface UploadEntry {
  /** Path below the drop target, e.g. `Photos/2026/a.png`. */
  relativePath: string;
  file: File;
}

export class FileActions {
  app: App;

  constructor(app: App) {
    this.app = app;
  }

  /** The folder a new item goes into when it was asked for next to `near` (a row of the tree). */
  folderFor(near: O.TAbstractFile | null | undefined): O.TFolder {
    if (near instanceof TFolder) return near;
    if (near?.parent) return near.parent;
    const active = this.app.workspace.getActiveFile();
    return this.app.fileManager.getNewFileParent(active?.path ?? '');
  }

  async createNote(folder: O.TFolder): Promise<O.TFile | null> {
    try {
      return await asInternal(this.app).fileManager.createNewMarkdownFile(folder);
    } catch (error) {
      new Notice(t('notice.create-failed', { name: 'Untitled', reason: reasonOf(error) }));
      return null;
    }
  }

  async createFolder(parent: O.TFolder): Promise<O.TFolder | null> {
    const vault = asInternal(this.app).vault;
    const path = vault.getAvailablePath(join(parent.path, t('untitled.folder')), '');
    try {
      return await vault.createFolder(path);
    } catch (error) {
      new Notice(t('notice.create-failed', { name: t('untitled.folder'), reason: reasonOf(error) }));
      return null;
    }
  }

  /** The part of the name the user edits: a file keeps its extension. */
  editableName(file: O.TAbstractFile): string {
    return file instanceof TFile ? file.basename : file.name;
  }

  /**
   * Renames `file` to what the user typed. Resolves with a sentence for the user when the name
   * cannot be used or the rename failed (the caller keeps the typed text), `null` when it is done.
   */
  async rename(file: O.TAbstractFile, typed: string): Promise<string | null> {
    const vault = asInternal(this.app).vault;
    const extension = file instanceof TFile ? file.extension : '';
    let name = cleanName(typed);
    // Typing the extension that is kept anyway must not double it.
    if (extension && name.toLowerCase().endsWith(`.${extension}`)) name = name.slice(0, -(extension.length + 1)).trimEnd();
    const problem = nameProblem(name, extension);
    if (problem) return problem;
    const newName = extension ? `${name}.${extension}` : name;
    if (newName === file.name) return null;
    const target = normalizePath(join(file.parent?.path ?? ROOT, newName));
    const occupant = vault.getAbstractFileByPathInsensitive(target);
    if (occupant && occupant !== file) return t('name.exists', { name: newName });
    try {
      await this.app.fileManager.renameFile(file, target);
    } catch (error) {
      return t('notice.rename-failed', { name: file.name, reason: reasonOf(error) });
    }
    if (breaksLinks(name)) new Notice(t('name.links'));
    return null;
  }

  /** Deletes after asking (when the setting says so); several items are asked about once. */
  async delete(files: O.TAbstractFile[]): Promise<boolean> {
    const targets = topLevelOnly(files).filter((file) => file.path !== ROOT);
    if (targets.length === 0) return false;
    const app = asInternal(this.app);
    if (targets.length === 1) return app.fileManager.promptForDeletion(targets[0] as O.TAbstractFile);
    if (app.vault.getConfig('promptDelete') !== false) {
      const permanent = app.vault.getConfig('trashOption') === 'none';
      const ok = await confirm(this.app, {
        title: t('delete.title-many', { count: targets.length }),
        message: t(permanent ? 'delete.message-many-permanent' : 'delete.message-many-trash', { count: targets.length }),
        cta: t('delete.confirm'),
        cancel: t('delete.cancel'),
        warning: true,
      });
      if (!ok) return false;
    }
    for (const file of targets) {
      try {
        await app.fileManager.trashFile(file);
      } catch (error) {
        new Notice(t('notice.delete-failed', { name: file.name, reason: reasonOf(error) }));
      }
    }
    return true;
  }

  async duplicate(file: O.TAbstractFile): Promise<O.TAbstractFile | null> {
    const vault = asInternal(this.app).vault;
    const parent = file.parent?.path ?? ROOT;
    const target = file instanceof TFile ? vault.getAvailablePath(join(parent, file.basename), file.extension) : vault.getAvailablePath(join(parent, file.name), '');
    try {
      return await vault.copy(file, target);
    } catch (error) {
      new Notice(t('notice.duplicate-failed', { name: file.name, reason: reasonOf(error) }));
      return null;
    }
  }

  /** Why `files` cannot be moved into `folder`, or `null` when at least one of them would move. */
  moveProblem(files: O.TAbstractFile[], folder: O.TFolder): 'self' | 'nothing' | null {
    let moves = false;
    for (const file of files) {
      if (file instanceof TFolder && (folder === file || folder.path.startsWith(`${file.path}/`))) return 'self';
      if (file.parent !== folder) moves = true;
    }
    return moves ? null : 'nothing';
  }

  /** Moves the items into `folder`. One question about links for the whole batch. */
  async move(files: O.TAbstractFile[], folder: O.TFolder): Promise<void> {
    const targets = topLevelOnly(files).filter((file) => file.parent !== folder && file.path !== ROOT);
    if (targets.length === 0) return;
    if (this.moveProblem(targets, folder) === 'self') {
      new Notice(t('notice.move-into-self'));
      return;
    }
    const app = asInternal(this.app);
    // Within one move the first answer about links stands; other renames meanwhile are not affected.
    const batch = targets.length > 1 ? {} : null;
    for (const file of targets) {
      const target = normalizePath(join(folder.path, file.name));
      if (app.vault.getAbstractFileByPathInsensitive(target)) {
        new Notice(t('notice.move-exists', { name: file.name, folder: folder.path === ROOT ? t('move.root') : folder.name }));
        continue;
      }
      try {
        if (batch) await app.fileManager.renameFileInBatch(file, target, batch);
        else await app.fileManager.renameFile(file, target);
      } catch (error) {
        new Notice(t('notice.move-failed', { name: file.name, reason: reasonOf(error) }));
      }
    }
  }

  /** Writes files dropped from the desktop into `folder`; a taken name gets a number. */
  async upload(entries: UploadEntry[], folder: O.TFolder): Promise<O.TFile[]> {
    if (entries.length === 0) return [];
    const vault = asInternal(this.app).vault;
    const progress = entries.length > 3 ? new Notice(t('notice.uploading', { count: entries.length }), 0) : null;
    const created: O.TFile[] = [];
    try {
      for (const entry of entries) {
        const segments = entry.relativePath.split('/').map(safeSegment).filter((segment) => segment !== '');
        const name = segments.pop() ?? safeSegment(entry.file.name);
        if (!name) continue;
        // Refused before it is read: the whole file would be held in memory only for the server to turn it down.
        if (entry.file.size > MAX_UPLOAD_BYTES) {
          new Notice(t('notice.upload-too-big', { name, limit: `${MAX_UPLOAD_BYTES / (1024 * 1024)} MB` }));
          continue;
        }
        try {
          let parent = folder.path;
          for (const segment of segments) {
            const existing = vault.getAbstractFileByPathInsensitive(join(parent, segment));
            // A folder already there under another case keeps its spelling: parents are looked up by exact case.
            if (existing instanceof TFolder) {
              parent = existing.path;
              continue;
            }
            parent = join(parent, segment);
            if (!existing) await vault.createFolder(parent);
          }
          const dot = name.lastIndexOf('.');
          const base = dot > 0 ? name.slice(0, dot) : name;
          const extension = dot > 0 ? name.slice(dot + 1) : '';
          const path = vault.getAvailablePath(join(parent, base), extension);
          created.push(await vault.createBinary(path, await entry.file.arrayBuffer()));
        } catch (error) {
          new Notice(t('notice.upload-failed', { name, reason: reasonOf(error) }));
        }
      }
    } finally {
      progress?.hide();
    }
    const where = folder.path === ROOT ? t('move.root') : folder.name;
    if (created.length === 1) new Notice(t('notice.uploaded-one', { name: (created[0] as O.TFile).name, folder: where }));
    else if (created.length > 1) new Notice(t('notice.uploaded-many', { count: created.length, folder: where }));
    return created;
  }

  async copyPath(file: O.TAbstractFile): Promise<void> {
    try {
      await navigator.clipboard.writeText(file.path);
      new Notice(t('notice.copied'));
    } catch {
      new Notice(t('notice.copy-failed'));
    }
  }

  /** Hands the file to the browser as a download. */
  download(file: O.TFile): void {
    const link = document.body.createEl('a', { attr: { href: this.app.vault.getResourcePath(file), download: file.name } });
    link.style.display = 'none';
    link.click();
    link.remove();
  }
}

/** A name from another file system made acceptable here: forbidden characters become spaces. */
function safeSegment(name: string): string {
  let safe = cleanName(name);
  for (const char of FORBIDDEN_CHARS) safe = safe.split(char).join(' ');
  safe = safe.replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
  return safe.startsWith('.') ? safe.replace(/^\.+/, '') : safe;
}
