// Ranking for the quick switcher. Pure: it sees plain candidates, not the app, so the order the
// user gets can be pinned down in unit tests.
import type { SearchMatches, SearchResult } from 'obsidian';
import { prepareFuzzySearch } from '@obsidian/base/search';

export type CandidateKind = 'file' | 'alias' | 'unresolved';

export interface Candidate {
  kind: CandidateKind;
  /** Path of the file; for `unresolved` the link text that points nowhere yet. */
  path: string;
  /**
   * The text that is searched and shown: a note's path without `.md`, another file's full path,
   * the alias, or the unresolved link text.
   */
  text: string;
  /** Where the file name starts inside `text` (0 for aliases and unresolved links). */
  nameStart: number;
  /** Position in the list of recently opened files, 0 = most recent; absent when not recent. */
  recency?: number;
  /** Matches the user's "excluded files" patterns: still findable, ranked after everything else. */
  ignored?: boolean;
  mtime: number;
  /** The file name part of `text` and its folded form, kept after the first keystroke that needed them. */
  name?: string;
  plain?: string;
}

export interface Ranked {
  candidate: Candidate;
  score: number;
  /** Ranges in `candidate.text`. */
  matches: SearchMatches;
}

/** A match that falls inside the file name beats one that needs the folders. */
const NAME_BONUS = 2;
/** At most this much for the most recently opened file: enough to break near-ties, never to beat a clearly better match. */
const RECENCY_BONUS = 0.6;
const RECENCY_WINDOW = 10;
/** Unresolved links are offered, but an existing note with the same score comes first. */
const UNRESOLVED_PENALTY = 0.5;
/** Typing a name in full must put that very note first, whatever was opened recently. */
const EXACT_BONUS = 1;
const IGNORED_PENALTY = 1000;

function shift(matches: SearchMatches, by: number): SearchMatches {
  return by === 0 ? matches : matches.map(([start, end]): [number, number] => [start + by, end + by]);
}

function match(candidate: Candidate, search: (text: string) => SearchResult | null): { score: number; matches: SearchMatches } | null {
  if (candidate.nameStart > 0) {
    // The same string object on every keystroke: the matcher keeps what it prepared for it.
    candidate.name ??= candidate.text.slice(candidate.nameStart);
    const inName = search(candidate.name);
    if (inName) return { score: inName.score + NAME_BONUS, matches: shift(inName.matches, candidate.nameStart) };
    return search(candidate.text);
  }
  const result = search(candidate.text);
  // A text without folders is all name; without this, files in folders would always win.
  return result ? { score: result.score + NAME_BONUS, matches: result.matches } : null;
}

/** Lower case without diacritics: what the fuzzy matcher treats as equal. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase().trim();
}

function compareText(a: Candidate, b: Candidate): number {
  return a.text.length - b.text.length || a.text.localeCompare(b.text);
}

/** What an empty query shows: recently opened files in order, then the rest, newest first. */
export function rankEmpty(candidates: Candidate[], limit: number): Ranked[] {
  const files = candidates.filter((candidate) => candidate.kind === 'file' && !candidate.ignored);
  files.sort((a, b) => {
    const ra = a.recency ?? Infinity;
    const rb = b.recency ?? Infinity;
    if (ra !== rb) return ra - rb;
    return b.mtime - a.mtime || compareText(a, b);
  });
  return files.slice(0, limit).map((candidate) => ({ candidate, score: 0, matches: [] }));
}

export function rank(query: string, candidates: Candidate[], limit: number): Ranked[] {
  if (query.trim() === '') return rankEmpty(candidates, limit);
  const search = prepareFuzzySearch(query);
  const typed = plain(query);
  const out: Ranked[] = [];
  for (const candidate of candidates) {
    const found = match(candidate, search);
    if (!found) continue;
    let score = found.score;
    // Folded once per candidate, not once per keystroke.
    candidate.plain ??= plain(candidate.text.slice(candidate.nameStart));
    if (candidate.plain === typed) score += EXACT_BONUS;
    if (candidate.recency !== undefined && candidate.recency < RECENCY_WINDOW) score += RECENCY_BONUS * (1 - candidate.recency / RECENCY_WINDOW);
    if (candidate.kind === 'unresolved') score -= UNRESOLVED_PENALTY;
    if (candidate.ignored) score -= IGNORED_PENALTY;
    out.push({ candidate, score, matches: found.matches });
  }
  out.sort((a, b) => b.score - a.score || compareText(a.candidate, b.candidate));
  return out.slice(0, limit);
}

export interface HeadingCandidate {
  path: string;
  /** Path as shown (a note's path without `.md`). */
  fileText: string;
  heading: string;
  level: number;
  line: number;
  /** Rank of the file among the files the query's file part matched, 0 = best. */
  fileRank: number;
}

export interface RankedHeading {
  candidate: HeadingCandidate;
  score: number;
  /** Ranges in `candidate.heading`. */
  matches: SearchMatches;
}

/** Headings of the chosen files; an empty heading query lists them in document order, file by file. */
export function rankHeadings(query: string, headings: HeadingCandidate[], limit: number): RankedHeading[] {
  if (query.trim() === '') return headings.slice(0, limit).map((candidate) => ({ candidate, score: 0, matches: [] }));
  const search = prepareFuzzySearch(query);
  const out: RankedHeading[] = [];
  for (const candidate of headings) {
    const found = search(candidate.heading);
    if (!found) continue;
    // The file the user named most precisely wins among equal headings.
    out.push({ candidate, score: found.score - candidate.fileRank * 0.05, matches: found.matches });
  }
  out.sort((a, b) => b.score - a.score || a.candidate.fileRank - b.candidate.fileRank || a.candidate.line - b.candidate.line);
  return out.slice(0, limit);
}

/** Splits `note#heading` at the first `#`; `null` when the query does not ask for headings. */
export function splitHeadingQuery(query: string): { file: string; heading: string } | null {
  const at = query.indexOf('#');
  if (at === -1) return null;
  return { file: query.slice(0, at).trim(), heading: query.slice(at + 1).trim() };
}

/**
 * The note a query would create: its vault path. `null` when the query cannot be a file name.
 * A query with a `/` is taken from the vault root; a bare name goes to `folder` (the configured
 * place for new notes).
 */
export function pathToCreate(query: string, folder: string): string | null {
  let name = query.trim().replace(/\\/g, '/');
  if (name.toLowerCase().endsWith('.md')) name = name.slice(0, -3);
  const segments = name.split('/').map((segment) => segment.trim());
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  // Characters no file system we sync with accepts, and the ones that would break links to the note.
  if (/[\\:*?"<>|#^[\]]/.test(segments.join(''))) return null;
  if (segments.some((segment) => segment.startsWith('.'))) return null;
  // A longer name is refused by the disk only after the note is open on screen and never saved.
  if (segments.some((segment, index) => byteLength(segment) + (index === segments.length - 1 ? 3 : 0) > MAX_NAME_BYTES)) return null;
  const relative = segments.join('/');
  const base = segments.length > 1 || folder === '' || folder === '/' ? relative : `${folder}/${relative}`;
  return `${base}.md`;
}

/** What the file systems a vault lives on (APFS, ext4, exFAT) accept for one name, in UTF-8 bytes. */
const MAX_NAME_BYTES = 255;

function byteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    // A surrogate pair is one character of four bytes: two per half.
    else if (code >= 0xd800 && code <= 0xdfff) bytes += 2;
    else bytes += 3;
  }
  return bytes;
}

/**
 * The file a note at `path` would collide with, compared without letter case: the vault may live
 * on a file system that takes `welcome.md` and `Welcome.md` for the same file. `null` when free.
 */
export function existingFilePath(path: string, candidates: readonly Candidate[]): string | null {
  const lower = path.toLowerCase();
  for (const candidate of candidates) {
    if (candidate.kind === 'file' && candidate.path.toLowerCase() === lower) return candidate.path;
  }
  return null;
}
