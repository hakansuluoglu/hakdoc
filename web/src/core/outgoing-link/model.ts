// The outgoing links of a note as data. DOM-free.

export interface LinkRef {
  /** Link target as written, subpath included. */
  link: string;
}

export interface OutgoingLink {
  /** Vault path of the target when it resolves, else the link path as written. */
  key: string;
  /** Path of the resolved target, or `null` for a link to a note that does not exist. */
  path: string | null;
  /** Link path without subpath, as first written. */
  linkpath: string;
  /** How many links of the note point there. */
  count: number;
}

/**
 * One entry per distinct target, in the order of first appearance, links that resolve first.
 * `resolve` maps a link path (no subpath) to the target's vault path or `null`.
 */
export function collectOutgoing(refs: LinkRef[], resolve: (linkpath: string) => string | null): OutgoingLink[] {
  const byKey = new Map<string, OutgoingLink>();
  for (const ref of refs) {
    const hash = ref.link.indexOf('#');
    const linkpath = (hash === -1 ? ref.link : ref.link.slice(0, hash)).trim();
    // A link to a heading of the note itself goes nowhere else.
    if (linkpath === '') continue;
    const path = resolve(linkpath);
    const key = path ?? `?${linkpath.toLocaleLowerCase()}`;
    const existing = byKey.get(key);
    if (existing) existing.count++;
    else byKey.set(key, { key, path, linkpath, count: 1 });
  }
  const all = Array.from(byKey.values());
  return all.filter((link) => link.path !== null).concat(all.filter((link) => link.path === null));
}

export function outgoingSignature(links: OutgoingLink[]): string {
  return links.map((link) => `${link.key}\u0001${link.count}`).join('\u0002');
}

const WORD = /[\p{L}\p{N}_]+/gu;
const FIRST_WORD = /^[\p{L}\p{N}_]+/u;

/**
 * The lower-cased words of a text: runs of the characters a mention may not touch. A name that
 * starts with such a character can only be mentioned where its first word is one of these.
 */
export function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(WORD)) out.add(match[0].toLocaleLowerCase());
  return out;
}

/** The lower-cased first word of a name, or `null` when the name starts with another character. */
export function firstWord(name: string): string | null {
  const match = FIRST_WORD.exec(name);
  return match ? match[0].toLocaleLowerCase() : null;
}

/** The line (counted from 1) each offset is on, found in one pass over the text. */
export function lineNumbers(text: string, offsets: number[]): Map<number, number> {
  const out = new Map<number, number>();
  let line = 1;
  let next = text.indexOf('\n');
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    while (next !== -1 && next < offset) {
      line++;
      next = text.indexOf('\n', next + 1);
    }
    out.set(offset, line);
  }
  return out;
}
