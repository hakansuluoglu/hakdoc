// `app.fileManager`: the operations on files that involve more than the file itself — a rename that
// keeps links pointing at the file, deletion according to the user's settings, link text in the
// user's preferred style, new-note placement, frontmatter edits (vault-format §2.6-2.9, §3.5).
import type * as O from 'obsidian';
// Relative on purpose: the integration tests run this module under Node, without the `@shared` alias.
import { getFrontMatterInfo } from '../../../../shared/markdown/frontmatter.ts';
import { encodeLinkUrl, getLinkpath } from '../../../../shared/markdown/links.ts';
import { extractMetadata } from '../../../../shared/markdown/metadata.ts';
import { planLinkRewrites, rewriteLinksForRename } from '../../../../shared/markdown/rename.ts';
import type { RenameContext } from '../../../../shared/markdown/rename.ts';
import { LinkResolver, fileToLinktext } from '../../../../shared/markdown/resolver.ts';
import type { LinkFormat } from '../../../../shared/markdown/resolver.ts';
import { parseYaml, stringifyYaml } from '../../../../shared/markdown/yaml.ts';
import { normalizePath } from '../base/util';
import type { AppInternal } from '../internal';
import { TFile, TFolder } from './files';
import type * as I from './internal';
import { ROOT_PATH, checkPath, fileName, joinPath, parentPath } from './paths';
import type { Choice, ChoiceSpec } from './prompts';
import { plural, t } from './strings';

/** What the user answered when asked whether links should follow a rename. */
export type LinkUpdateChoice = 'always' | 'once' | 'never';

/** Extensions that are notes rather than attachments (vault-format §2.2). */
const NOTE_EXTENSIONS = new Set(['md', 'canvas', 'base']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function references(cache: O.CachedMetadata): O.Reference[] {
  return [...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.frontmatterLinks ?? [])];
}

export class FileManager implements O.FileManager, I.FileManagerInternal {
  app: AppInternal;
  /** Renames run one after the other, so two link passes never work on the same notes at once. */
  private renameChain: Promise<void>;
  /** The answer about links given for each batch of `renameFileInBatch`. */
  private batchAnswers: WeakMap<object, Promise<LinkUpdateChoice>>;

  constructor(app: AppInternal) {
    this.app = app;
    this.renameChain = Promise.resolve();
    this.batchAnswers = new WeakMap();
    // An offline edit that ended up as a conflict copy, or that the server will not take, must not
    // pass silently: the note on screen changes back to the server's version at that moment.
    const announce = (info: I.VaultConflictInfo): void => this.announceConflict(info);
    app.vault?.on?.('hakdoc:conflict', announce);
    // Edits left over from an earlier page are sent while the app is still starting; a conflict
    // among them happened before anybody listened. Report those once there is a screen to show it on.
    const earlier = [...(app.vault?.recentConflicts ?? [])];
    if (earlier.length > 0) {
      const report = (): void => earlier.forEach(announce);
      const workspace = app.workspace as { onLayoutReady?: (callback: () => void) => void } | undefined;
      if (typeof workspace?.onLayoutReady === 'function') workspace.onLayoutReady(report);
      else setTimeout(report, 0);
    }
    app.vault?.on?.('hakdoc:write-failed', (info: { path: string; code: string; message: string }) => this.announceWriteFailed(info));
  }

  /**
   * Tells the user that an offline edit became a conflict copy. Looked up on the instance at the
   * moment it happens, so the app shell can replace it with a notice that offers to open both files.
   */
  announceConflict(info: I.VaultConflictInfo): void {
    this.notify(t('sync.conflict', { name: fileName(info.path), copy: fileName(info.conflictPath) }));
  }

  /** Tells the user that the server refused a queued write for good; replaceable like `announceConflict`. */
  announceWriteFailed(info: { path: string; code: string; message: string }): void {
    this.notify(t('sync.failed', { name: fileName(info.path), reason: info.code }));
  }

  // -------------------------------------------------------------------------------------------
  // New files
  // -------------------------------------------------------------------------------------------

  getNewFileParent(sourcePath: string, _newFilePath?: string): O.TFolder {
    const vault = this.app.vault;
    const root = vault.getRoot();
    const location = vault.getConfig('newFileLocation');
    if (location === 'current') {
      const folder = vault.getAbstractFileByPath(parentPath(normalizePath(sourcePath || ROOT_PATH)));
      return folder instanceof TFolder ? folder : root;
    }
    if (location === 'folder') {
      const folder = vault.getAbstractFileByPath(normalizePath(String(vault.getConfig('newFileFolderPath') ?? ROOT_PATH)));
      return folder instanceof TFolder ? folder : root;
    }
    return root;
  }

  createNewNote(options?: O.NewNoteOptions): Promise<O.TFile> {
    const parent = options?.parent ?? this.getNewFileParent(options?.sourcePath ?? '');
    return this.createNewMarkdownFile(parent, options?.name);
  }

  createNewMarkdownFile(folder: O.TFolder, filename?: string, content?: string): Promise<O.TFile> {
    return this.createNewFile(folder, filename, 'md', content);
  }

  /** Creates `<folder>/<name>.<extension>`, with a counter appended when the name is taken; missing folders in `name` are created. */
  async createNewFile(folder: O.TFolder | null | undefined, filename: string | undefined, extension: string, content: string = ''): Promise<O.TFile> {
    const vault = this.app.vault;
    let name = (filename ?? '').trim() || t('untitled');
    // A name that already carries the extension must not get it twice.
    if (extension && name.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) name = name.slice(0, -(extension.length + 1));
    const base = normalizePath(joinPath(folder?.path ?? ROOT_PATH, name));
    const parent = parentPath(base);
    if (parent !== ROOT_PATH && !vault.getAbstractFileByPath(parent)) {
      try {
        await vault.createFolder(parent);
      } catch (error) {
        if (!vault.getAbstractFileByPath(parent)) throw error;
      }
    }
    return vault.create(vault.getAvailablePath(base, extension), content);
  }

  async getAvailablePathForAttachment(filename: string, sourcePath?: string): Promise<string> {
    const vault = this.app.vault;
    const dot = filename.lastIndexOf('.');
    const base = dot > 0 ? filename.slice(0, dot) : filename;
    const extension = dot > 0 ? filename.slice(dot + 1) : '';
    let source = sourcePath ? vault.getFileByPath(normalizePath(sourcePath)) : null;
    if (!source) source = this.activeFile();
    return vault.getAvailablePathForAttachments(base, extension, source);
  }

  // -------------------------------------------------------------------------------------------
  // Links
  // -------------------------------------------------------------------------------------------

  generateMarkdownLink(file: O.TFile, sourcePath: string, subpath?: string, alias?: string): string {
    const useMarkdownLinks = this.app.vault.getConfig('useMarkdownLinks') === true;
    let text = this.linktext(file, sourcePath, !useMarkdownLinks) + (subpath ?? '');
    // A link inside the same note is just the subpath.
    if (file.path === sourcePath && subpath) text = subpath;
    let label = alias ?? '';
    if (!useMarkdownLinks) {
      if (label !== '' && label.toLowerCase() === text.toLowerCase()) {
        // The alias only changes the spelling: write it as the target.
        text = label;
        label = '';
      }
      return label === '' ? `[[${text}]]` : `[[${text}|${label}]]`;
    }
    if (label === '' && file.extension === 'md') label = file.basename;
    return `[${label}](${encodeLinkUrl(text)})`;
  }

  renameFile(file: O.TAbstractFile, newPath: string): Promise<void> {
    return this.queueRename(file, newPath, null);
  }

  /**
   * `renameFile` as one of several renames asked for together (a move of many items). Whether links
   * should follow is asked once per `batch`, any object passed to every rename of the batch: the
   * first answer stands for the rest. Renames outside the batch are asked about on their own.
   */
  renameFileInBatch(file: O.TAbstractFile, newPath: string, batch: object): Promise<void> {
    return this.queueRename(file, newPath, batch);
  }

  // -------------------------------------------------------------------------------------------
  // Deletion
  // -------------------------------------------------------------------------------------------

  async trashFile(file: O.TAbstractFile): Promise<boolean> {
    const vault = this.app.vault;
    if (file === vault.getRoot() || file.path === ROOT_PATH) return false;
    const option = vault.getConfig('trashOption');
    if (option === 'none') await vault.delete(file, true);
    // `system` asks for the operating-system bin, which a server does not have; the vault falls back to `.trash/`.
    else await vault.trash(file, option !== 'local');
    return true;
  }

  async promptForDeletion(file: O.TAbstractFile): Promise<boolean> {
    const vault = this.app.vault;
    if (file === vault.getRoot() || file.path === ROOT_PATH) return false;
    if (vault.getConfig('promptDelete') !== false && !(await this.confirmDeletion(file))) return false;
    // Looked up before the note goes: afterwards the link index no longer knows what it pointed at.
    const attachments = this.attachmentsOnlyLinkedFrom(file);
    try {
      if (!(await this.trashFile(file))) return false;
    } catch (error) {
      this.notify(t('delete.failed', { name: file.name, reason: error instanceof Error ? error.message : String(error) }));
      return false;
    }
    if (attachments.length > 0) await this.offerAttachmentDeletion(file, attachments);
    return true;
  }

  /** The older name of `promptForDeletion`; Calendar calls it. */
  promptForFileDeletion(file: O.TAbstractFile): Promise<unknown> {
    return this.promptForDeletion(file);
  }

  /**
   * Asks for a new name for `file` and renames it, links following as the settings say. Resolves
   * once the dialog is closed, whether or not anything was renamed. Copilot calls it.
   */
  async promptForFileRename(file: O.TAbstractFile): Promise<void> {
    const vault = this.app.vault;
    if (file === vault.getRoot() || file.path === ROOT_PATH) return;
    const extension = file instanceof TFile && file.extension ? `.${file.extension}` : '';
    const current = file instanceof TFile ? file.basename : file.name;
    const folder = parentPath(file.path);
    const target = (name: string): string => joinPath(folder, name.trim() + extension);
    const name = await this.askForName(file, current, (value) => {
      const trimmed = value.trim();
      if (trimmed === '') return t('rename.empty');
      if (trimmed.includes('/')) return t('rename.slash');
      try {
        checkPath(trimmed);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      const existing = vault.getAbstractFileByPath(target(trimmed));
      return existing && existing !== file ? t('rename.exists', { name: trimmed + extension }) : null;
    });
    if (name === null || name.trim() === current) return;
    try {
      await this.renameFile(file, target(name));
    } catch (error) {
      this.notify(t('rename.failed', { name: file.name, reason: error instanceof Error ? error.message : String(error) }));
    }
  }

  /** The rename dialog; replaced in tests. Resolves with the accepted name, or `null` when dismissed. */
  async askForName(file: O.TAbstractFile, current: string, validate: (value: string) => string | null): Promise<string | null> {
    const widgets = await import('../ui/widgets');
    return widgets.prompt(this.app, { title: t(file instanceof TFolder ? 'rename.title.folder' : 'rename.title.file'), value: current, cta: t('rename.confirm'), validate });
  }

  // -------------------------------------------------------------------------------------------
  // Frontmatter
  // -------------------------------------------------------------------------------------------

  async processFrontMatter(file: O.TFile, fn: (frontmatter: any) => void, options?: O.DataWriteOptions): Promise<void> {
    await this.app.vault.process(
      file,
      (text) => {
        const info = getFrontMatterInfo(text);
        const parsed: unknown = info.exists ? parseYaml(info.frontmatter) : null;
        const frontmatter: Record<string, unknown> = isPlainObject(parsed) ? parsed : {};
        const before = JSON.stringify(frontmatter);
        fn(frontmatter);
        // Untouched properties: the note is returned as it is, comments and formatting of the YAML included.
        if (JSON.stringify(frontmatter) === before) return text;
        const body = info.exists ? text.slice(info.contentStart) : text;
        if (Object.keys(frontmatter).length === 0) return body;
        // The block is written in the note's own line-ending style; the body is not touched at all.
        const eol = /^(?:﻿)?---[ \t]*\r\n/.test(text) || (!info.exists && /\r\n/.test(text)) ? '\r\n' : '\n';
        const yaml = stringifyYaml(frontmatter).replace(/\r?\n/g, eol);
        return `---${eol}${yaml}---${eol}${body}`;
      },
      options,
    );
  }

  // -------------------------------------------------------------------------------------------
  // What a test or the shell may replace: the questions asked of the user
  // -------------------------------------------------------------------------------------------

  /** Asks whether `links` links in `files` notes should follow a rename. */
  async confirmLinkUpdate(links: number, files: number): Promise<LinkUpdateChoice> {
    const answer = await this.choose<LinkUpdateChoice>({
      title: t('links.title'),
      message: t('links.message', { links: plural('links', links), files: plural('files', files) }),
      choices: [
        { label: t('links.never'), value: 'never', kind: 'cancel' },
        { label: t('links.once'), value: 'once' },
        { label: t('links.always'), value: 'always', kind: 'cta' },
      ],
    });
    return answer ?? 'never';
  }

  /** Asks whether `file` should really be deleted. */
  async confirmDeletion(file: O.TAbstractFile): Promise<boolean> {
    const isFolder = file instanceof TFolder;
    const permanent = this.app.vault.getConfig('trashOption') === 'none';
    const message = t(permanent ? 'delete.message.permanent' : 'delete.message.trash', { name: file.name }) + (isFolder ? t('delete.message.folder') : '');
    const answer = await this.choose<boolean>({
      title: t(isFolder ? 'delete.title.folder' : 'delete.title.file'),
      message,
      choices: [
        { label: t('delete.cancel'), value: false, kind: 'cancel' },
        { label: t('delete.confirm'), value: true, kind: 'warning' },
      ],
    });
    return answer === true;
  }

  /** Asks whether attachments that only the deleted note linked to should go as well. */
  async confirmAttachmentDeletion(file: O.TAbstractFile, attachments: O.TFile[]): Promise<boolean> {
    const answer = await this.choose<boolean>({
      title: t('attachments.title'),
      message: t('attachments.message', { name: file.name }),
      items: attachments.map((attachment) => attachment.path),
      choices: [
        { label: t('attachments.keep'), value: false, kind: 'cancel' },
        { label: t('attachments.confirm'), value: true, kind: 'warning' },
      ],
    });
    return answer === true;
  }

  /** Shows a short message to the user. */
  notify(message: string): void {
    void import('./prompts').then(
      (prompts) => prompts.notify(message),
      (error: unknown) => console.error('[hakdoc]', message, error),
    );
  }

  // -------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------

  private async choose<T>(spec: ChoiceSpec<T> & { choices: Array<Choice<T>> }): Promise<T | null> {
    const prompts = await import('./prompts');
    return prompts.choose(this.app, spec);
  }

  private activeFile(): O.TFile | null {
    try {
      return this.app.workspace?.getActiveFile?.() ?? null;
    } catch {
      // No workspace yet (or not in this build): there is no active file.
      return null;
    }
  }

  private fileCache(file: O.TFile): O.CachedMetadata | null | undefined {
    try {
      return this.app.metadataCache?.getFileCache?.(file);
    } catch {
      return undefined;
    }
  }

  private linkFormat(): LinkFormat {
    const format = this.app.vault.getConfig('newLinkFormat');
    return format === 'relative' || format === 'absolute' ? format : 'shortest';
  }

  private allFilePaths(): string[] {
    return this.app.vault.getFiles().map((file) => file.path);
  }

  /** `metadataCache.fileToLinktext`, or the same computation over the vault's paths while the cache is not there. */
  private linktext(file: O.TFile, sourcePath: string, omitMdExtension: boolean): string {
    const cache = this.app.metadataCache;
    if (cache && typeof cache.fileToLinktext === 'function') {
      try {
        return cache.fileToLinktext(file, sourcePath, omitMdExtension);
      } catch (error) {
        if ((error as Error | null)?.name !== 'NotImplementedError') throw error;
      }
    }
    return fileToLinktext(new LinkResolver(this.allFilePaths()), file.path, sourcePath, omitMdExtension, this.linkFormat());
  }

  private queueRename(file: O.TAbstractFile, newPath: string, batch: object | null): Promise<void> {
    const run = this.renameChain.then(() => this.renameWithLinks(file, newPath, batch));
    this.renameChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** `confirmLinkUpdate`, asked once per batch; looked up on the instance, which may replace it. */
  private askLinkUpdate(links: number, files: number, batch: object | null): Promise<LinkUpdateChoice> {
    if (!batch) return this.confirmLinkUpdate(links, files);
    let answer = this.batchAnswers.get(batch);
    if (!answer) {
      answer = this.confirmLinkUpdate(links, files);
      this.batchAnswers.set(batch, answer);
    }
    return answer;
  }

  private async renameWithLinks(file: O.TAbstractFile, newPath: string, batch: object | null): Promise<void> {
    const vault = this.app.vault;
    const target = normalizePath(newPath);
    if (target === file.path) return;

    // The picture before the rename: every file path, and which files are about to move.
    const before = new LinkResolver(this.allFilePaths());
    const moving: O.TFile[] = [];
    if (file instanceof TFile) moving.push(file);
    else if (file instanceof TFolder) {
      const stack: O.TAbstractFile[] = [file];
      while (stack.length > 0) {
        const entry = stack.pop()!;
        if (entry instanceof TFile) moving.push(entry);
        else if (entry instanceof TFolder) stack.push(...entry.children);
      }
    }
    const oldPaths = new Map(moving.map((entry) => [entry, entry.path]));

    await vault.rename(file, target);

    const renamed = new Map<string, string>();
    const previousPath = new Map<string, string>();
    for (const [entry, from] of oldPaths) {
      if (entry.path === from) continue;
      renamed.set(from, entry.path);
      previousPath.set(entry.path, from);
    }
    if (renamed.size === 0) return;
    const after = new LinkResolver(this.allFilePaths());
    const newLinkFormat = this.linkFormat();
    const contextFor = (note: O.TFile): RenameContext => ({
      sourcePath: note.path,
      oldSourcePath: previousPath.get(note.path) ?? note.path,
      before,
      after,
      renamed,
      newLinkFormat,
    });

    // First pass: which notes hold a reference that has to change, and how many.
    const affected: O.TFile[] = [];
    let links = 0;
    for (const note of this.notesThatMayRefer(renamed, previousPath)) {
      let count = 0;
      try {
        const text = await vault.cachedRead(note);
        count = planLinkRewrites(text, extractMetadata(text), contextFor(note)).length;
      } catch (error) {
        console.error(`[hakdoc] could not check the links of ${note.path}`, error);
      }
      if (count === 0) continue;
      affected.push(note);
      links += count;
    }
    if (links === 0) return;

    const always = vault.getConfig('alwaysUpdateLinks') === true;
    if (!always) {
      const choice = await this.askLinkUpdate(links, affected.length, batch);
      if (choice === 'never') return;
      if (choice === 'always') vault.setConfig('alwaysUpdateLinks', true);
    }

    // Second pass: rewrite. Each note is re-read and re-planned inside `process`, so an edit made in
    // the meantime is neither lost nor rewritten from an outdated picture of the text.
    const failed: string[] = [];
    let reason = '';
    for (const note of affected) {
      try {
        await vault.process(note, (text) => rewriteLinksForRename(text, extractMetadata(text), contextFor(note)));
      } catch (error) {
        failed.push(note.path);
        reason = error instanceof Error ? error.message : String(error);
      }
    }
    if (failed.length > 0) this.notify(t('rename.failedLinks', { files: plural('files', failed.length), reason }));
    else if (always) this.notify(t('links.updated', { links: plural('links', links), files: plural('files', affected.length) }));
  }

  /**
   * Notes worth reading for a rename. A reference can only change if its target is spelled with the
   * name of a file that moved (candidates are found by file name), or if the note itself moved
   * (relative links and the same-folder preference depend on where the note is). The metadata cache
   * tells us that without reading the note; a note it knows nothing about is read to be sure.
   */
  private notesThatMayRefer(renamed: Map<string, string>, previousPath: Map<string, string>): O.TFile[] {
    const names = new Set<string>();
    for (const [from, to] of renamed) {
      names.add(fileName(from).toLowerCase());
      names.add(fileName(to).toLowerCase());
    }
    const notes: O.TFile[] = [];
    for (const note of this.app.vault.getMarkdownFiles()) {
      const cache = this.fileCache(note);
      if (!cache) {
        notes.push(note);
        continue;
      }
      const refs = references(cache);
      if (refs.length === 0) continue;
      if (previousPath.has(note.path)) {
        notes.push(note);
        continue;
      }
      const mentions = refs.some((ref) => {
        const linkpath = getLinkpath(ref.link);
        const name = linkpath.slice(linkpath.lastIndexOf('/') + 1).toLowerCase();
        return names.has(name) || names.has(`${name}.md`);
      });
      if (mentions) notes.push(note);
    }
    return notes;
  }

  /** Attachments that no note other than `file` links to. */
  private attachmentsOnlyLinkedFrom(file: O.TAbstractFile): O.TFile[] {
    if (!(file instanceof TFile) || file.extension !== 'md') return [];
    let resolved: Record<string, Record<string, number>> | undefined;
    try {
      resolved = this.app.metadataCache?.resolvedLinks;
    } catch {
      resolved = undefined;
    }
    const own = resolved?.[file.path];
    if (!resolved || !own) return [];
    const attachments: O.TFile[] = [];
    for (const destination of Object.keys(own)) {
      const target = this.app.vault.getFileByPath(destination);
      if (!target || NOTE_EXTENSIONS.has(target.extension)) continue;
      const linkedElsewhere = Object.keys(resolved).some((source) => source !== file.path && resolved[source]?.[destination]);
      if (!linkedElsewhere) attachments.push(target);
    }
    return attachments;
  }

  private async offerAttachmentDeletion(file: O.TAbstractFile, attachments: O.TFile[]): Promise<void> {
    const setting = this.app.vault.getConfig('deleteUnlinkedAttachments');
    if (setting === 'never') return;
    if (setting !== 'always' && !(await this.confirmAttachmentDeletion(file, attachments))) return;
    for (const attachment of attachments) {
      try {
        await this.trashFile(attachment);
      } catch (error) {
        this.notify(t('delete.failed', { name: attachment.name, reason: error instanceof Error ? error.message : String(error) }));
      }
    }
  }
}
