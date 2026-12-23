// Built-in suggest for `[[` and `![[`: files of the vault and their aliases.
import type * as O from 'obsidian';
import { prepareFuzzySearch } from '../../base/search';
import { getEditorConfig } from '../config';
import { EditorSuggest } from '../editor-suggest';
import { completeWikilink, openWikilink, renderRow, textAfter, textBefore } from './shared';

const strings = {
  typeHash: 'Type #',
  toLinkHeading: 'to link heading',
  typeCaret: 'Type ^',
  toLinkBlock: 'to link blocks',
  typePipe: 'Type |',
  toChangeText: 'to change display text',
  alias: 'Alias',
};

export interface LinkSuggestion {
  type: 'file' | 'alias';
  file: O.TFile;
  /** The alias that matched, for `type: 'alias'`. */
  alias?: string;
  score: number;
  /** Matched ranges of the row title. */
  matches: O.SearchMatches | null;
}

function withoutMarkdownExtension(path: string): string {
  return /\.md$/i.test(path) ? path.slice(0, -3) : path;
}

function displayName(file: O.TFile): string {
  return file.extension == 'md' ? file.basename : file.name;
}

function folderOf(file: O.TFile): string {
  const slash = file.path.lastIndexOf('/');
  return slash > 0 ? file.path.slice(0, slash) : '';
}

function aliasesOf(cache: O.CachedMetadata | null): string[] {
  const raw = cache?.frontmatter?.aliases ?? cache?.frontmatter?.alias;
  const list = Array.isArray(raw) ? raw : typeof raw == 'string' ? raw.split(',') : [];
  return list.map((alias: unknown) => String(alias ?? '').trim()).filter((alias: string) => alias != '');
}

export class LinkSuggest extends EditorSuggest<LinkSuggestion> {
  constructor(app: O.App) {
    super(app);
    this.setInstructions([
      { command: strings.typeHash, purpose: strings.toLinkHeading },
      { command: strings.typeCaret, purpose: strings.toLinkBlock },
      { command: strings.typePipe, purpose: strings.toChangeText },
    ]);
  }

  onTrigger(cursor: O.EditorPosition, editor: O.Editor, _file?: O.TFile | null): O.EditorSuggestTriggerInfo | null {
    const before = textBefore(editor, cursor);
    const start = openWikilink(before);
    if (start < 0) return null;
    const query = before.slice(start);
    // Sub-paths belong to the next suggest; after a pipe the user writes free display text.
    if (/[#^|]/.test(query)) return null;
    return { start: { line: cursor.line, ch: start }, end: cursor, query };
  }

  getSuggestions(context: O.EditorSuggestContext): LinkSuggestion[] {
    const { app } = this;
    const files = app.vault.getFiles();
    const query = context.query.trim();
    const out: LinkSuggestion[] = [];
    if (!query) {
      // Nothing typed yet: the most recently changed files.
      for (const file of files) out.push({ type: 'file', file, score: file.stat?.mtime ?? 0, matches: null });
      out.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
      return out;
    }
    const fuzzy = prepareFuzzySearch(query);
    for (const file of files) {
      const name = fuzzy(displayName(file));
      // A match in the name counts for more than one that needs the folder path.
      const path = name ? null : fuzzy(withoutMarkdownExtension(file.path));
      if (name) out.push({ type: 'file', file, score: name.score + 1, matches: name.matches });
      else if (path) out.push({ type: 'file', file, score: path.score, matches: null });
      if (file.extension != 'md') continue;
      for (const alias of aliasesOf(app.metadataCache.getFileCache(file))) {
        const match = fuzzy(alias);
        if (match) out.push({ type: 'alias', file, alias, score: match.score, matches: match.matches });
      }
    }
    out.sort((a, b) => b.score - a.score || a.file.path.length - b.file.path.length || a.file.path.localeCompare(b.file.path));
    return out;
  }

  renderSuggestion(value: LinkSuggestion, el: HTMLElement): void {
    if (value.type == 'alias') {
      renderRow(el, {
        title: value.alias ?? '',
        matches: value.matches,
        note: withoutMarkdownExtension(value.file.path),
        flair: '↪',
        flairLabel: strings.alias,
      });
    } else {
      renderRow(el, { title: displayName(value.file), matches: value.matches, note: folderOf(value.file) });
    }
  }

  /** The text that links to a file from the note being edited. */
  private linktext(file: O.TFile, sourcePath: string): string {
    const cache = this.app.metadataCache as unknown as { fileToLinktext?(file: O.TFile, sourcePath: string, omitMdExtension?: boolean): string };
    if (typeof cache.fileToLinktext == 'function') return cache.fileToLinktext(file, sourcePath, true);
    return displayName(file);
  }

  selectSuggestion(value: LinkSuggestion, _evt: MouseEvent | KeyboardEvent): void {
    const { context } = this;
    if (!context) return;
    const { editor } = context;
    const sourcePath = context.file?.path ?? '';
    if (getEditorConfig(this.app, 'useMarkdownLinks')) {
      // A Markdown link replaces the whole `[[…`, the `!` of an embed and the closing brackets included.
      const line = editor.getLine(context.start.line);
      let link = this.app.fileManager.generateMarkdownLink(value.file, sourcePath, '', value.alias);
      let from = context.start.ch - 2;
      if (line.charAt(from - 1) == '!') {
        if (link.startsWith('!')) from--;
      } else if (link.startsWith('!')) {
        link = link.slice(1);
      }
      const to = context.end.ch + (textAfter(editor, context.end).startsWith(']]') ? 2 : 0);
      editor.transaction({
        changes: [{ from: { line: context.start.line, ch: from }, to: { line: context.end.line, ch: to }, text: link }],
        selection: { from: { line: context.start.line, ch: from + link.length } },
      });
    } else {
      const target = this.linktext(value.file, sourcePath);
      const text = value.type == 'alias' && value.alias ? `${target}|${value.alias}` : target;
      completeWikilink(editor, context.start, context.end, text);
    }
    this.close();
  }
}
