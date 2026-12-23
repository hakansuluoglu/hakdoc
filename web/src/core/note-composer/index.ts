// The note composer core plugin: merge a note into another, extract a selection or a heading into
// a note of its own (options: design/compat/vault-format.md §1.7 `note-composer.json`). Links that
// pointed at what moved follow it.
import { ConfirmationModal, debounce, normalizePath, Notice, Plugin, TFile } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { applyLinkEdits, planLinkRewrites, rewriteLinksForRename, type RenameContext } from '@shared/markdown/rename.ts';
import { fileToLinktext, LinkResolver, type LinkFormat } from '@shared/markdown/resolver.ts';
import { templatePath } from '../templates/variables';
import { appendContent, applyComposerTemplate, isUnsafeNoteName, mergeNotes, noteNameFromHeading, replacementFor, tidyContent, UNSAFE_NAME_CHARS, type ReplacementText } from './compose';
import { applyEdits, followEdits, headingSectionAt, isHeadingLine, movedText, type LinkEdit, type MoveContext } from './links';
import { TargetPicker, type TargetChoice } from './picker';
import { NoteComposerSettingTab } from './settings';
import { t } from './strings';

export interface NoteComposerOptions {
  askBeforeMerging?: boolean;
  replacementText?: ReplacementText;
  template?: string;
}

type ExtractMode = 'selection' | 'heading';

interface ExtractRange {
  from: number;
  to: number;
  /** Start of the content when the range opens with the heading that names the new note. */
  contentFrom: number;
  /** The heading text, for `mode: 'heading'`. */
  heading: string | null;
}

interface SavableView extends O.View {
  file?: O.TFile | null;
  dirty?: boolean;
  save?: () => Promise<void>;
}

/** What shows the editor an extraction starts from: the tab may move on to another note meanwhile. */
interface EditorHost {
  readonly file?: O.TFile | null;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The line and column of `offset` in `text`. */
function positionAt(text: string, offset: number): O.EditorPosition {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf('\n') + 1;
  let line = 0;
  for (let index = before.indexOf('\n'); index !== -1; index = before.indexOf('\n', index + 1)) line += 1;
  return { line, ch: offset - lineStart };
}

export class NoteComposerPlugin extends Plugin {
  declare options: NoteComposerOptions;
  requestSaveOptions = debounce(() => void this.saveData(this.options), 400, true);

  async onload(): Promise<void> {
    this.addCommand({
      id: 'merge-file',
      name: t('command.merge'),
      icon: 'lucide-git-merge',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return false;
        if (!checking) this.chooseMergeTarget(file);
        return true;
      },
    });
    this.addCommand({
      id: 'split-file',
      name: t('command.extractSelection'),
      icon: 'lucide-scissors',
      editorCheckCallback: (checking, editor, info) => {
        if (!info.file || !editor.somethingSelected()) return false;
        if (!checking) this.startExtract(editor, info, info.file, 'selection');
        return true;
      },
    });
    this.addCommand({
      id: 'extract-heading',
      name: t('command.extractHeading'),
      icon: 'lucide-heading',
      editorCheckCallback: (checking, editor, info) => {
        if (!info.file || !this.rangeFor(editor, 'heading')) return false;
        if (!checking) this.startExtract(editor, info, info.file, 'heading');
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file, source, leaf) => {
        if (!(file instanceof TFile) || file.extension !== 'md') return;
        menu.addItem((item) => item.setSection('action').setTitle(t('menu.merge')).setIcon('lucide-git-merge').onClick(() => this.chooseMergeTarget(file)));
        // The editor's own menu needs a right click; a tab's "More options" offers the same on touch.
        const view = leaf?.view as (O.View & { editor?: O.Editor; file?: O.TFile | null; getMode?: () => string }) | undefined;
        if (source === 'more-options' && view?.editor && view.file === file && view.getMode?.() === 'source') this.addExtractItems(menu, view.editor, view, file);
      }),
    );
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor, info) => {
        if (info.file) this.addExtractItems(menu, editor, info, info.file);
      }),
    );
    this.addSettingTab(new NoteComposerSettingTab(this.app, this));
  }

  onunload(): void {
    this.requestSaveOptions.run();
  }

  setOption<K extends keyof NoteComposerOptions>(key: K, value: NoteComposerOptions[K] | ''): void {
    if (value === '' || value === undefined) delete this.options[key];
    else this.options[key] = value as NoteComposerOptions[K];
    this.requestSaveOptions();
  }

  /** "Extract current selection..." while text is selected, "Extract this heading..." while the caret is on a heading line. */
  private addExtractItems(menu: O.Menu, editor: O.Editor, host: EditorHost, file: O.TFile): void {
    if (editor.somethingSelected()) {
      menu.addItem((item) => item.setSection('action').setTitle(t('menu.extractSelection')).setIcon('lucide-scissors').onClick(() => this.startExtract(editor, host, file, 'selection')));
    }
    const text = editor.getValue();
    if (isHeadingLine(text, extractMetadata(text), editor.posToOffset(editor.getCursor('head')))) {
      menu.addItem((item) => item.setSection('action').setTitle(t('menu.extractHeading')).setIcon('lucide-heading').onClick(() => this.startExtract(editor, host, file, 'heading')));
    }
  }

  // --- Merge --------------------------------------------------------------------------------------

  /** Asks which note `source` is merged into, then merges. */
  chooseMergeTarget(source: O.TFile): void {
    new TargetPicker(this.app, {
      exclude: source,
      allowCreate: false,
      placeholder: t('picker.merge.placeholder'),
      chooseHint: t('picker.merge'),
      onChoose: (choice) => {
        if (choice.kind !== 'file') return;
        if (this.options.askBeforeMerging === false) void this.mergeFile(source, choice.file);
        else this.confirmMerge(source, choice.file);
      },
    }).open();
  }

  private confirmMerge(source: O.TFile, target: O.TFile): void {
    const modal = new ConfirmationModal(this.app);
    let dontAsk = false;
    modal.setTitle(t('confirm.title'));
    modal.setContent(t('confirm.message', { source: source.basename, target: target.basename }));
    modal.addCheckbox(t('confirm.dontAsk'), (value) => {
      dontAsk = value;
    });
    modal.addCancelButton(t('confirm.cancel'));
    modal.addButton((button) =>
      button
        .setButtonText(t('confirm.merge'))
        .setWarning()
        .onClick(() => {
          if (dontAsk) this.setOption('askBeforeMerging', false);
          void this.mergeFile(source, target);
        }),
    );
    modal.open();
  }

  /**
   * Adds `source` to the end of `target`, points every link to `source` at `target`, and deletes
   * `source` the way the vault deletes files (trash settings apply).
   */
  async mergeFile(source: O.TFile, target: O.TFile): Promise<void> {
    if (source === target) return;
    const vault = this.app.vault;
    try {
      await this.saveViewsOf(source, target);
      const sourceText = await vault.read(source);
      const paths = vault.getFiles().map((file) => file.path);
      const before = new LinkResolver(paths);
      const after = new LinkResolver(paths.filter((path) => path !== source.path));
      const renamed = new Map([[source.path, target.path]]);
      const newLinkFormat = this.linkFormat();
      const contextFor = (notePath: string, oldPath: string = notePath): RenameContext => ({ sourcePath: notePath, oldSourcePath: oldPath, before, after, renamed, newLinkFormat });
      // Links to the merged note, from anywhere, are found before anything changes.
      const referring = [...asInternal(this.app).metadataCache.getBacklinksForFile(source).data.keys()].filter((path) => path !== source.path && path !== target.path);

      // The source's text as it reads from the target's place in the vault.
      const moved = rewriteLinksForRename(sourceText, extractMetadata(sourceText), contextFor(target.path, source.path));
      await vault.process(target, (text) => mergeNotes(rewriteLinksForRename(text, extractMetadata(text), contextFor(target.path)), moved));

      let links = 0;
      for (const path of referring) {
        const note = vault.getAbstractFileByPath(path);
        if (!(note instanceof TFile) || note.extension !== 'md') continue;
        await vault.process(note, (text) => {
          const edits = planLinkRewrites(text, extractMetadata(text), contextFor(note.path));
          links += edits.length;
          return edits.length === 0 ? text : applyLinkEdits(text, edits);
        });
      }

      // Every tab that showed the merged note shows the note it became part of.
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
        if ((leaf.view as SavableView).file === source) await leaf.openFile(target, { active: leaf === this.app.workspace.getMostRecentLeaf() });
      }
      await this.app.fileManager.trashFile(source);
      new Notice(t('notice.merged', { source: source.basename, target: target.basename }) + this.linkCount(links));
    } catch (error) {
      console.error(error);
      new Notice(t('notice.failed', { reason: reasonOf(error) }));
    }
  }

  // --- Extract ------------------------------------------------------------------------------------

  /** The range an extraction would take, or `null` when there is nothing to take. */
  private rangeFor(editor: O.Editor, mode: ExtractMode): ExtractRange | null {
    if (mode === 'selection') {
      const from = editor.posToOffset(editor.getCursor('from'));
      const to = editor.posToOffset(editor.getCursor('to'));
      return to > from ? { from, to, contentFrom: from, heading: null } : null;
    }
    const text = editor.getValue();
    const section = headingSectionAt(text, extractMetadata(text), editor.posToOffset(editor.getCursor('head')));
    return section ? { from: section.from, to: section.to, contentFrom: section.contentFrom, heading: section.heading } : null;
  }

  private startExtract(editor: O.Editor, host: EditorHost, source: O.TFile, mode: ExtractMode): void {
    const range = this.rangeFor(editor, mode);
    if (!range) {
      new Notice(t(mode === 'selection' ? 'notice.noSelection' : 'notice.noHeading'));
      return;
    }
    const snapshot = editor.getValue();
    new TargetPicker(this.app, {
      exclude: source,
      allowCreate: true,
      placeholder: t('picker.extract.placeholder'),
      initialQuery: range.heading === null ? undefined : noteNameFromHeading(range.heading),
      chooseHint: t('picker.extract'),
      onChoose: (choice) => void this.extract(editor, host, source, range, snapshot, choice),
    }).open();
  }

  private async extract(editor: O.Editor, host: EditorHost, source: O.TFile, range: ExtractRange, snapshot: string, choice: TargetChoice): Promise<void> {
    const vault = asInternal(this.app).vault;
    const text = editor.getValue();
    if (text !== snapshot || host.file !== source) {
      new Notice(t('notice.changed'));
      return;
    }
    try {
      // Where the text goes: an existing note, or a new one next to where new notes are created.
      let existing: O.TFile | null = choice.kind === 'file' ? choice.file : null;
      let targetPath = existing?.path ?? '';
      if (choice.kind === 'create') {
        const name = choice.name.replace(/\.md$/i, '').trim();
        if (isUnsafeNoteName(name)) {
          new Notice(t('notice.unsafeName', { name: choice.name, chars: UNSAFE_NAME_CHARS }));
          return;
        }
        const parent = this.app.fileManager.getNewFileParent(source.path);
        targetPath = normalizePath(name.includes('/') ? `${name}.md` : `${parent.isRoot() ? '' : `${parent.path}/`}${name}.md`);
        try {
          if (name === '' || name.split('/').some((part) => part.trim() === '')) throw new Error('empty');
          vault.checkPath(targetPath);
        } catch {
          new Notice(t('notice.badName', { name: choice.name }));
          return;
        }
        const taken = vault.getAbstractFileByPathInsensitive(targetPath);
        if (taken instanceof TFile && taken !== source) {
          existing = taken;
          targetPath = taken.path;
        } else if (taken) {
          new Notice(t('notice.badName', { name: choice.name }));
          return;
        }
      }

      const before = new LinkResolver(this.app.vault.getFiles().map((file) => file.path));
      const after = before.clone();
      after.add(targetPath);
      const format = this.linkFormat();
      // A heading that names a new note becomes its title and does not move along as a line.
      const titled = range.heading !== null && !existing;
      const context: MoveContext = {
        text,
        cache: extractMetadata(text),
        from: range.from,
        to: range.to,
        contentFrom: titled ? range.contentFrom : range.from,
        sourcePath: source.path,
        targetPath,
        pointsToSource: (linkpath, fromPath) => after.resolve(linkpath, fromPath) === source.path,
        linktext: (toPath, fromPath, wikilink) => fileToLinktext(after, toPath, fromPath, wikilink, format),
      };
      // Same-note links first, then links whose path only worked from the source's folder.
      let content = movedText(context);
      content = rewriteLinksForRename(content, extractMetadata(content), { sourcePath: targetPath, oldSourcePath: source.path, before, after, renamed: new Map(), newLinkFormat: format });
      if (range.heading !== null) content = tidyContent(content);

      let target: O.TFile;
      // What was written to the target, so it can be taken back when the source cannot follow.
      let appended: { before: string; after: string } | null = null;
      if (existing) {
        target = existing;
        await this.saveViewsOf(existing);
        await vault.process(existing, (current) => {
          const next = appendContent(current, content.endsWith('\n') ? content : `${content}\n`);
          appended = { before: current, after: next };
          return next;
        });
      } else {
        const title = targetPath.slice(targetPath.lastIndexOf('/') + 1, -'.md'.length);
        const template = await this.readTemplate();
        const body = template === null ? content : applyComposerTemplate(template, { content, fromTitle: source.basename, newTitle: title });
        const folder = targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : '';
        if (folder !== '' && !vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
        target = await vault.create(targetPath, body);
      }

      // The source note: the range gives way to the link, and links to what moved follow it, in one step.
      const kind = this.options.replacementText ?? 'link';
      const link = this.app.fileManager.generateMarkdownLink(target, source.path);
      const replacement = replacementFor(kind, link, text.slice(range.from, range.to), range.heading !== null);
      const edits: LinkEdit[] = [{ start: range.from, end: range.to, text: replacement }, ...followEdits(context, source.path, text, context.cache)];
      const afterText = applyEdits(text, edits);
      // The caret ends up right behind the link, not behind the blank lines that follow it.
      const caret = range.from + replacement.trimEnd().length + edits.filter((edit) => edit.end <= range.from).reduce((sum, edit) => sum + edit.text.length - (edit.end - edit.start), 0);
      // The offsets belong to `text`. While the target was written the user may have typed, a remote
      // change may have reloaded the note, or the tab may show another note now: then the source is
      // left alone. Nothing may await between this check and the transaction.
      if (host.file !== source || editor.getValue() !== text) {
        const undone = await this.takeBack(target, appended);
        new Notice(undone ? t('notice.changed') : t('notice.changedCopied', { target: target.basename }));
        return;
      }
      editor.transaction({
        changes: edits.map((edit) => ({ from: editor.offsetToPos(edit.start), to: editor.offsetToPos(edit.end), text: edit.text })),
        selection: { from: positionAt(afterText, caret) },
      });

      // Other notes that linked to a heading or block that moved.
      let links = edits.length - 1;
      const backlinks = asInternal(this.app).metadataCache.getBacklinksForFile(source).data;
      for (const [path, references] of backlinks) {
        if (path === source.path || !references.some((reference) => reference.link.includes('#'))) continue;
        const note = vault.getAbstractFileByPath(path);
        if (!(note instanceof TFile) || note.extension !== 'md') continue;
        await vault.process(note, (current) => {
          const noteEdits = followEdits(context, note.path, current, extractMetadata(current));
          links += noteEdits.length;
          return noteEdits.length === 0 ? current : applyEdits(current, noteEdits);
        });
      }
      new Notice(t('notice.extracted', { target: target.basename }) + this.linkCount(links));
    } catch (error) {
      console.error(error);
      new Notice(t('notice.failed', { reason: reasonOf(error) }));
    }
  }

  // --- Internals ---------------------------------------------------------------------------------

  private linkCount(count: number): string {
    if (count === 0) return '';
    return count === 1 ? t('notice.links.one') : t('notice.links.other', { count });
  }

  private linkFormat(): LinkFormat {
    const format = asInternal(this.app).vault.getConfig('newLinkFormat');
    return format === 'relative' || format === 'absolute' ? format : 'shortest';
  }

  /** The composer template's text, or `null` when none is set or it cannot be read (after a notice). */
  private async readTemplate(): Promise<string | null> {
    const path = templatePath(this.options.template);
    if (path === '') return null;
    const file = asInternal(this.app).vault.getAbstractFileByPathInsensitive(path);
    if (!(file instanceof TFile)) {
      new Notice(t('notice.templateMissing', { path }));
      return null;
    }
    return this.app.vault.cachedRead(file);
  }

  /**
   * Undoes the write of an extraction whose source could not follow: a note it created goes to the
   * trash, text it appended comes out again unless the note changed after that. `false` when the
   * target still holds the copy.
   */
  private async takeBack(target: O.TFile, appended: { before: string; after: string } | null): Promise<boolean> {
    try {
      if (!appended) {
        await this.app.fileManager.trashFile(target);
        return true;
      }
      const { before, after } = appended;
      return (await this.app.vault.process(target, (current) => (current === after ? before : current))) === before;
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  /** Writes pending edits of open tabs of these notes, so what is read from the vault is what the user sees. */
  private async saveViewsOf(...files: O.TFile[]): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view as SavableView;
      if (view.file && files.includes(view.file) && view.dirty && typeof view.save === 'function') await view.save();
    }
  }
}

const definition: InternalPluginDefinition = {
  id: 'note-composer',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app, manifest) => new NoteComposerPlugin(app, manifest),
};
export default definition;
