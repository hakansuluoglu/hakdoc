import type * as O from 'obsidian';

/*
 * Text matching for suggesters (quick switcher, command palette, plugin modals).
 *
 * The reference algorithm is not specified anywhere public; only the result shape is
 * (`{ score, matches: [start, end][] }`, `end` exclusive, UTF-16 offsets into the searched text).
 * The scoring below is our own. Contract: within one query, a higher score is a better match, and
 * `sortSearchResults` orders best first. Scores of different queries are not comparable.
 *
 * Comparison is case-insensitive and ignores diacritics ("ogrenci" finds "Öğrenci", "sinif" finds
 * "sınıf"); a character that is spelled as it was typed gets a small bonus so the exact spelling
 * still wins. "Spelled as typed" means the same letter with the same diacritics, and the same case
 * when the query character is a capital. A lower-case query character states no case (queries are
 * typed in lower case, file names start with capitals), so "not" finds "Not" and "not" equally
 * exact and the shorter name wins; `ı` counts `I` as its capital and `i` counts both `I` and `İ`.
 *
 * Text is matched by character, not by code unit: a letter followed by combining diacritics ("ö"
 * stored as "o" + U+0308, which is how macOS hands over file names created in Finder) is one
 * character, equal to its composed form in the query and in the text. Scores do not depend on which
 * of the two forms a text is stored in. Reported ranges are offsets into the text as given, and a
 * range always takes a letter's diacritics along. Only marks that are diacritics are joined this
 * way: the Latin/Greek/Cyrillic block U+0300-U+036F, and any mark that composes with its letter
 * into one character (Japanese voiced kana). Marks that are letters in their own right, such as
 * Devanagari or Thai vowel signs, stay separate characters and must match.
 *
 * Fuzzy search (`prepareFuzzySearch`)
 *   The query is split at whitespace. Every word must match (in any order); a word matches when
 *   its characters occur in the text in order, not necessarily adjacent. For each word the best
 *   alignment is found by dynamic programming over these terms:
 *     +1.00  per matched character
 *     +1.00  when the match continues directly after the previous matched character
 *     +0.90  at the very start of the text or right after a path separator (`/`, `\`)
 *     +0.80  at the start of a word (after space, `-`, `_`, `.`, `,` and similar punctuation)
 *     +0.70  at a camelCase hump or where a digit run starts
 *     +0.05  when the character is spelled as typed (see above)
 *     -0.005 per text character before the first match (leading gap)
 *     -0.02  per text character skipped between two matches (inner gap)
 *     -0.005 per text character after the last match (trailing gap)
 *   The trailing and leading gaps are what make the shorter of two otherwise equal targets win.
 *   The result's score is the sum over the words; `matches` are the matched characters merged
 *   into ranges.
 *
 * Simple search (`prepareSimpleSearch`)
 *   The query is split at whitespace. Every word must occur as a contiguous substring. Each word
 *   scores its length, plus the best start bonus (text start / path / word start, as above) among
 *   its occurrences; unmatched text costs 0.005 per character. `matches` lists every occurrence
 *   of every word, merged where they touch or overlap.
 *
 * An empty (or all-whitespace) query matches every text with score 0 and no ranges, which is what
 * a suggester needs to show its full list before the user types.
 */

const SCORE_MATCH = 1;
const BONUS_CONSECUTIVE = 1;
const BONUS_PATH_START = 0.9;
const BONUS_WORD_START = 0.8;
const BONUS_HUMP = 0.7;
const BONUS_EXACT = 0.05;
const GAP_LEADING = 0.005;
const GAP_INNER = 0.02;
const GAP_TRAILING = 0.005;

/** Above this many DP cells a fuzzy word falls back to a greedy left-to-right alignment. */
const MAX_DP_CELLS = 250_000;

const foldCache = new Map<string, string>();
const COMBINING_MARKS = /^\p{M}+$/u;

/**
 * Case- and diacritic-insensitive form of one UTF-16 code unit, always exactly one code unit long
 * so that offsets into the folded text are offsets into the original ("İ".toLowerCase() is two
 * units long, which would shift every later match).
 */
function foldUnit(unit: string): string {
  const code = unit.charCodeAt(0);
  if (code < 0x80) return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : unit;
  let folded = foldCache.get(unit);
  if (folded === undefined) {
    folded = computeFold(unit, code);
    foldCache.set(unit, folded);
  }
  return folded;
}

function computeFold(unit: string, code: number): string {
  // Surrogate halves cannot be normalised on their own.
  if (code >= 0xd800 && code <= 0xdfff) return unit;
  // Dotless i has no decomposition; without this "sinif" would not find "sınıf".
  if (unit === 'ı') return 'i';
  const decomposed = unit.toLowerCase().normalize('NFD');
  if (decomposed.length === 1) return decomposed;
  const base = decomposed.charAt(0);
  // Only letter + combining marks reduces to the letter (Hangul also decomposes, into letters).
  if (COMBINING_MARKS.test(decomposed.slice(1)) && !COMBINING_MARKS.test(base)) return base;
  const lower = unit.toLowerCase();
  return lower.length === 1 ? lower : unit;
}

function fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += foldUnit(text.charAt(i));
  return out;
}

const HAS_MARK = /\p{M}/u;
const markCache = new Map<string, boolean>();

/** Whether the code unit is a combining mark. */
function isMark(unit: string): boolean {
  // Nothing below U+0300 is a mark; this keeps the common case off the cache.
  if (unit.charCodeAt(0) < 0x300) return false;
  let mark = markCache.get(unit);
  if (mark === undefined) {
    mark = COMBINING_MARKS.test(unit);
    markCache.set(unit, mark);
  }
  return mark;
}

const composeCache = new Map<string, boolean>();

/**
 * Whether the mark at `at` is a diacritic of the character that started at `start`, to be ignored
 * with it, rather than a letter of its own (a Devanagari or Thai vowel sign is a mark too).
 */
function joinsCharacter(text: string, start: number, at: number): boolean {
  const code = text.charCodeAt(at);
  // Combining Diacritical Marks: accents for Latin, Greek and Cyrillic letters.
  if (code >= 0x300 && code <= 0x36f) return true;
  // Elsewhere only what composes with its letter into one character, as "か" + U+3099 gives "が".
  const cluster = text.slice(start, at + 1);
  let composes = composeCache.get(cluster);
  if (composes === undefined) {
    composes = cluster.normalize('NFC').length === 1;
    composeCache.set(cluster, composes);
  }
  return composes;
}

/**
 * A text split into characters for matching. A character is one UTF-16 code unit together with the
 * combining diacritics that follow it; every index below is a character index.
 */
interface Prepared {
  /** Case- and diacritic-insensitive form: one code unit per character. */
  folded: string;
  /** The characters without their diacritics, in the case they were written in. */
  bases: string;
  /** The characters as written; one with diacritics is composed (NFC) so both storage forms compare equal. */
  spelled: ArrayLike<string>;
  /** Where each character starts in the text, then the text's length; `null` when every character is one code unit. */
  offsets: Int32Array | null;
}

function prepare(text: string): Prepared {
  if (!HAS_MARK.test(text)) return { folded: fold(text), bases: text, spelled: text, offsets: null };
  let bases = '';
  const spelled: string[] = [];
  const offsets: number[] = [];
  let start = 0;
  while (start < text.length) {
    // A mark that joins nothing (at the very start, or a letter-like mark) is a character of its own.
    let end = start + 1;
    while (end < text.length && isMark(text.charAt(end)) && joinsCharacter(text, start, end)) end++;
    bases += text.charAt(start);
    spelled.push(end - start === 1 ? text.charAt(start) : text.slice(start, end).normalize('NFC'));
    offsets.push(start);
    start = end;
  }
  offsets.push(text.length);
  return { folded: fold(bases), bases, spelled, offsets: Int32Array.from(offsets) };
}

/** Character ranges to offsets into the text as it was given. */
function toTextOffsets(ranges: O.SearchMatches, offsets: Int32Array | null): O.SearchMatches {
  if (!offsets) return ranges;
  return ranges.map(([start, end]): O.SearchMatchPart => [offsets[start] ?? 0, offsets[end] ?? 0]);
}

/**
 * Whether the text character is spelled the way the query character was typed: identical, or the
 * capital of a lower-case query character (which states no case). Turkish pairs the letters as
 * i/İ and ı/I; `I` also stays the capital of `i`, as everywhere else.
 */
function spelledAsTyped(typed: string, written: string): boolean {
  if (typed === written) return true;
  if (written === 'I') return typed === 'i' || typed === 'ı';
  if (written === 'İ') return typed === 'i';
  // Never true for a capital `typed`: lower-casing cannot produce a capital.
  return written.toLowerCase() === typed;
}

function splitWords(query: string): string[] {
  return query.split(/\s+/).filter((word) => word.length > 0);
}

function isUpper(ch: string): boolean {
  return ch !== ch.toLowerCase();
}

function isLower(ch: string): boolean {
  return ch !== ch.toUpperCase();
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

const WORD_SEPARATORS = new Set(' \t\n\r-_.,;:!?()[]{}<>"\'`|#@&+=*~^%$');

/** Bonus for a match starting at `index`, from what kind of boundary precedes it. */
function startBonus(text: string, index: number): number {
  if (index === 0) return BONUS_PATH_START;
  const prev = text.charAt(index - 1);
  if (prev === '/' || prev === '\\') return BONUS_PATH_START;
  if (WORD_SEPARATORS.has(prev)) return BONUS_WORD_START;
  const cur = text.charAt(index);
  if (isLower(prev) && isUpper(cur)) return BONUS_HUMP;
  if (isDigit(cur) && !isDigit(prev)) return BONUS_HUMP;
  return 0;
}

interface WordMatch {
  score: number;
  /** Index in the text of each matched query character, ascending. */
  positions: number[];
}

/** Module-level scratch space for the DP tables, grown on demand. */
let bestEndingHere = new Float64Array(0);
let bestSoFar = new Float64Array(0);

function isSubsequence(word: string, text: string): boolean {
  let from = 0;
  for (let i = 0; i < word.length; i++) {
    const at = text.indexOf(word.charAt(i), from);
    if (at === -1) return false;
    from = at + 1;
  }
  return true;
}

function charScore(typed: ArrayLike<string>, written: ArrayLike<string>, i: number, j: number, bonuses: Float64Array): number {
  const exact = spelledAsTyped(typed[i] as string, written[j] as string) ? BONUS_EXACT : 0;
  return SCORE_MATCH + (bonuses[j] ?? 0) + exact;
}

/**
 * Best alignment of one query word in a text. `word` and `folded` are the folded forms that are
 * compared, `typed` and `written` the same characters as spelled. All indices are character indices.
 */
function fuzzyWord(
  word: string,
  typed: ArrayLike<string>,
  written: ArrayLike<string>,
  folded: string,
  bonuses: Float64Array,
): WordMatch | null {
  const m = word.length;
  const n = folded.length;
  if (m > n || !isSubsequence(word, folded)) return null;
  if (m * n > MAX_DP_CELLS) return greedyWord(word, typed, written, folded, bonuses);

  // D[i][j]: best score of aligning word[0..i] with word[i] matched exactly at text[j].
  // M[i][j]: best score of aligning word[0..i] within text[0..j].
  if (bestEndingHere.length < m * n) {
    bestEndingHere = new Float64Array(m * n);
    bestSoFar = new Float64Array(m * n);
  }
  const D = bestEndingHere;
  const M = bestSoFar;
  const NONE = -Infinity;

  for (let i = 0; i < m; i++) {
    const ch = word.charAt(i);
    const row = i * n;
    const prevRow = row - n;
    let running = NONE;
    for (let j = 0; j < n; j++) {
      let here = NONE;
      if (folded.charAt(j) === ch) {
        const own = charScore(typed, written, i, j, bonuses);
        if (i === 0) {
          here = own - j * GAP_LEADING;
        } else if (j > 0) {
          const viaGap = M[prevRow + j - 1] ?? NONE;
          const viaRun = (D[prevRow + j - 1] ?? NONE) + BONUS_CONSECUTIVE;
          here = own + Math.max(viaGap, viaRun);
        }
      }
      D[row + j] = here;
      // Carrying a result one character further means that character is skipped.
      running = Math.max(here, running - (i === m - 1 ? GAP_TRAILING : GAP_INNER));
      M[row + j] = running;
    }
  }

  const score = M[(m - 1) * n + n - 1] ?? NONE;
  if (score === NONE) return null;

  // Walk back from the end, taking for each word character the rightmost cell that is on an optimal path.
  const positions = new Array<number>(m);
  let mustMatch = false;
  let j = n - 1;
  for (let i = m - 1; i >= 0; i--) {
    const row = i * n;
    for (; j >= 0; j--) {
      const here = D[row + j] ?? NONE;
      if (here !== NONE && (mustMatch || here === M[row + j])) {
        // If this cell was reached by continuing a run, the previous character sits right before it.
        mustMatch =
          i > 0 &&
          j > 0 &&
          (D[row - n + j - 1] ?? NONE) + BONUS_CONSECUTIVE >= (M[row - n + j - 1] ?? NONE);
        positions[i] = j;
        j--;
        break;
      }
    }
  }
  return { score, positions };
}

/** Linear-time stand-in for very long texts: first possible position for each character. */
function greedyWord(
  word: string,
  typed: ArrayLike<string>,
  written: ArrayLike<string>,
  folded: string,
  bonuses: Float64Array,
): WordMatch {
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (let i = 0; i < word.length; i++) {
    const at = folded.indexOf(word.charAt(i), from);
    score += charScore(typed, written, i, at, bonuses);
    if (i === 0) score -= at * GAP_LEADING;
    else if (at === from) score += BONUS_CONSECUTIVE;
    else score -= (at - from) * GAP_INNER;
    positions.push(at);
    from = at + 1;
  }
  score -= (folded.length - from) * GAP_TRAILING;
  return { score, positions };
}

/** Sorts ranges and merges those that touch or overlap. */
function mergeRanges(ranges: O.SearchMatchPart[]): O.SearchMatches {
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: O.SearchMatches = [];
  for (const [start, end] of ranges) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

function computeBonuses(text: string): Float64Array {
  const bonuses = new Float64Array(text.length);
  for (let j = 0; j < text.length; j++) bonuses[j] = startBonus(text, j);
  return bonuses;
}

interface PreparedText extends Prepared {
  bonuses: Float64Array;
}

/**
 * A suggester searches the same few thousand texts again on every keystroke; splitting and folding
 * them is most of the cost of a search that ends up matching nothing. So the prepared form of
 * short texts is kept, up to a bound.
 *
 * A full store keeps what it has: the next keystroke asks for the same texts in the same order, so
 * emptying it would make every one of them a miss again (a vault of 5,000 notes in folders, with
 * their aliases, is already more texts than the first bound of 12,000 held, and ranking it took
 * ten times as long). It is emptied only after misses have kept coming for several times its
 * size, which means its content is no longer what is being asked for.
 */
const preparedTexts = new Map<string, PreparedText>();
const PREPARED_TEXTS_MAX = 24_000;
const PREPARED_TEXT_MAX_LENGTH = 300;
const STALE_AFTER_MISSES = 4 * PREPARED_TEXTS_MAX;
let missesWhileFull = 0;

function prepareText(text: string): PreparedText {
  const known = preparedTexts.get(text);
  if (known) return known;
  const prepared = prepare(text);
  const entry: PreparedText = { ...prepared, bonuses: computeBonuses(prepared.bases) };
  if (text.length > PREPARED_TEXT_MAX_LENGTH) return entry;
  if (preparedTexts.size >= PREPARED_TEXTS_MAX) {
    if (++missesWhileFull < STALE_AFTER_MISSES) return entry;
    preparedTexts.clear();
    missesWhileFull = 0;
  }
  preparedTexts.set(text, entry);
  return entry;
}

/** Whether the prepared form of `text` is being kept. For tests. */
export function isTextPrepared(text: string): boolean {
  return preparedTexts.has(text);
}

export function prepareFuzzySearch(query: string): (text: string) => O.SearchResult | null {
  const words = splitWords(String(query ?? '')).map(prepare);

  return (text: string): O.SearchResult | null => {
    if (words.length === 0) return { score: 0, matches: [] };
    const { folded, spelled, offsets, bonuses } = prepareText(String(text ?? ''));
    let score = 0;
    const ranges: O.SearchMatchPart[] = [];
    for (const word of words) {
      const match = fuzzyWord(word.folded, word.spelled, spelled, folded, bonuses);
      if (!match) return null;
      score += match.score;
      for (const position of match.positions) ranges.push([position, position + 1]);
    }
    return { score, matches: toTextOffsets(mergeRanges(ranges), offsets) };
  };
}

export function prepareSimpleSearch(query: string): (text: string) => O.SearchResult | null {
  const words = splitWords(String(query ?? '')).map((word) => prepare(word).folded);

  return (text: string): O.SearchResult | null => {
    if (words.length === 0) return { score: 0, matches: [] };
    const { folded, bases, offsets } = prepare(String(text ?? ''));
    let score = 0;
    const ranges: O.SearchMatchPart[] = [];
    for (const word of words) {
      let at = folded.indexOf(word);
      if (at === -1) return null;
      let bonus = 0;
      while (at !== -1) {
        ranges.push([at, at + word.length]);
        bonus = Math.max(bonus, startBonus(bases, at));
        at = folded.indexOf(word, at + word.length);
      }
      score += word.length * SCORE_MATCH + bonus;
    }
    const matches = mergeRanges(ranges);
    let covered = 0;
    for (const [start, end] of matches) covered += end - start;
    score -= (folded.length - covered) * GAP_TRAILING;
    return { score, matches: toTextOffsets(matches, offsets) };
  };
}

/** Orders the containers best match first, in place. Equal scores keep their relative order. */
export function sortSearchResults(results: O.SearchResultContainer[]): void {
  results.sort((a, b) => b.match.score - a.match.score);
}

/**
 * Appends `text` to `el`, wrapping each matched range in `span.suggestion-highlight`.
 * `offset` is added to every range first (used when `text` is a slice of what was searched);
 * ranges that end up outside the text are clipped or dropped.
 */
export function renderMatches(el: HTMLElement | DocumentFragment, text: string, matches: O.SearchMatches | null, offset?: number): void {
  text = String(text ?? '');
  const doc = el.ownerDocument ?? document;
  const appendText = (from: number, to: number): void => {
    if (to > from) el.appendChild(doc.createTextNode(text.slice(from, to)));
  };

  if (!matches || matches.length === 0) {
    appendText(0, text.length);
    return;
  }

  const shift = offset ?? 0;
  const ordered = matches.slice().sort((a, b) => a[0] - b[0]);
  let position = 0;
  for (const [rawStart, rawEnd] of ordered) {
    const start = Math.max(rawStart + shift, position);
    const end = Math.min(rawEnd + shift, text.length);
    if (end <= start) continue;
    appendText(position, start);
    const span = doc.createElement('span');
    span.className = 'suggestion-highlight';
    span.textContent = text.slice(start, end);
    el.appendChild(span);
    position = end;
  }
  appendText(position, text.length);
}

export function renderResults(el: HTMLElement, text: string, result: O.SearchResult, offset?: number): void {
  renderMatches(el, text, result.matches, offset);
}
