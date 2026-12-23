// Evaluates a parsed query against one file. Pure: the caller hands over the path, the text and
// the metadata; nothing here knows the app.
import type { CachedMetadata } from 'obsidian';
import { foldText } from '@shared/text/fold.ts';
import type { QueryNode } from './query';

export type Range = [start: number, end: number];

/** A text with its folded twin, computed once and only when a case-insensitive comparison needs it. */
export class Haystack {
  readonly raw: string;
  private foldedText: string | null = null;

  constructor(raw: string) {
    this.raw = raw;
  }

  get folded(): string {
    if (this.foldedText === null) this.foldedText = foldText(this.raw);
    return this.foldedText;
  }
}

const EMPTY = new Haystack('');

export interface SearchFile {
  path: string;
  /** File name with its extension. */
  name: string;
  /** Whether the content is searched: notes and canvases. Other files are found by `file:` and `path:` only. */
  searchable: boolean;
  cache: CachedMetadata | null;
}

export interface FileMatch {
  /** Ranges in the file's text, sorted, merged where they touch. */
  content: Range[];
  /** Ranges in `SearchFile.name`. */
  name: Range[];
}

/** A file can produce a great many hits (a one-letter query in a long note); beyond this they stop being collected. */
const MAX_RANGES = 5000;

function findAll(node: QueryNode & { type: 'text' | 'regex' }, hay: Haystack, start: number, end: number, sensitive: boolean, out: Range[]): boolean {
  let found = false;
  if (node.type === 'text') {
    const needle = sensitive ? node.text : node.folded;
    if (needle === '') return false;
    const whole = sensitive ? hay.raw : hay.folded;
    // Only the segment is searched: an indexOf over the whole text would run on to the next hit
    // anywhere after it, once per line of a `line:` query.
    const source = start === 0 && end === whole.length ? whole : whole.slice(start, end);
    let at = source.indexOf(needle);
    while (at !== -1) {
      found = true;
      if (out.length < MAX_RANGES) out.push([start + at, start + at + needle.length]);
      at = source.indexOf(needle, at + needle.length);
    }
    return found;
  }
  const regex = sensitive ? node.sensitive : node.insensitive;
  const segment = start === 0 && end === hay.raw.length ? hay.raw : hay.raw.slice(start, end);
  regex.lastIndex = 0;
  for (let match = regex.exec(segment); match; match = regex.exec(segment)) {
    if (match[0].length === 0) {
      // An expression that can match nothing would never advance.
      regex.lastIndex++;
      continue;
    }
    found = true;
    if (out.length >= MAX_RANGES) break;
    out.push([start + match.index, start + match.index + match[0].length]);
  }
  return found;
}

/** Evaluates `node` against one piece of text (`hay[start, end)`); hits are appended to `out`. */
function evalText(node: QueryNode, hay: Haystack, start: number, end: number, sensitive: boolean, out: Range[]): boolean {
  switch (node.type) {
    case 'text':
    case 'regex':
      return findAll(node, hay, start, end, sensitive, out);
    case 'and': {
      const mark = out.length;
      for (const child of node.children) {
        if (!evalText(child, hay, start, end, sensitive, out)) {
          out.length = mark;
          return false;
        }
      }
      return true;
    }
    case 'or': {
      let any = false;
      for (const child of node.children) if (evalText(child, hay, start, end, sensitive, out)) any = true;
      return any;
    }
    case 'not':
      return !evalText(node.child, hay, start, end, sensitive, []);
    case 'case':
      return evalText(node.child, hay, start, end, node.sensitive, out);
    case 'scope':
      // An operator inside another one's argument (`line:(content:x)`) adds nothing: same text.
      return evalText(node.child, hay, start, end, sensitive, out);
    default:
      return false;
  }
}

// --- Segments ------------------------------------------------------------------------------------

function eachLine(text: string, visit: (start: number, end: number) => void): void {
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    visit(start, end > start && text.charCodeAt(end - 1) === 13 ? end - 1 : end);
    start = end + 1;
  }
}

function blocks(text: string, cache: CachedMetadata | null): Range[] {
  if (cache?.sections?.length) return cache.sections.map((section): Range => [section.position.start.offset, Math.min(section.position.end.offset, text.length)]);
  // Without metadata: paragraphs, separated by blank lines.
  const out: Range[] = [];
  let start = -1;
  eachLine(text, (lineStart, lineEnd) => {
    const blank = text.slice(lineStart, lineEnd).trim() === '';
    if (!blank && start === -1) start = lineStart;
    if (blank && start !== -1) {
      out.push([start, lineStart]);
      start = -1;
    }
  });
  if (start !== -1) out.push([start, text.length]);
  return out;
}

/** The text between two headings; what precedes the first heading is a section too. */
function sections(text: string, cache: CachedMetadata | null): Range[] {
  const starts = (cache?.headings ?? []).map((heading) => heading.position.start.offset).filter((offset) => offset <= text.length);
  const out: Range[] = [];
  let from = 0;
  for (const start of starts) {
    if (start > from) out.push([from, start]);
    from = start;
  }
  if (from < text.length || out.length === 0) out.push([from, text.length]);
  return out;
}

const TASK_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]/;

function tasks(text: string, cache: CachedMetadata | null, want: 'any' | 'todo' | 'done'): Range[] {
  const keep = (mark: string): boolean => want === 'any' || (want === 'todo' ? mark === ' ' : mark !== ' ');
  const out: Range[] = [];
  if (cache?.listItems) {
    for (const item of cache.listItems) {
      if (item.task === undefined || !keep(item.task)) continue;
      out.push([item.position.start.offset, Math.min(item.position.end.offset, text.length)]);
    }
    return out;
  }
  eachLine(text, (start, end) => {
    const mark = TASK_LINE.exec(text.slice(start, end));
    if (mark && keep(mark[1] as string)) out.push([start, end]);
  });
  return out;
}

function anySegment(node: QueryNode, hay: Haystack, segments: Range[], sensitive: boolean, out: Range[]): boolean {
  let any = false;
  for (const [start, end] of segments) {
    const mark = out.length;
    if (evalText(node, hay, start, end, sensitive, out)) any = true;
    else out.length = mark;
  }
  return any;
}

// --- Tags and properties -------------------------------------------------------------------------

function tagMatches(node: QueryNode, tag: string): boolean {
  switch (node.type) {
    case 'text': {
      const wanted = node.folded.replace(/^#/, '');
      if (wanted === '') return false;
      const folded = foldText(tag);
      // A tag includes its nested tags: `tag:#work` finds `#work/meeting`, never `#homework`.
      return folded === wanted || folded.startsWith(`${wanted}/`);
    }
    case 'regex':
      node.insensitive.lastIndex = 0;
      return node.insensitive.test(tag);
    case 'and':
      return node.children.every((child) => tagMatches(child, tag));
    case 'or':
      return node.children.some((child) => tagMatches(child, tag));
    case 'not':
      return !tagMatches(node.child, tag);
    case 'case':
      return tagMatches(node.child, tag);
    default:
      return false;
  }
}

function frontmatterTags(cache: CachedMetadata | null): string[] {
  const raw = cache?.frontmatter?.tags ?? cache?.frontmatter?.tag;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return list.filter((entry): entry is string => typeof entry === 'string' && entry !== '').map((entry) => entry.replace(/^#/, ''));
}

function valueMatches(node: QueryNode, value: unknown, sensitive: boolean): boolean {
  switch (node.type) {
    case 'null':
      return value === null || value === undefined;
    case 'compare': {
      const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (Number.isNaN(number)) return false;
      if (node.op === '<') return number < node.value;
      if (node.op === '>') return number > node.value;
      return node.op === '<=' ? number <= node.value : number >= node.value;
    }
    case 'text': {
      if (value === null || value === undefined || typeof value === 'object') return false;
      const hay = sensitive ? String(value) : foldText(String(value));
      const needle = sensitive ? node.text : node.folded;
      // Quotes ask for the exact value, a bare word for a part of it.
      return node.phrase ? hay === needle : hay.includes(needle);
    }
    case 'regex': {
      if (value === null || value === undefined || typeof value === 'object') return false;
      const regex = sensitive ? node.sensitive : node.insensitive;
      regex.lastIndex = 0;
      return regex.test(String(value));
    }
    case 'and':
      return node.children.every((child) => valueMatches(child, value, sensitive));
    case 'or':
      return node.children.some((child) => valueMatches(child, value, sensitive));
    case 'not':
      return !valueMatches(node.child, value, sensitive);
    case 'case':
      return valueMatches(node.child, value, node.sensitive);
    default:
      return false;
  }
}

function propertyMatches(node: QueryNode & { type: 'property' }, cache: CachedMetadata | null, sensitive: boolean): boolean {
  const frontmatter = cache?.frontmatter;
  if (!frontmatter) return false;
  for (const [key, value] of Object.entries(frontmatter)) {
    if (key === 'position' || !valueMatches(node.key, key, sensitive)) continue;
    if (node.value === null) return true;
    const values: unknown[] = Array.isArray(value) ? (value.length === 0 ? [null] : value) : [value];
    if (values.some((entry) => valueMatches(node.value as QueryNode, entry, sensitive))) return true;
  }
  return false;
}

// --- A whole file --------------------------------------------------------------------------------

interface FileState {
  file: SearchFile;
  text: Haystack;
  path: Haystack;
  name: Haystack;
  content: Range[];
  nameRanges: Range[];
}

function evalFile(node: QueryNode, state: FileState, sensitive: boolean): boolean {
  const { file, text } = state;
  switch (node.type) {
    case 'text':
    case 'regex': {
      // A bare term looks into the content and the path, of notes and canvases only.
      if (!file.searchable) return false;
      const inContent = findAll(node, text, 0, text.raw.length, sensitive, state.content);
      const inPath = pathHits(node, state, sensitive);
      return inContent || inPath;
    }
    case 'and': {
      const content = state.content.length;
      const name = state.nameRanges.length;
      for (const child of node.children) {
        if (!evalFile(child, state, sensitive)) {
          state.content.length = content;
          state.nameRanges.length = name;
          return false;
        }
      }
      return true;
    }
    case 'or': {
      let any = false;
      for (const child of node.children) if (evalFile(child, state, sensitive)) any = true;
      return any;
    }
    case 'not': {
      const scratch: FileState = { ...state, content: [], nameRanges: [] };
      return !evalFile(node.child, scratch, sensitive);
    }
    case 'case':
      return evalFile(node.child, state, node.sensitive);
    case 'tag': {
      let any = false;
      for (const tag of cache(state)?.tags ?? []) {
        if (!tagMatches(node.child, tag.tag.replace(/^#/, ''))) continue;
        any = true;
        if (state.content.length < MAX_RANGES) state.content.push([tag.position.start.offset, tag.position.end.offset]);
      }
      return frontmatterTags(cache(state)).some((tag) => tagMatches(node.child, tag)) || any;
    }
    case 'property':
      return propertyMatches(node, cache(state), sensitive);
    case 'scope':
      switch (node.scope) {
        case 'file':
          return evalText(node.child, state.name, 0, state.name.raw.length, sensitive, state.nameRanges);
        case 'path':
          return pathHits(node.child, state, sensitive);
        case 'content':
          return evalText(node.child, file.searchable ? text : EMPTY, 0, file.searchable ? text.raw.length : 0, sensitive, state.content);
        case 'line': {
          const lines: Range[] = [];
          eachLine(text.raw, (start, end) => lines.push([start, end]));
          return anySegment(node.child, text, lines, sensitive, state.content);
        }
        case 'block':
          return anySegment(node.child, text, blocks(text.raw, cache(state)), sensitive, state.content);
        case 'section':
          return anySegment(node.child, text, sections(text.raw, cache(state)), sensitive, state.content);
        case 'task':
          return anySegment(node.child, text, tasks(text.raw, cache(state), 'any'), sensitive, state.content);
        case 'task-todo':
          return anySegment(node.child, text, tasks(text.raw, cache(state), 'todo'), sensitive, state.content);
        case 'task-done':
          return anySegment(node.child, text, tasks(text.raw, cache(state), 'done'), sensitive, state.content);
      }
      return false;
    default:
      return false;
  }
}

function cache(state: FileState): CachedMetadata | null {
  return state.file.cache;
}

/** Evaluates `node` on the path; the parts of the hits that fall into the file name are kept for display. */
function pathHits(node: QueryNode, state: FileState, sensitive: boolean): boolean {
  const ranges: Range[] = [];
  if (!evalText(node, state.path, 0, state.path.raw.length, sensitive, ranges)) return false;
  const nameStart = state.path.raw.length - state.name.raw.length;
  for (const [start, end] of ranges) {
    if (end > nameStart) state.nameRanges.push([Math.max(start - nameStart, 0), end - nameStart]);
  }
  return true;
}

export function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length < 2) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Range[] = [];
  for (const [start, end] of ranges) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/**
 * The exact answer for one file. `text` is the file's content; pass `''` for a file whose content
 * is not searched. `null` when the file does not match.
 */
export function matchFile(node: QueryNode, file: SearchFile, text: string, sensitive: boolean): FileMatch | null {
  const state: FileState = {
    file,
    text: file.searchable ? new Haystack(text) : EMPTY,
    path: new Haystack(file.path),
    name: new Haystack(file.name),
    content: [],
    nameRanges: [],
  };
  if (!evalFile(node, state, sensitive)) return null;
  return { content: mergeRanges(state.content), name: mergeRanges(state.nameRanges) };
}

// --- First pass: what can be said without the text -----------------------------------------------

export type Verdict = 'yes' | 'no' | 'maybe';

/**
 * Whether the file's content contains a folded text, as far as the first pass knows: `true`,
 * `false`, or `undefined` when it was not asked (too many terms, or the server could not be reached).
 */
export type ContentOracle = (folded: string) => boolean | undefined;

function and(verdicts: Verdict[]): Verdict {
  if (verdicts.includes('no')) return 'no';
  return verdicts.includes('maybe') ? 'maybe' : 'yes';
}

function or(verdicts: Verdict[]): Verdict {
  if (verdicts.includes('yes')) return 'yes';
  return verdicts.includes('maybe') ? 'maybe' : 'no';
}

function not(verdict: Verdict): Verdict {
  return verdict === 'yes' ? 'no' : verdict === 'no' ? 'yes' : 'maybe';
}

/** Content of the whole file against a subquery: exact for case-insensitive words, open for the rest. */
function contentVerdict(node: QueryNode, has: ContentOracle, sensitive: boolean): Verdict {
  switch (node.type) {
    case 'text': {
      const present = has(node.folded);
      if (present === undefined) return 'maybe';
      // Folded presence is necessary for a case-sensitive hit, not sufficient.
      if (!present) return 'no';
      return sensitive ? 'maybe' : 'yes';
    }
    case 'regex':
      return 'maybe';
    case 'and':
      return and(node.children.map((child) => contentVerdict(child, has, sensitive)));
    case 'or':
      return or(node.children.map((child) => contentVerdict(child, has, sensitive)));
    case 'not':
      return not(contentVerdict(node.child, has, sensitive));
    case 'case':
      return contentVerdict(node.child, has, node.sensitive);
    case 'scope':
      return contentVerdict(node.child, has, sensitive);
    default:
      return 'no';
  }
}

/**
 * A subquery that must hold inside one line, block, section or task: the file's content as a whole
 * can only rule it out (a word that occurs nowhere occurs in no line); it can never confirm it.
 */
function segmentVerdict(node: QueryNode, has: ContentOracle): 'no' | 'maybe' {
  switch (node.type) {
    case 'text':
      return has(node.folded) === false ? 'no' : 'maybe';
    case 'and':
      return node.children.some((child) => segmentVerdict(child, has) === 'no') ? 'no' : 'maybe';
    case 'or':
      return node.children.every((child) => segmentVerdict(child, has) === 'no') ? 'no' : 'maybe';
    case 'case':
    case 'scope':
      return segmentVerdict(node.child, has);
    default:
      return 'maybe';
  }
}

/**
 * What is known about a file before its text is read. `yes` and `no` are final; `maybe` means the
 * text decides. Never answers `no` for a file `matchFile` would accept.
 */
export function prejudge(node: QueryNode, file: SearchFile, has: ContentOracle, sensitive: boolean): Verdict {
  switch (node.type) {
    case 'text':
    case 'regex': {
      if (!file.searchable) return 'no';
      const state: FileState = { file, text: EMPTY, path: new Haystack(file.path), name: new Haystack(file.name), content: [], nameRanges: [] };
      if (pathHits(node, state, sensitive)) return 'yes';
      return contentVerdict(node, has, sensitive);
    }
    case 'and':
      return and(node.children.map((child) => prejudge(child, file, has, sensitive)));
    case 'or':
      return or(node.children.map((child) => prejudge(child, file, has, sensitive)));
    case 'not':
      return not(prejudge(node.child, file, has, sensitive));
    case 'case':
      return prejudge(node.child, file, has, node.sensitive);
    case 'tag':
    case 'property':
      return matchFile(node, file, '', sensitive) ? 'yes' : 'no';
    case 'scope':
      if (node.scope === 'file' || node.scope === 'path') return matchFile(node, file, '', sensitive) ? 'yes' : 'no';
      if (!file.searchable) return matchFile(node, file, '', sensitive) ? 'yes' : 'no';
      if (node.scope === 'content') return contentVerdict(node.child, has, sensitive);
      return segmentVerdict(node.child, has);
    default:
      return 'no';
  }
}
