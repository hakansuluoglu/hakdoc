import { describe, expect, it } from 'vitest';
import type { Range } from './match';
import { buildSnippets, growSnippet, lineNumberAt } from './snippets';

const TEXT = ['first line', '  the needle is here and the needle again', '', 'third needle', 'last line'].join('\n');

function rangesOf(text: string, needle: string): Range[] {
  const out: Range[] = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) out.push([at, at + needle.length]);
  return out;
}

const shown = (text: string, ranges: Range[], extra = false): string[] => buildSnippets(text, ranges, extra).map((snippet) => text.slice(snippet.start, snippet.end));

describe('buildSnippets', () => {
  it('shows the line of each hit, without its indentation, and puts hits of one line together', () => {
    const snippets = buildSnippets(TEXT, rangesOf(TEXT, 'needle'), false);
    expect(snippets.map((snippet) => TEXT.slice(snippet.start, snippet.end))).toEqual(['the needle is here and the needle again', 'third needle']);
    expect(snippets[0]?.matches).toHaveLength(2);
    expect(snippets.every((snippet) => !snippet.cutStart && !snippet.cutEnd)).toBe(true);
  });

  it('takes the neighbouring lines along for more context', () => {
    expect(shown(TEXT, rangesOf(TEXT, 'third'), true)).toEqual(['third needle\nlast line']);
    expect(shown(TEXT, rangesOf(TEXT, 'here'), true)).toEqual(['first line\n  the needle is here and the needle again']);
  });

  it('cuts a long line to a window around the hit, at word boundaries', () => {
    const long = `${'word '.repeat(100)}NEEDLE${' tail'.repeat(100)}`;
    const [snippet] = buildSnippets(long, rangesOf(long, 'NEEDLE'), false);
    const text = long.slice(snippet!.start, snippet!.end);
    expect(snippet!.cutStart && snippet!.cutEnd).toBe(true);
    expect(text.length).toBeLessThan(230);
    expect(text.startsWith('word ')).toBe(true);
    expect(text.endsWith('tail')).toBe(true);
    expect(text).toContain('NEEDLE');
  });

  it('keeps a hit that spans lines in one snippet', () => {
    const text = 'alpha\nbeta gamma\ndelta';
    expect(shown(text, [[3, 9]])).toEqual(['alpha\nbeta gamma']);
  });

  it('survives ranges at the very start and end', () => {
    expect(shown('needle', [[0, 6]])).toEqual(['needle']);
    expect(shown('a\nneedle\n', [[2, 9]])).toEqual(['needle']);
  });
});

describe('growSnippet', () => {
  it('completes a cut line first, then adds whole lines, and stops at the edges', () => {
    const long = `top\n${'word '.repeat(100)}NEEDLE${' tail'.repeat(100)}\nbottom`;
    const [snippet] = buildSnippets(long, rangesOf(long, 'NEEDLE'), false);
    expect(growSnippet(long, snippet!, -1)).toBe(true);
    expect(long.slice(snippet!.start, snippet!.start + 9)).toBe('word word');
    expect(growSnippet(long, snippet!, -1)).toBe(true);
    expect(snippet!.start).toBe(0);
    expect(growSnippet(long, snippet!, -1)).toBe(false);
    expect(growSnippet(long, snippet!, 1)).toBe(true);
    expect(long.slice(snippet!.end)).toBe('\nbottom');
    expect(growSnippet(long, snippet!, 1)).toBe(true);
    expect(snippet!.end).toBe(long.length);
    expect(growSnippet(long, snippet!, 1)).toBe(false);
  });
});

describe('lineNumberAt', () => {
  it('counts the line breaks before an offset', () => {
    expect(lineNumberAt(TEXT, 0)).toBe(0);
    expect(lineNumberAt(TEXT, TEXT.indexOf('third'))).toBe(3);
    expect(lineNumberAt(TEXT, TEXT.length)).toBe(4);
  });
});
