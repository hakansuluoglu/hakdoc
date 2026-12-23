// The piece of a note shown for a hit in a result list: the line the hit is on, without its block
// markers, shortened around the hit when the line is long. DOM-free.
import { blockPrefixLength } from './inline';

export interface MatchContext {
  /** What to show. Offsets in `highlights` refer to this string. */
  text: string;
  highlights: Array<[number, number]>;
  /** 0-based line of the first hit, for jumping there. */
  line: number;
}

export interface ContextOptions {
  /** Also show the line before and the line after. */
  extra?: boolean;
  /** Longest stretch kept on either side of the hits of a long line. */
  reach?: number;
}

const DEFAULT_REACH = 110;

function lineBounds(text: string, offset: number): [number, number] {
  const start = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  let end = text.indexOf('\n', offset);
  if (end === -1) end = text.length;
  if (end > start && text.charCodeAt(end - 1) === 13) end--;
  return [start, end];
}

function lineNumber(text: string, offset: number): number {
  let line = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) line++;
  return line;
}

/**
 * Context for hits that share a line. `ranges` are source ranges inside `text`, in order; the line
 * is the one the first range starts on.
 */
export function lineContext(text: string, ranges: Array<[number, number]>, options: ContextOptions = {}): MatchContext {
  const first = ranges[0] ?? [0, 0];
  const reach = options.reach ?? DEFAULT_REACH;
  let [start, end] = lineBounds(text, Math.min(first[0], text.length));
  const line = lineNumber(text, start);
  const lastEnd = Math.min(end, Math.max(...ranges.map((range) => range[1]), first[1]));

  // Block markers go, unless the hit is inside them.
  const prefix = blockPrefixLength(text.slice(start, end));
  if (start + prefix <= first[0]) start += prefix;

  let lead = '';
  let tail = '';
  if (first[0] - start > reach) {
    let cut = first[0] - reach;
    const space = text.indexOf(' ', cut);
    if (space !== -1 && space < first[0]) cut = space + 1;
    start = cut;
    lead = '…';
  }
  if (end - lastEnd > reach) {
    let cut = lastEnd + reach;
    const space = text.lastIndexOf(' ', cut);
    if (space > lastEnd) cut = space;
    end = cut;
    tail = '…';
  }

  let shown = lead + text.slice(start, end) + tail;
  let shift = lead.length - start;
  if (options.extra) {
    const [lineStart, lineEnd] = lineBounds(text, Math.min(first[0], text.length));
    const previous = lineStart > 0 ? lineBounds(text, lineStart - 1) : null;
    const nextStart = text.indexOf('\n', lineEnd);
    const next = nextStart !== -1 && nextStart + 1 < text.length ? lineBounds(text, nextStart + 1) : null;
    const clip = (bounds: [number, number] | null): string => {
      if (!bounds) return '';
      const value = text.slice(bounds[0], bounds[1]).trim();
      return value.length > reach * 2 ? `${value.slice(0, reach * 2)}…` : value;
    };
    const above = clip(previous);
    const below = clip(next);
    if (above !== '') {
      shown = `${above}\n${shown}`;
      shift += above.length + 1;
    }
    if (below !== '') shown = `${shown}\n${below}`;
  }

  const highlights: Array<[number, number]> = [];
  for (const [from, to] of ranges) {
    const a = Math.max(from, start);
    const b = Math.min(to, end);
    if (b > a) highlights.push([a + shift, b + shift]);
  }
  return { text: shown, highlights, line };
}

/**
 * Groups source ranges that share a context: hits on the same line that are close enough to be
 * shown together. Hits far apart on a long line get a context each, so that the stretch between
 * them is not shown in full.
 */
export function groupByLine(text: string, ranges: Array<[number, number]>, reach: number = DEFAULT_REACH): Array<Array<[number, number]>> {
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const groups: Array<Array<[number, number]>> = [];
  let lineEnd = -1;
  let lastEnd = -1;
  for (const range of sorted) {
    if (groups.length > 0 && range[0] <= lineEnd && range[0] - lastEnd <= reach * 2) {
      (groups[groups.length - 1] as Array<[number, number]>).push(range);
    } else {
      groups.push([range]);
      lineEnd = lineBounds(text, Math.min(range[0], text.length))[1];
    }
    lastEnd = range[1];
  }
  return groups;
}
