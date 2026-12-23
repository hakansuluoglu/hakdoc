// Inline Markdown for the one-line contexts of the link panes: headings in the outline, the line a
// backlink sits on. Deliberately not `MarkdownRenderer`: a pane shows hundreds of these, and a
// snippet must not load embeds or run plugin post-processors. Only emphasis, code and the display
// text of links are interpreted; everything else is shown as written.

export type InlineMark = 'strong' | 'em' | 'code' | 'del' | 'mark' | 'link';

export interface InlineSegment {
  text: string;
  /** Source range of the construct this text came from (the whole link for a link's display text). */
  from: number;
  to: number;
  marks: InlineMark[];
}

const TOKEN = new RegExp(
  [
    '(?<escape>\\\\[\\\\`*_{}\\[\\]()#+\\-.!|~=>])',
    '(?<wiki>!?\\[\\[(?<wikiInner>[^\\[\\]\\n]+?)\\]\\])',
    '(?<link>!?\\[(?<linkText>[^\\[\\]\\n]*)\\]\\((?<linkUrl>[^()\\n]*(?:\\([^()\\n]*\\)[^()\\n]*)*)\\))',
    '(?<tick>`+)(?<code>[^\\n]+?)\\k<tick>',
    '\\*\\*(?=\\S)(?<strong>[^\\n]+?)(?<=\\S)\\*\\*',
    '(?<pair>~~|==)(?=\\S)(?<paired>[^\\n]+?)(?<=\\S)\\k<pair>',
    '(?<![\\w*\\\\])\\*(?=[^\\s*])(?<em>[^\\n*]+?)(?<=[^\\s*\\\\])\\*(?![\\w*])',
  ].join('|'),
  'g',
);

/** Display text of a wikilink's inside: the alias, else the target with `#` shown as a path. */
export function wikilinkDisplay(inner: string): string {
  const pipe = inner.indexOf('|');
  if (pipe !== -1) return inner.slice(pipe + 1).trim() || inner.slice(0, pipe).trim();
  const text = inner.trim();
  if (text.startsWith('#')) return text.slice(1).replace(/#\^?/g, ' > ').replace(/^\^/, '');
  return text.replace(/#\^?/g, ' > ');
}

function parse(source: string, base: number, marks: InlineMark[], out: InlineSegment[]): void {
  let last = 0;
  const pushText = (text: string, from: number, to: number, extra?: InlineMark): void => {
    if (text === '') return;
    out.push({ text, from: base + from, to: base + to, marks: extra ? marks.concat(extra) : marks });
  };
  for (const match of source.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const groups = match.groups ?? {};
    pushText(source.slice(last, start), last, start);
    if (groups.escape !== undefined) {
      pushText(groups.escape.slice(1), start, end);
    } else if (groups.wiki !== undefined) {
      pushText(wikilinkDisplay(groups.wikiInner ?? ''), start, end, 'link');
    } else if (groups.link !== undefined) {
      pushText(groups.linkText || groups.linkUrl || '', start, end, 'link');
    } else if (groups.code !== undefined) {
      pushText(groups.code.trim() || groups.code, start, end, 'code');
    } else if (groups.strong !== undefined) {
      parse(groups.strong, base + start + 2, marks.concat('strong'), out);
    } else if (groups.paired !== undefined) {
      parse(groups.paired, base + start + 2, marks.concat(groups.pair === '~~' ? 'del' : 'mark'), out);
    } else if (groups.em !== undefined) {
      parse(groups.em, base + start + 1, marks.concat('em'), out);
    }
    last = end;
  }
  pushText(source.slice(last), last, source.length);
}

/** Splits one line of Markdown into styled runs. Offsets are relative to `text`. */
export function parseInline(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  parse(text, 0, [], out);
  return out;
}

/** The line as plain words: what a heading reads as in the outline. */
export function inlineToPlain(text: string): string {
  return parseInline(text)
    .map((segment) => segment.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Length of the block markers a line starts with: indentation, quote marks, a list marker, a task
 * box, heading hashes. A context line is shown without them.
 */
export function blockPrefixLength(line: string): number {
  const match = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[.\][ \t]+)?|#{1,6}[ \t]+)?/.exec(line);
  return match ? match[0].length : 0;
}

const MARK_TAGS: Record<Exclude<InlineMark, 'link'>, keyof HTMLElementTagNameMap> = {
  strong: 'strong',
  em: 'em',
  code: 'code',
  del: 'del',
  mark: 'mark',
};

/**
 * Renders `text` into `el` as spans, the parts inside `highlights` (source ranges) wrapped in
 * `span.search-result-file-matched-text` (design/compat/dom-and-css.md §4.2).
 */
export function renderInline(el: HTMLElement, text: string, highlights: Array<[number, number]> = []): void {
  const hit = (from: number, to: number): boolean => highlights.some(([start, end]) => from < end && to > start);
  for (const segment of parseInline(text)) {
    const pieces: Array<{ text: string; matched: boolean }> = [];
    const isAtom = segment.marks.includes('link') || segment.marks.includes('code');
    if (isAtom || segment.text.length !== segment.to - segment.from) {
      pieces.push({ text: segment.text, matched: hit(segment.from, segment.to) });
    } else {
      // Plain runs can be cut exactly where a highlight starts and ends.
      const cuts = new Set<number>([segment.from, segment.to]);
      for (const [start, end] of highlights) {
        if (start > segment.from && start < segment.to) cuts.add(start);
        if (end > segment.from && end < segment.to) cuts.add(end);
      }
      const points = Array.from(cuts).sort((a, b) => a - b);
      for (let i = 0; i + 1 < points.length; i++) {
        const from = points[i] as number;
        const to = points[i + 1] as number;
        pieces.push({ text: segment.text.slice(from - segment.from, to - segment.from), matched: hit(from, to) });
      }
    }
    for (const piece of pieces) {
      let node: HTMLElement = createSpan({ text: piece.text });
      if (piece.matched) node.addClass('search-result-file-matched-text');
      for (const mark of segment.marks) {
        if (mark === 'link') continue;
        const wrapper = createEl(MARK_TAGS[mark]);
        wrapper.appendChild(node);
        node = wrapper;
      }
      el.appendChild(node);
    }
  }
}
