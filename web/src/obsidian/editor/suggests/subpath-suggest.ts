// Built-in suggest for the sub-path of a wikilink: `[[Note#heading` and `[[Note^block` (also
// `[[Note#^block`). An empty target means the note being edited.
import type * as O from 'obsidian';
import { stripHeadingForLink } from '../../base/links';
import { prepareFuzzySearch } from '../../base/search';
import { EditorSuggest } from '../editor-suggest';
import { completeWikilink, openWikilink, renderRow, textBefore } from './shared';

const strings = {
  headingLevel: 'H{level}',
  headingLevelLabel: 'Heading level {level}',
  block: 'Block',
};

export interface SubpathSuggestion {
  type: 'heading' | 'block';
  /** Heading text, or block id. */
  text: string;
  level?: number;
  score: number;
  matches: O.SearchMatches | null;
}

export class SubpathSuggest extends EditorSuggest<SubpathSuggestion> {
  /** Link target before the sub-path of the last trigger; `''` for the current note. */
  target: string;
  /** What the last trigger asked for. */
  mode: 'heading' | 'block';

  constructor(app: O.App) {
    super(app);
    this.target = '';
    this.mode = 'heading';
  }

  onTrigger(cursor: O.EditorPosition, editor: O.Editor, _file?: O.TFile | null): O.EditorSuggestTriggerInfo | null {
    const before = textBefore(editor, cursor);
    const start = openWikilink(before);
    if (start < 0) return null;
    const inner = before.slice(start);
    if (inner.includes('|')) return null;
    const m = /^([^#^]*)(#\^|\^|#)(.*)$/.exec(inner);
    if (!m) return null;
    this.target = m[1]!.trim();
    this.mode = m[2] == '#' ? 'heading' : 'block';
    // The range starts at the marker, so that selecting rewrites `#…` / `^…` as a whole.
    return { start: { line: cursor.line, ch: start + m[1]!.length }, end: cursor, query: m[3]! };
  }

  /** The file the link points at, or `null` when it does not resolve. */
  private destination(context: O.EditorSuggestContext): O.TFile | null {
    if (!this.target) return context.file ?? null;
    return this.app.metadataCache.getFirstLinkpathDest(this.target, context.file?.path ?? '');
  }

  getSuggestions(context: O.EditorSuggestContext): SubpathSuggestion[] {
    const dest = this.destination(context);
    const cache = dest ? this.app.metadataCache.getFileCache(dest) : null;
    if (!cache) return [];
    const candidates: SubpathSuggestion[] =
      this.mode == 'heading'
        ? (cache.headings ?? []).map((heading) => ({ type: 'heading' as const, text: heading.heading, level: heading.level, score: 0, matches: null }))
        : Object.keys(cache.blocks ?? {}).map((id) => ({ type: 'block' as const, text: cache.blocks![id]?.id ?? id, score: 0, matches: null }));
    const query = context.query.trim();
    // Without a query the entries keep their order in the note.
    if (!query) return candidates;
    const fuzzy = prepareFuzzySearch(query);
    const out: SubpathSuggestion[] = [];
    for (const candidate of candidates) {
      const match = fuzzy(candidate.text);
      if (match) out.push({ ...candidate, score: match.score, matches: match.matches });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  renderSuggestion(value: SubpathSuggestion, el: HTMLElement): void {
    if (value.type == 'heading') {
      renderRow(el, {
        title: value.text,
        matches: value.matches,
        flair: strings.headingLevel.replace('{level}', String(value.level ?? 1)),
        flairLabel: strings.headingLevelLabel.replace('{level}', String(value.level ?? 1)),
      });
    } else {
      renderRow(el, { title: value.text, matches: value.matches, flair: '^', flairLabel: strings.block });
    }
  }

  selectSuggestion(value: SubpathSuggestion, _evt: MouseEvent | KeyboardEvent): void {
    const { context } = this;
    if (!context) return;
    const subpath = value.type == 'heading' ? '#' + stripHeadingForLink(value.text) : '#^' + value.text;
    completeWikilink(context.editor, context.start, context.end, subpath);
    this.close();
  }
}
