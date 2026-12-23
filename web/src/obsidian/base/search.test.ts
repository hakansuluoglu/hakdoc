import { describe, expect, it } from 'vitest';
import type * as O from 'obsidian';
import { isTextPrepared, prepareFuzzySearch, prepareSimpleSearch, renderMatches, renderResults, sortSearchResults } from './search';

function score(search: (text: string) => O.SearchResult | null, text: string): number {
  const result = search(text);
  if (!result) throw new Error(`expected "${text}" to match`);
  return result.score;
}

/** The matched pieces of `text`, for readable assertions. */
function matched(text: string, result: O.SearchResult | null): string[] {
  return (result?.matches ?? []).map(([start, end]) => text.slice(start, end));
}

describe('prepareFuzzySearch', () => {
  it('returns { score, matches } with end-exclusive ranges, or null', () => {
    const search = prepareFuzzySearch('hel');
    const result = search('Hello, world');
    expect(result).toEqual({ score: expect.any(Number), matches: [[0, 3]] });
    expect(search('world')).toBeNull();
  });

  it('matches characters in order, not necessarily adjacent, and merges adjacent ones into ranges', () => {
    const search = prepareFuzzySearch('dnote');
    const text = 'daily notes';
    expect(matched(text, search(text))).toEqual(['d', 'note']);
    expect(prepareFuzzySearch('ba')('ab')).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(prepareFuzzySearch('README')('readme.md')?.matches).toEqual([[0, 6]]);
    expect(prepareFuzzySearch('readme')('README.md')?.matches).toEqual([[0, 6]]);
  });

  it('ranks a consecutive match above a scattered one', () => {
    const search = prepareFuzzySearch('abc');
    expect(score(search, 'xabcx')).toBeGreaterThan(score(search, 'axbxcx'));
  });

  it('ranks a word-start match above a mid-word match', () => {
    const search = prepareFuzzySearch('bar');
    expect(score(search, 'foo bar')).toBeGreaterThan(score(search, 'foobar'));
    expect(score(search, 'notes/bar')).toBeGreaterThan(score(search, 'notesxbar'));
    expect(score(search, 'fooBar')).toBeGreaterThan(score(search, 'foobar'));
  });

  it('prefers the alignment on word starts when several exist', () => {
    const text = 'a sunny Sunday note';
    // "sn": the S of "Sunday" + n of "note" (two word starts) beats s+n inside "sunny".
    expect(prepareFuzzySearch('sn')(text)?.matches).toEqual([[8, 9], [15, 16]]);
    const dn = prepareFuzzySearch('dn')('daily dn note');
    expect(dn?.matches).toEqual([[6, 8]]);
  });

  it('lets the shorter target win a tie', () => {
    const search = prepareFuzzySearch('note');
    expect(score(search, 'note')).toBeGreaterThan(score(search, 'notebook'));
    expect(score(search, 'notebook')).toBeGreaterThan(score(search, 'notebook archive 2024'));
  });

  it('ranks an earlier match above a later one', () => {
    const search = prepareFuzzySearch('plan');
    expect(score(search, 'plan for the week')).toBeGreaterThan(score(search, 'the week plan'));
  });

  it('gives the exact spelling a small edge', () => {
    expect(score(prepareFuzzySearch('Foo'), 'Foo')).toBeGreaterThan(score(prepareFuzzySearch('Foo'), 'foo'));
    expect(score(prepareFuzzySearch('öğrenci'), 'öğrenci')).toBeGreaterThan(score(prepareFuzzySearch('ogrenci'), 'öğrenci'));
  });

  it('orders a realistic quick-switcher list sensibly', () => {
    const search = prepareFuzzySearch('proj');
    const names = ['Archive/old-reports/q3-objectives.md', 'Projects.md', 'my project notes.md', 'Projects/HakDoc.md', 'p r o j.md'];
    const ranked = names
      .map((name) => ({ name, match: search(name) }))
      .filter((entry): entry is { name: string; match: O.SearchResult } => entry.match !== null);
    sortSearchResults(ranked);
    expect(ranked.map((entry) => entry.name)).toEqual([
      'Projects.md',
      'Projects/HakDoc.md',
      'my project notes.md',
      'p r o j.md',
      'Archive/old-reports/q3-objectives.md',
    ]);
  });

  it('answers the same for a text it has prepared before, whatever the query was then', () => {
    const texts = ['Projects/Roadmap', 'Günlük Notlar', 'x'.repeat(400) + ' roadmap'];
    for (const text of texts) {
      const first = prepareFuzzySearch('road')(text);
      // Another query in between: what is kept per text must not depend on the query.
      prepareFuzzySearch('notlar gunluk')(text);
      const again = prepareFuzzySearch('road')(text);
      expect(again).toEqual(first);
      if (first && again) expect(again.matches).not.toBe(first.matches);
    }
    expect(prepareFuzzySearch('gunluk')('Günlük Notlar')?.matches).toEqual([[0, 6]]);
  });

  it('keeps what it prepared when a vault has more texts than it holds', () => {
    const search = prepareFuzzySearch('zq');
    // Names and paths of a large vault: more than the store takes.
    const texts = Array.from({ length: 30_000 }, (_, index) => `Folder ${index % 40}/Note ${index}`);
    for (const text of texts) search(text);
    // Emptying the store whenever it fills would have dropped the first texts by now, and every
    // keystroke would prepare every text again.
    expect(isTextPrepared(texts[0] as string)).toBe(true);
    expect(isTextPrepared(texts[10_000] as string)).toBe(true);
    for (const text of texts) search(text);
    expect(isTextPrepared(texts[0] as string)).toBe(true);

    // Texts that stopped being asked for do not stay for ever: another list, many times the
    // size of the store, and the old ones never again.
    for (let index = 0; index < 150_000; index++) search(`Elsewhere ${index}`);
    expect(isTextPrepared(texts[0] as string)).toBe(false);
    // The room went to the list that is being asked for now.
    let kept = 0;
    for (let index = 0; index < 150_000; index++) if (isTextPrepared(`Elsewhere ${index}`)) kept++;
    expect(kept).toBeGreaterThan(20_000);
  });

  it('requires every whitespace-separated word, in any order', () => {
    const search = prepareFuzzySearch('  notes   daily ');
    const text = 'Daily notes';
    expect(matched(text, search(text))).toEqual(['Daily', 'notes']);
    expect(search('Daily log')).toBeNull();
  });

  it('matches every text for an empty query', () => {
    expect(prepareFuzzySearch('')('anything')).toEqual({ score: 0, matches: [] });
    expect(prepareFuzzySearch('   ')('')).toEqual({ score: 0, matches: [] });
  });

  it('ignores diacritics and the Turkish dotless i', () => {
    expect(prepareFuzzySearch('ogrenci')('Öğrenci listesi')?.matches).toEqual([[0, 7]]);
    expect(prepareFuzzySearch('sinif')('Sınıf')?.matches).toEqual([[0, 5]]);
    expect(prepareFuzzySearch('ÇAĞRI')('çağrı merkezi')?.matches).toEqual([[0, 5]]);
  });

  it('keeps offsets in the original text when lower-casing would change its length', () => {
    // 'İ'.toLowerCase() is two code units long.
    expect('İ'.toLowerCase().length).toBe(2);
    expect(prepareFuzzySearch('ist')('İstanbul')?.matches).toEqual([[0, 3]]);
    expect(prepareFuzzySearch('abc')('İİabc')?.matches).toEqual([[2, 5]]);
    expect(prepareSimpleSearch('abc')('İİabc')?.matches).toEqual([[2, 5]]);
  });

  it('counts astral characters as two code units', () => {
    const text = '😀 notes';
    expect(matched(text, prepareFuzzySearch('notes')(text))).toEqual(['notes']);
    expect(prepareFuzzySearch('notes')(text)?.matches).toEqual([[3, 8]]);
  });

  it('still answers on a very long text', () => {
    const text = 'x'.repeat(200_000) + ' needle';
    const result = prepareFuzzySearch('needle')(text);
    expect(result?.matches).toEqual([[200_001, 200_007]]);
  });

  it('finds the best alignment rather than the first one', () => {
    // Greedy left-to-right would take the "a" of "data" and the "b" of "tab".
    const text = 'data tab about';
    expect(prepareFuzzySearch('abo')(text)?.matches).toEqual([[9, 12]]);
  });
});

describe('prepareFuzzySearch — scoring model', () => {
  // Independent restatement of the documented scoring, used to check the dynamic programme:
  // the reported score must equal the score of the reported positions, and no other alignment
  // may score higher.
  const SEPARATORS = new Set(' \t\n\r-_.,;:!?()[]{}<>"\'`|#@&+=*~^%$');
  const bonusAt = (text: string, j: number): number => {
    if (j === 0) return 0.9;
    const prev = text.charAt(j - 1);
    const cur = text.charAt(j);
    if (prev === '/' || prev === '\\') return 0.9;
    if (SEPARATORS.has(prev)) return 0.8;
    if (prev !== prev.toUpperCase() && cur !== cur.toLowerCase()) return 0.7;
    if (/\d/.test(cur) && !/\d/.test(prev)) return 0.7;
    return 0;
  };
  const scoreOf = (query: string, text: string, positions: number[]): number => {
    let total = 0;
    positions.forEach((j, i) => {
      // Spelled as typed: identical, or the capital of a lower-case query character.
      const typed = query.charAt(i);
      const written = text.charAt(j);
      total += 1 + bonusAt(text, j) + (typed === written || written.toLowerCase() === typed ? 0.05 : 0);
      const prev = positions[i - 1];
      if (prev === undefined) total -= j * 0.005;
      else if (j === prev + 1) total += 1;
      else total -= (j - prev - 1) * 0.02;
    });
    return total - (text.length - 1 - (positions.at(-1) ?? 0)) * 0.005;
  };
  const allAlignments = (query: string, text: string): number[][] => {
    const out: number[][] = [];
    const walk = (i: number, from: number, acc: number[]): void => {
      if (i === query.length) {
        out.push(acc);
        return;
      }
      for (let j = from; j < text.length; j++) {
        if (text.charAt(j).toLowerCase() === query.charAt(i).toLowerCase()) walk(i + 1, j + 1, [...acc, j]);
      }
    };
    walk(0, 0, []);
    return out;
  };
  // Small deterministic generator so failures are reproducible.
  let seed = 12345;
  const random = (limit: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
  const alphabet = 'abAB /-1';

  it('reports the optimal alignment and its exact score on random inputs', () => {
    for (let round = 0; round < 400; round++) {
      const text = Array.from({ length: 1 + random(12) }, () => alphabet.charAt(random(alphabet.length))).join('');
      const query = Array.from({ length: 1 + random(4) }, () => 'abAB1'.charAt(random(5))).join('');
      const result = prepareFuzzySearch(query)(text);
      const alignments = allAlignments(query, text);
      if (alignments.length === 0) {
        expect(result, `${query} in "${text}"`).toBeNull();
        continue;
      }
      const best = Math.max(...alignments.map((positions) => scoreOf(query, text, positions)));
      expect(result, `${query} in "${text}"`).not.toBeNull();
      expect(result?.score, `${query} in "${text}"`).toBeCloseTo(best, 9);
      const positions = (result?.matches ?? []).flatMap(([start, end]) =>
        Array.from({ length: end - start }, (_, k) => start + k),
      );
      expect(positions.length).toBe(query.length);
      expect(scoreOf(query, text, positions), `${query} in "${text}"`).toBeCloseTo(best, 9);
    }
  });
});

describe('prepareSimpleSearch', () => {
  it('needs every space-separated word as a substring, case-insensitively', () => {
    const search = prepareSimpleSearch('World hello');
    expect(search('Hello, world')?.matches).toEqual([[0, 5], [7, 12]]);
    expect(search('Hello there')).toBeNull();
    expect(prepareSimpleSearch('hlo')('hello')).toBeNull();
  });

  it('reports every occurrence and merges touching ranges', () => {
    expect(prepareSimpleSearch('ab')('ab abab')?.matches).toEqual([[0, 2], [3, 7]]);
    expect(prepareSimpleSearch('foo foobar')('a foobar')?.matches).toEqual([[2, 8]]);
  });

  it('scores word starts and shorter texts higher', () => {
    const search = prepareSimpleSearch('bar');
    expect(score(search, 'foo bar')).toBeGreaterThan(score(search, 'foobar!'));
    expect(score(search, 'bar')).toBeGreaterThan(score(search, 'bar and more'));
  });

  it('matches every text for an empty query', () => {
    expect(prepareSimpleSearch('')('anything')).toEqual({ score: 0, matches: [] });
  });
});

describe('sortSearchResults', () => {
  it('sorts in place, best score first, keeping the order of equal scores', () => {
    const results = [
      { id: 'a', match: { score: 1, matches: [] } },
      { id: 'b', match: { score: 3, matches: [] } },
      { id: 'c', match: { score: 1, matches: [] } },
      { id: 'd', match: { score: -2, matches: [] } },
    ];
    const same = results;
    expect(sortSearchResults(results)).toBeUndefined();
    expect(results).toBe(same);
    expect(results.map((r) => r.id)).toEqual(['b', 'a', 'c', 'd']);
  });
});

describe('renderMatches / renderResults', () => {
  it('reproduces the documented example', () => {
    const el = document.createElement('div');
    renderMatches(el, 'Hello, world', [[0, 5]]);
    expect(el.innerHTML).toBe('<span class="suggestion-highlight">Hello</span>, world');
  });

  it('appends to existing content and works on a fragment', () => {
    const el = document.createElement('div');
    el.textContent = 'x: ';
    renderMatches(el, 'abc', [[1, 2]]);
    expect(el.innerHTML).toBe('x: a<span class="suggestion-highlight">b</span>c');

    const fragment = document.createDocumentFragment();
    renderMatches(fragment, 'abc', [[0, 1], [2, 3]]);
    const host = document.createElement('div');
    host.appendChild(fragment);
    expect(host.innerHTML).toBe('<span class="suggestion-highlight">a</span>b<span class="suggestion-highlight">c</span>');
  });

  it('appends the plain text when there are no matches', () => {
    const el = document.createElement('div');
    renderMatches(el, 'a <b> c', null);
    renderMatches(el, '!', []);
    expect(el.textContent).toBe('a <b> c!');
    expect(el.children.length).toBe(0);
  });

  it('adds the offset to every range and clips what falls outside the text', () => {
    // Matches were computed on "folder/Hello world"; only the part after the slash is shown.
    const el = document.createElement('div');
    renderMatches(el, 'Hello world', [[3, 6], [7, 12], [16, 30]], -7);
    expect(el.innerHTML).toBe('<span class="suggestion-highlight">Hello</span> wor<span class="suggestion-highlight">ld</span>');
  });

  it('never emits text as markup', () => {
    const el = document.createElement('div');
    renderMatches(el, '<img src=x>', [[0, 4]]);
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toBe('<img src=x>');
  });

  it('renderResults highlights the matches of a search result', () => {
    const el = document.createElement('div');
    renderResults(el, 'Hello, world', { score: 0.5, matches: [[0, 5]] });
    expect(el.innerHTML).toBe('<span class="suggestion-highlight">Hello</span>, world');

    const shifted = document.createElement('div');
    renderResults(shifted, 'world', { score: 0.5, matches: [[7, 12]] }, -7);
    expect(shifted.innerHTML).toBe('<span class="suggestion-highlight">world</span>');
  });
});
