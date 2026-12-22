/**
 * Frontmatter helpers of the public API: locating the block in a note's text
 * and reading the reserved keys with the 1.15.1 rules (only `tags`, `aliases`
 * and `cssclasses` are honoured, matched case-insensitively; a single string
 * is one entry and is never split on commas).
 */
import type { FrontMatterInfo } from 'obsidian';

const FENCE = /^---[ \t]*$/;

/** End of the line that starts at `from`: index of its line ending and of the next line. */
function lineAt(text: string, from: number): { end: number; next: number } {
  for (let index = from; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 10) return { end: index, next: index + 1 };
    if (code === 13) return { end: index, next: text.charCodeAt(index + 1) === 10 ? index + 2 : index + 1 };
  }
  return { end: text.length, next: text.length };
}

/**
 * Finds the frontmatter block: a `---` line at offset 0 and the next `---`
 * line. `from`/`to` delimit the YAML between the fences, `contentStart` is
 * where the note's body begins.
 */
export function getFrontMatterInfo(content: string): FrontMatterInfo {
  const none: FrontMatterInfo = { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 };
  // A byte-order mark before the fence is skipped, as the parser does; offsets still count it.
  const top = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  const first = lineAt(content, top);
  if (first.next === first.end || !FENCE.test(content.slice(top, first.end))) return none;
  const from = first.next;
  let start = from;
  while (start <= content.length) {
    const line = lineAt(content, start);
    if (FENCE.test(content.slice(start, line.end))) {
      return { exists: true, frontmatter: content.slice(from, start), from, to: start, contentStart: line.next };
    }
    if (line.next === line.end) break;
    start = line.next;
  }
  return none;
}

/** The value stored under `key` (exact name, or the first key a pattern matches), or `null`. */
export function parseFrontMatterEntry(frontmatter: any | null, key: string | RegExp): any | null {
  if (frontmatter === null || typeof frontmatter !== 'object') return null;
  if (typeof key === 'string') {
    return Object.prototype.hasOwnProperty.call(frontmatter, key) ? (frontmatter[key] ?? null) : null;
  }
  for (const name of Object.keys(frontmatter)) {
    if (key.test(name)) return frontmatter[name] ?? null;
  }
  return null;
}

function stringEntries(value: unknown, numbers: boolean): string[] | null {
  const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
  if (list === null) return null;
  const out: string[] = [];
  for (const entry of list) {
    let text: string;
    if (typeof entry === 'string') text = entry.trim();
    else if (numbers && typeof entry === 'number') text = String(entry);
    else continue;
    if (text !== '') out.push(text);
  }
  return out;
}

/**
 * Reads an entry as a list of trimmed strings. A single string is a
 * one-element list; it is not split.
 */
export function parseFrontMatterStringArray(frontmatter: any | null, key: string | RegExp): string[] | null {
  return stringEntries(parseFrontMatterEntry(frontmatter, key), true);
}

/** `aliases` as non-empty strings, or `null` when the key is missing or has another type. */
export function parseFrontMatterAliases(frontmatter: any | null): string[] | null {
  return stringEntries(parseFrontMatterEntry(frontmatter, /^aliases$/i), false);
}

/**
 * `tags` as `#`-prefixed strings, or `null` when the key is missing or has
 * another type. Entries containing whitespace or a comma are not tags.
 */
export function parseFrontMatterTags(frontmatter: any | null): string[] | null {
  const entries = stringEntries(parseFrontMatterEntry(frontmatter, /^tags$/i), true);
  if (entries === null) return null;
  const out: string[] = [];
  for (const entry of entries) {
    if (/[\s,]/.test(entry)) continue;
    const tag = entry.startsWith('#') ? entry : '#' + entry;
    if (tag !== '#') out.push(tag);
  }
  return out;
}

/** `cssclasses` as class names; entries containing whitespace are ignored. */
export function parseFrontMatterCssClasses(frontmatter: any | null): string[] {
  const entries = stringEntries(parseFrontMatterEntry(frontmatter, /^cssclasses$/i), false) ?? [];
  return entries.filter((entry) => !/\s/.test(entry));
}
