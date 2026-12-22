import { describe, expect, it } from 'vitest';
import type * as O from 'obsidian';
import { prepareFuzzySearch, prepareSimpleSearch, renderMatches, sortSearchResults } from './search';

/** The highlighted pieces of `text`, in order. */
function highlighted(text: string, result: O.SearchResult | null): string[] {
  return (result?.matches ?? []).map(([start, end]) => text.slice(start, end));
}

function rank(query: string, names: string[], prepare = prepareFuzzySearch): string[] {
  const search = prepare(query);
  const found: Array<O.SearchResultContainer & { name: string }> = [];
  for (const name of names) {
    const match = search(name);
    if (match) found.push({ name, match });
  }
  sortSearchResults(found);
  return found.map((entry) => entry.name);
}

// macOS hands file names over decomposed ("ö" as "o" + U+0308) when they were created in Finder,
// while a keyboard types them composed. Both spell the same name.
const NFC = 'Öğrenci listesi.md';
const NFD = NFC.normalize('NFD');

describe('search — decomposed (NFD) text', () => {
  it('the fixture really differs between the two forms', () => {
    expect(NFD).not.toBe(NFC);
    expect(NFD.length).toBe(NFC.length + 2);
  });

  it('simple search finds a composed query in decomposed text, and the other way round', () => {
    expect(prepareSimpleSearch('öğrenci')(NFD)).not.toBeNull();
    expect(prepareSimpleSearch('ogrenci')(NFD)).not.toBeNull();
    expect(prepareSimpleSearch('öğrenci'.normalize('NFD'))(NFC)).not.toBeNull();
    expect(prepareSimpleSearch('öğrenci'.normalize('NFD'))(NFD)).not.toBeNull();
  });

  it('fuzzy search finds a decomposed query in composed text', () => {
    expect(prepareFuzzySearch('öğrenci'.normalize('NFD'))(NFC)).not.toBeNull();
    expect(prepareFuzzySearch('öğr lis'.normalize('NFD'))(NFC)).not.toBeNull();
  });

  it('reports ranges in the original text that cover a letter together with its combining marks', () => {
    for (const prepare of [prepareSimpleSearch, prepareFuzzySearch]) {
      const result = prepare('öğrenci')(NFD);
      expect(highlighted(NFD, result)).toEqual(['Öğrenci'.normalize('NFD')]);
      expect(result?.matches).toEqual([[0, 9]]);
    }
    // A match that ends on a marked letter takes the mark along, so no highlight splits a character.
    expect(highlighted(NFD, prepareSimpleSearch('öğ')(NFD))).toEqual(['Öğ'.normalize('NFD')]);
    expect(highlighted(NFD, prepareFuzzySearch('öğ')(NFD))).toEqual(['Öğ'.normalize('NFD')]);
  });

  it('scores the decomposed spelling of a name like the composed one', () => {
    for (const prepare of [prepareSimpleSearch, prepareFuzzySearch]) {
      for (const query of ['öğrenci', 'ogrenci', 'öğr lis', 'liste']) {
        const composed = prepare(query)(NFC)?.score;
        const decomposed = prepare(query)(NFD)?.score;
        expect(composed, query).toBeTypeOf('number');
        expect(decomposed, query).toBeTypeOf('number');
        // Only the exact-spelling bonus may differ; the structure of the match is the same.
        expect(Math.abs((composed as number) - (decomposed as number)), query).toBeLessThan(0.5);
      }
    }
  });

  it('does not let the storage form of a name decide the ranking', () => {
    const names = ['Öğrenci listesi.md'.normalize('NFD'), 'Öğretmen görüşmesi - renk seçimi.md', 'Günlük/Öğrenci notları.md'];
    expect(rank('öğrenci', names)[0]).toBe(names[0]);
    expect(rank('öğrenci', names, prepareSimpleSearch)).toContain(names[0]);
  });

  it('renders a decomposed match without tearing a letter from its mark', () => {
    const el = document.createElement('div');
    renderMatches(el, NFD, prepareFuzzySearch('öğr')(NFD)?.matches ?? null);
    expect(el.querySelector('.suggestion-highlight')?.textContent).toBe('Öğr'.normalize('NFD'));
    expect(el.textContent).toBe(NFD);
  });
});

describe('search — combining marks that are letters of their own', () => {
  // In Devanagari and Thai the vowel signs are combining marks, but they are not diacritics that
  // can be ignored: a different vowel sign is a different syllable.
  it('does not treat a different vowel sign as the same character', () => {
    expect(prepareFuzzySearch('\u0915\u093F')('\u0915\u093E')).toBeNull(); // कि in का
    expect(prepareSimpleSearch('\u0915\u093F')('\u0915\u093E')).toBeNull();
    expect(prepareSimpleSearch('\u0E01\u0E38')('\u0E01\u0E34\u0E19')).toBeNull(); // กุ in กิน
    expect(prepareFuzzySearch('\u0E01\u0E38')('\u0E01\u0E34\u0E19')).toBeNull();
  });

  it('still finds such text by its own spelling, with code-unit ranges', () => {
    const text = '\u0915\u093F\u0924\u093E\u092C'; // किताब
    expect(prepareSimpleSearch('\u0915\u093F')(text)?.matches).toEqual([[0, 2]]);
    expect(prepareFuzzySearch('\u0915\u093F\u0924')(text)?.matches).toEqual([[0, 3]]);
    expect(prepareSimpleSearch('\u0E01\u0E34')('\u0E01\u0E34\u0E19')?.matches).toEqual([[0, 2]]);
  });

  it('joins a mark to its letter when the two compose to one character (Japanese voiced kana)', () => {
    const composed = '\u304C\u304F'; // がく
    const decomposed = composed.normalize('NFD');
    expect(decomposed.length).toBe(3);
    for (const prepare of [prepareSimpleSearch, prepareFuzzySearch]) {
      expect(prepare(composed)(decomposed)?.matches).toEqual([[0, 3]]);
      expect(prepare(decomposed)(composed)?.matches).toEqual([[0, 2]]);
      expect(prepare(composed)(decomposed)?.score).toBeCloseTo(prepare(composed)(composed)?.score as number, 9);
    }
  });

  it('joins Latin combining diacritics even where no composed character exists', () => {
    const text = 'x\u0303y'; // x with a tilde has no precomposed form
    expect(text.normalize('NFC')).toBe(text);
    expect(prepareSimpleSearch('xy')(text)?.matches).toEqual([[0, 3]]);
    expect(prepareFuzzySearch('xy')(text)?.matches).toEqual([[0, 3]]);
  });
});

describe('search — Turkish file names', () => {
  const names = [
    'Işık hızı.md',
    'İstanbul gezisi.md',
    'İş planı 2026.md',
    'Isparta/gül bahçesi.md',
    'Şirket/Toplantı notları.md',
    'Ağaç dikimi.md',
    'Çağrı merkezi şikayetleri.md',
    'sınıf listesi.md',
    'Sinif.md',
    'Sınıf.md',
  ];

  it.each([
    ['istanbul', 'İstanbul gezisi.md'],
    ['İSTANBUL', 'İstanbul gezisi.md'],
    ['ISTANBUL', 'İstanbul gezisi.md'],
    ['ışık', 'Işık hızı.md'],
    ['isik', 'Işık hızı.md'],
    ['IŞIK', 'Işık hızı.md'],
    ['is plani', 'İş planı 2026.md'],
    ['şirket top', 'Şirket/Toplantı notları.md'],
    ['agac', 'Ağaç dikimi.md'],
    ['AĞAÇ', 'Ağaç dikimi.md'],
    ['cagri', 'Çağrı merkezi şikayetleri.md'],
    ['gül', 'Isparta/gül bahçesi.md'],
  ])('fuzzy "%s" puts %s first', (query, expected) => {
    expect(rank(query, names)[0]).toBe(expected);
  });

  it('prefers the spelling that was typed between names differing only in dotted/dotless i', () => {
    expect(rank('Sınıf', ['Sinif.md', 'Sınıf.md'])[0]).toBe('Sınıf.md');
    expect(rank('Sinif', ['Sınıf.md', 'Sinif.md'])[0]).toBe('Sinif.md');
    // Without a hint from the query both match, the shorter standalone note before the list.
    expect(rank('sinif', names).slice(0, 2).sort()).toEqual(['Sinif.md', 'Sınıf.md']);
  });

  it('does not let a capital letter in a file name outrank the shorter name for a lower-case query', () => {
    // Queries are usually typed in lower case and file names usually start with a capital; the
    // note that is named exactly like the query must not sink below longer lower-case names.
    expect(rank('not', ['notlar.md', 'Not.md'])).toEqual(['Not.md', 'notlar.md']);
    expect(rank('not', ['notlar.md', 'Not.md'], prepareSimpleSearch)).toEqual(['Not.md', 'notlar.md']);
    expect(rank('proje', ['proje arşivi.md', 'Proje.md'])).toEqual(['Proje.md', 'proje arşivi.md']);
    expect(rank('iş', ['iş listesi.md', 'İş.md'])).toEqual(['İş.md', 'iş listesi.md']);
    expect(rank('ışık', ['ışık hızı.md', 'Işık.md'])).toEqual(['Işık.md', 'ışık hızı.md']);
    // A capital in the query is a choice, and still counts.
    expect(rank('Not', ['not.md', 'Not.md'])).toEqual(['Not.md', 'not.md']);
    expect(rank('NOT', ['Not.md', 'NOT.md'])).toEqual(['NOT.md', 'Not.md']);
  });

  it('keeps offsets right behind İ, whose lower case is two code units long', () => {
    const text = 'İİİ İstanbul';
    const fuzzy = prepareFuzzySearch('stanbul')(text);
    expect(highlighted(text, fuzzy)).toEqual(['stanbul']);
    const simple = prepareSimpleSearch('istanbul')(text);
    expect(highlighted(text, simple)).toEqual(['İstanbul']);
  });

  it('simple search is as tolerant as fuzzy search about case and diacritics', () => {
    expect(rank('ISIK HIZI', names, prepareSimpleSearch)).toEqual(['Işık hızı.md']);
    expect(rank('sikayet', names, prepareSimpleSearch)).toEqual(['Çağrı merkezi şikayetleri.md']);
    expect(rank('İş', names, prepareSimpleSearch)).toContain('İş planı 2026.md');
  });

  it('a consecutive word-start match beats scattered letters on realistic names', () => {
    const list = ['Toplantı notları.md', 'Topluluk anketi - not.md', 'Tatil planı - otel notu.md', 'not.md', 'Notlar/2026-12-23.md'];
    expect(rank('not', list)[0]).toBe('not.md');
    expect(rank('top not', list)[0]).toBe('Toplantı notları.md');
    expect(rank('tn', list)[0]).toBe('Toplantı notları.md');
  });
});
