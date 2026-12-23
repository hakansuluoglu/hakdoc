// Built-in suggest for `#tag`: the tags already used in the vault.
import type * as O from 'obsidian';
import { getAllTags } from '../../base/cache-helpers';
import { prepareFuzzySearch } from '../../base/search';
import { EditorSuggest } from '../editor-suggest';
import { TAG_CHAR, inLiteralText, openWikilink, renderRow, textAfter, textBefore } from './shared';

const strings = {
  uses: '{count} notes',
};

const TRIGGER_RE = new RegExp(`(?:^|\\s)#(${TAG_CHAR}*)$`);
const REST_RE = new RegExp(`^${TAG_CHAR}*`);

export interface TagSuggestion {
  /** Tag text without the `#`. */
  tag: string;
  count: number;
  score: number;
  matches: O.SearchMatches | null;
}

export class TagSuggest extends EditorSuggest<TagSuggestion> {
  constructor(app: O.App) {
    super(app);
  }

  onTrigger(cursor: O.EditorPosition, editor: O.Editor, _file?: O.TFile | null): O.EditorSuggestTriggerInfo | null {
    const before = textBefore(editor, cursor);
    const m = TRIGGER_RE.exec(before);
    if (!m) return null;
    const query = m[1]!;
    const hash = before.length - query.length - 1;
    // `#` inside a link is a heading reference; inside a code span it is just a character.
    if (openWikilink(before) > -1) return null;
    if ((before.slice(0, hash).split('`').length - 1) % 2 == 1) return null;
    if (inLiteralText(editor, { line: cursor.line, ch: hash + 1 })) return null;
    return { start: { line: cursor.line, ch: hash + 1 }, end: cursor, query };
  }

  /** Tag (without `#`) → number of uses, from the metadata cache. */
  private collectTags(): Map<string, number> {
    const counts = new Map<string, number>();
    const cache = this.app.metadataCache as unknown as { getTags?(): Record<string, number> };
    if (typeof cache.getTags == 'function') {
      const tags = cache.getTags() ?? {};
      for (const tag of Object.keys(tags)) counts.set(tag.replace(/^#/, ''), tags[tag] ?? 0);
      return counts;
    }
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fileCache = this.app.metadataCache.getFileCache(file);
      if (!fileCache) continue;
      // Once per note, however often the note repeats the tag.
      for (const tag of new Set(getAllTags(fileCache) ?? [])) {
        const name = tag.replace(/^#/, '');
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return counts;
  }

  getSuggestions(context: O.EditorSuggestContext): TagSuggestion[] {
    const counts = this.collectTags();
    const query = context.query;
    const out: TagSuggestion[] = [];
    if (!query) {
      for (const [tag, count] of counts) out.push({ tag, count, score: 0, matches: null });
      return out.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    }
    const fuzzy = prepareFuzzySearch(query);
    for (const [tag, count] of counts) {
      const match = fuzzy(tag);
      if (match) out.push({ tag, count, score: match.score, matches: match.matches });
    }
    return out.sort((a, b) => b.score - a.score || b.count - a.count || a.tag.localeCompare(b.tag));
  }

  renderSuggestion(value: TagSuggestion, el: HTMLElement): void {
    renderRow(el, {
      title: value.tag,
      matches: value.matches,
      flair: String(value.count),
      flairLabel: strings.uses.replace('{count}', String(value.count)),
    });
  }

  selectSuggestion(value: TagSuggestion, _evt: MouseEvent | KeyboardEvent): void {
    const { context } = this;
    if (!context) return;
    const { editor } = context;
    // The cursor may sit in the middle of a tag: the rest of it is replaced too.
    const after = textAfter(editor, context.end);
    const rest = REST_RE.exec(after)![0].length;
    const space = /^\s/.test(after.slice(rest)) ? '' : ' ';
    const to = { line: context.end.line, ch: context.end.ch + rest };
    const text = value.tag + space;
    editor.transaction({
      changes: [{ from: context.start, to, text }],
      selection: { from: { line: context.start.line, ch: context.start.ch + value.tag.length + 1 } },
    });
    this.close();
  }
}
