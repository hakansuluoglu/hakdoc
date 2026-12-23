// Unlinked mentions: places where a note's name (or one of its aliases) is written as plain text.
// DOM-free.
import { extractMetadata } from '@shared/markdown/metadata.ts';

export interface Mention {
  from: number;
  to: number;
  /** The text as written in the note. */
  text: string;
  /** The name it matched, as given. */
  name: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Stretches of a note where a name is never a mention: links, code, tags, comments, URLs. */
const SKIPPED = /!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|`[^`\n]*`|%%[\s\S]*?%%|<[^<>\n]+>|\bhttps?:\/\/\S+|(?<![\p{L}\p{N}_/])#[\p{L}\p{N}_/-]+/gu;

/** Lower-cased names without duplicates, longest first so that the longest name wins at a position. */
export function mentionNames(names: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    const key = name.toLocaleLowerCase();
    if (name === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => b.length - a.length);
}

/**
 * Whole-word, case-insensitive occurrences of any of `names` in `text` that are outside `exclude`
 * (source ranges: existing links, frontmatter, code blocks) and outside inline links, code, tags
 * and URLs.
 */
export function findMentions(text: string, names: string[], exclude: Array<[number, number]> = []): Mention[] {
  const list = mentionNames(names);
  if (list.length === 0 || text === '') return [];
  const skipped: Array<[number, number]> = exclude.slice();
  for (const match of text.matchAll(SKIPPED)) skipped.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  skipped.sort((a, b) => a[0] - b[0]);

  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  const byKey = new Map(list.map((name) => [name.toLocaleLowerCase(), name]));
  const out: Mention[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    while (cursor < skipped.length && (skipped[cursor] as [number, number])[1] <= from) cursor++;
    let inside = false;
    for (let i = cursor; i < skipped.length && (skipped[i] as [number, number])[0] < to; i++) {
      if ((skipped[i] as [number, number])[1] > from) {
        inside = true;
        break;
      }
    }
    if (inside) continue;
    out.push({ from, to, text: match[0], name: byKey.get(match[0].toLocaleLowerCase()) ?? match[0] });
  }
  return out;
}

/** Source ranges of a note's metadata in which nothing counts as a mention. */
export function excludedRanges(cache: {
  links?: Array<{ position: { start: { offset: number }; end: { offset: number } } }>;
  embeds?: Array<{ position: { start: { offset: number }; end: { offset: number } } }>;
  sections?: Array<{ type: string; position: { start: { offset: number }; end: { offset: number } } }>;
  frontmatterPosition?: { start: { offset: number }; end: { offset: number } };
} | null | undefined): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!cache) return out;
  for (const ref of cache.links ?? []) out.push([ref.position.start.offset, ref.position.end.offset]);
  for (const ref of cache.embeds ?? []) out.push([ref.position.start.offset, ref.position.end.offset]);
  for (const section of cache.sections ?? []) {
    if (section.type === 'code' || section.type === 'yaml' || section.type === 'math' || section.type === 'comment' || section.type === 'html') {
      out.push([section.position.start.offset, section.position.end.offset]);
    }
  }
  if (cache.frontmatterPosition) out.push([cache.frontmatterPosition.start.offset, cache.frontmatterPosition.end.offset]);
  return out;
}

/**
 * Mentions in a note's text as it is now, for when the index may be behind it (unsaved typing, a
 * change made elsewhere): its frontmatter, code, math and links are read from the text itself.
 */
export function findMentionsInText(text: string, names: string[]): Mention[] {
  return findMentions(text, names, excludedRanges(extractMetadata(text)));
}
