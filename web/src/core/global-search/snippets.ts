// The context shown around hits: for each hit its line, cut to a window when the line is long;
// hits whose contexts touch share one snippet. Pure.
import type { Range } from './match';

export interface Snippet {
  /** The slice of the text that is shown. */
  start: number;
  end: number;
  /** The hits inside the slice, as offsets into the whole text. */
  matches: Range[];
  /** Whether the slice starts or ends inside a line. */
  cutStart: boolean;
  cutEnd: boolean;
}

interface Window {
  before: number;
  after: number;
}

const NORMAL: Window = { before: 60, after: 140 };
const EXTRA: Window = { before: 240, after: 420 };

export function lineStart(text: string, at: number): number {
  return at <= 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1;
}

export function lineEnd(text: string, at: number): number {
  const end = text.indexOf('\n', at);
  return end === -1 ? text.length : end;
}

/** Moves a cut forward to the next word start, so a snippet never begins in the middle of a word. */
function wordStartAfter(text: string, at: number, limit: number): number {
  let i = at;
  while (i < limit && !/\s/.test(text.charAt(i))) i++;
  while (i < limit && /\s/.test(text.charAt(i))) i++;
  return i < limit ? i : at;
}

function wordEndBefore(text: string, at: number, limit: number): number {
  let i = at;
  while (i > limit && !/\s/.test(text.charAt(i - 1))) i--;
  while (i > limit && /\s/.test(text.charAt(i - 1))) i--;
  return i > limit ? i : at;
}

/**
 * `ranges` must be sorted and must not overlap. With `extra` a snippet takes the neighbouring
 * lines along and is cut much later.
 */
export function buildSnippets(text: string, ranges: Range[], extra: boolean): Snippet[] {
  const window = extra ? EXTRA : NORMAL;
  const out: Snippet[] = [];
  for (const [rawStart, rawEnd] of ranges) {
    const matchStart = Math.max(0, Math.min(rawStart, text.length));
    // A hit that ends with its line break belongs to that line.
    let matchEnd = Math.max(matchStart, Math.min(rawEnd, text.length));
    while (matchEnd > matchStart + 1 && text.charAt(matchEnd - 1) === '\n') matchEnd--;

    let start = lineStart(text, matchStart);
    let end = lineEnd(text, matchEnd);
    if (extra) {
      if (start > 0) start = lineStart(text, start - 1);
      if (end < text.length) end = lineEnd(text, end + 1);
    }
    let cutStart = false;
    let cutEnd = false;
    if (matchStart - start > window.before) {
      start = wordStartAfter(text, matchStart - window.before, matchStart);
      cutStart = true;
    }
    if (end - matchEnd > window.after) {
      end = wordEndBefore(text, matchEnd + window.after, matchEnd);
      cutEnd = true;
    }
    // Blank lines and indentation at the edges carry nothing.
    while (start < matchStart && /\s/.test(text.charAt(start))) start++;
    while (end > matchEnd && /\s/.test(text.charAt(end - 1))) end--;

    const last = out[out.length - 1];
    if (last && start <= last.end) {
      last.matches.push([matchStart, matchEnd]);
      if (end > last.end) {
        last.end = end;
        last.cutEnd = cutEnd;
      }
      continue;
    }
    out.push({ start, end, matches: [[matchStart, matchEnd]], cutStart, cutEnd });
  }
  return out;
}

/** One more line at the top (`-1`) or the bottom (`1`) of a snippet. Returns whether it grew. */
export function growSnippet(text: string, snippet: Snippet, direction: -1 | 1): boolean {
  if (direction === -1) {
    const from = lineStart(text, snippet.start);
    // First the rest of the line the snippet starts in, then the line above.
    if (snippet.cutStart || from < snippet.start) snippet.start = from;
    else if (from > 0) snippet.start = lineStart(text, from - 1);
    else return false;
    snippet.cutStart = false;
    return true;
  }
  const to = lineEnd(text, snippet.end);
  if (snippet.cutEnd || to > snippet.end) snippet.end = to;
  else if (to < text.length) snippet.end = lineEnd(text, to + 1);
  else return false;
  snippet.cutEnd = false;
  return true;
}

/** 0-based line number of an offset. */
export function lineNumberAt(text: string, offset: number): number {
  let line = 0;
  for (let at = text.indexOf('\n'); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) line++;
  return line;
}
