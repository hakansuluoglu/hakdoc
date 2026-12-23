// Link bookkeeping for the note composer: when a piece of a note moves into another note, links
// that pointed at headings and blocks inside it follow, and same-note links inside it keep their
// meaning. Pure text in, edits out; the plugin supplies how link paths resolve.
import { resolveSubpath } from '@obsidian';
import type { CachedMetadata, ReferenceCache } from 'obsidian';
import { encodeLinkUrl, parseLinktext } from '@shared/markdown/links.ts';

/** Replace `text.slice(start, end)` with `text`. */
export interface LinkEdit {
  start: number;
  end: number;
  text: string;
}

export function applyEdits(text: string, edits: LinkEdit[]): string {
  let out = '';
  let at = 0;
  for (const edit of edits.slice().sort((a, b) => a.start - b.start)) {
    if (edit.start < at) continue;
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

function isWikilink(original: string): boolean {
  return original.startsWith('[[') || original.startsWith('![[');
}

/**
 * A written link (`[[target|alias]]`, `![[target]]`, `[label](target)`, `![alt](<target>)`) pointing
 * at `link` instead; alias, label, embed marker and an escaped pipe stay as written. `null` when
 * the text is not a link this function understands.
 */
export function retargetOriginal(original: string, link: string): string | null {
  if (isWikilink(original)) {
    if (!original.endsWith(']]')) return null;
    const open = original.startsWith('!') ? 3 : 2;
    const inner = original.slice(open, -2);
    const pipe = inner.indexOf('|', 1);
    if (pipe === -1) return `${original.slice(0, open)}${link}]]`;
    const escaped = inner.charAt(pipe - 1) === '\\';
    return `${original.slice(0, open)}${link}${inner.slice(escaped ? pipe - 1 : pipe)}]]`;
  }
  const labelStart = original.startsWith('!') ? 2 : 1;
  if (original.charAt(labelStart - 1) !== '[') return null;
  let depth = 1;
  let labelEnd = -1;
  for (let index = labelStart; index < original.length; index++) {
    const char = original.charAt(index);
    if (char === '\\') index++;
    else if (char === '[') depth++;
    else if (char === ']' && --depth === 0) {
      labelEnd = index;
      break;
    }
  }
  if (labelEnd === -1 || original.charAt(labelEnd + 1) !== '(' || !original.endsWith(')')) return null;
  const rest = original.slice(labelEnd + 2, -1);
  const lead = /^\s*/.exec(rest)?.[0] ?? '';
  const destination = rest.slice(lead.length);
  if (destination.startsWith('<')) {
    const close = destination.indexOf('>');
    if (close === -1) return null;
    return `${original.slice(0, labelEnd + 2)}${lead}<${link}>${destination.slice(close + 1)})`;
  }
  // The destination ends at the first blank; a title in quotes may follow.
  const end = destination.search(/\s/);
  const tail = end === -1 ? '' : destination.slice(end);
  return `${original.slice(0, labelEnd + 2)}${lead}${encodeLinkUrl(link)}${tail})`;
}

/** The links and embeds of the body whose recorded position really holds their text. */
function bodyReferences(text: string, cache: CachedMetadata): ReferenceCache[] {
  const refs: ReferenceCache[] = [...(cache.links ?? []), ...(cache.embeds ?? [])];
  return refs.filter((ref) => text.slice(ref.position.start.offset, ref.position.end.offset) === ref.original);
}

/** Edits for every body reference `decide` returns a new link text (path plus subpath) for. */
export function planEdits(text: string, cache: CachedMetadata, decide: (ref: ReferenceCache, wikilink: boolean) => string | null): LinkEdit[] {
  const edits: LinkEdit[] = [];
  for (const ref of bodyReferences(text, cache)) {
    const link = decide(ref, isWikilink(ref.original));
    if (link === null || link === ref.link) continue;
    const next = retargetOriginal(ref.original, link);
    if (next !== null && next !== ref.original) edits.push({ start: ref.position.start.offset, end: ref.position.end.offset, text: next });
  }
  return edits.sort((a, b) => a.start - b.start);
}

export interface MoveContext {
  /** The whole text of the note a piece is taken out of, before the change. */
  text: string;
  /** The metadata of exactly `text`. */
  cache: CachedMetadata;
  /** The range that leaves the note. */
  from: number;
  to: number;
  /**
   * Where the kept content starts when the range opens with a heading line that becomes the new
   * note's title instead of moving along; equal to `from` otherwise.
   */
  contentFrom: number;
  sourcePath: string;
  targetPath: string;
  /** Whether a link path written in the note at `fromPath` leads to the source note. */
  pointsToSource(linkpath: string, fromPath: string): boolean;
  /** The link text for the file at `toPath` when written in the note at `fromPath`. */
  linktext(toPath: string, fromPath: string, wikilink: boolean): string;
}

/** What happens to the heading or block a subpath of the source note names. */
export type Fate = 'stays' | 'moves' | 'title';

export function fateOf(context: MoveContext, subpath: string): Fate {
  if (subpath === '') return 'stays';
  const resolved = resolveSubpath(context.cache, subpath);
  if (!resolved) return 'stays';
  if (resolved.type === 'block') {
    // A block is where its id is written, which is at its end: that is what a link needs to find.
    const end = resolved.end?.offset ?? resolved.start.offset;
    return end > context.contentFrom && end <= context.to ? 'moves' : 'stays';
  }
  const offset = resolved.start.offset;
  if (offset < context.from || offset >= context.to) return 'stays';
  return offset < context.contentFrom ? 'title' : 'moves';
}

function leadsToSource(context: MoveContext, path: string, fromPath: string): boolean {
  return path === '' ? fromPath === context.sourcePath : context.pointsToSource(path, fromPath);
}

/**
 * The text that arrives in the target note: the kept content of the range, with its links into
 * the source note rewritten for their new home. A same-note link to something that stayed behind
 * now names the source note; a link to something that moved along becomes a same-note link.
 */
export function movedText(context: MoveContext): string {
  const start = context.contentFrom;
  const edits = planEdits(context.text, context.cache, (ref, wikilink) => {
    if (ref.position.start.offset < start || ref.position.end.offset > context.to) return null;
    const { path, subpath } = parseLinktext(ref.link);
    if (subpath === '' || !leadsToSource(context, path, context.sourcePath)) return null;
    const fate = fateOf(context, subpath);
    if (fate === 'moves') return path === '' ? null : subpath;
    if (fate === 'title') return context.linktext(context.targetPath, context.targetPath, wikilink);
    return path === '' ? context.linktext(context.sourcePath, context.targetPath, wikilink) + subpath : null;
  });
  const shifted = edits.map((edit) => ({ start: edit.start - start, end: edit.end - start, text: edit.text }));
  return applyEdits(context.text.slice(start, context.to), shifted);
}

/**
 * Edits for a note that may link to headings or blocks that moved: the part of the source note
 * that stays (`notePath === sourcePath`, references inside the moved range are skipped) or any
 * other note. `text` and `cache` are that note's.
 */
export function followEdits(context: MoveContext, notePath: string, text: string, cache: CachedMetadata): LinkEdit[] {
  const own = notePath === context.sourcePath;
  return planEdits(text, cache, (ref, wikilink) => {
    if (own && ref.position.start.offset >= context.from && ref.position.end.offset <= context.to) return null;
    const { path, subpath } = parseLinktext(ref.link);
    if (subpath === '' || !leadsToSource(context, path, notePath)) return null;
    const fate = fateOf(context, subpath);
    if (fate === 'stays') return null;
    return context.linktext(context.targetPath, notePath, wikilink) + (fate === 'title' ? '' : subpath);
  });
}

export interface HeadingSection {
  /** Start of the heading line. */
  from: number;
  /** Start of the next heading of the same or a higher level, or the end of the note. */
  to: number;
  /** Start of the content below the heading line. */
  contentFrom: number;
  heading: string;
  level: number;
}

/** The section of the heading whose line holds `offset`, or of the closest heading above it. */
export function headingSectionAt(text: string, cache: CachedMetadata, offset: number): HeadingSection | null {
  const headings = cache.headings ?? [];
  const lineEnd = text.indexOf('\n', offset);
  const limit = lineEnd === -1 ? text.length : lineEnd;
  let index = -1;
  for (let i = 0; i < headings.length; i++) {
    if ((headings[i] as (typeof headings)[number]).position.start.offset <= limit) index = i;
  }
  const heading = headings[index];
  if (!heading) return null;
  const lineStart = text.lastIndexOf('\n', heading.position.start.offset - 1) + 1;
  let to = text.length;
  for (let i = index + 1; i < headings.length; i++) {
    const next = headings[i] as (typeof headings)[number];
    if (next.level <= heading.level) {
      to = text.lastIndexOf('\n', next.position.start.offset - 1) + 1;
      break;
    }
  }
  const afterLine = text.indexOf('\n', heading.position.end.offset);
  const contentFrom = afterLine === -1 || afterLine >= to ? to : afterLine + 1;
  return { from: lineStart, to, contentFrom, heading: heading.heading, level: heading.level };
}

/** Whether the line holding `offset` is a heading line. */
export function isHeadingLine(text: string, cache: CachedMetadata, offset: number): boolean {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = text.indexOf('\n', offset);
  const end = lineEnd === -1 ? text.length : lineEnd;
  return (cache.headings ?? []).some((heading) => heading.position.start.offset >= lineStart && heading.position.start.offset <= end);
}
