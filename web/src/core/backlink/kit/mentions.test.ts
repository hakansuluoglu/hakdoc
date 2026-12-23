import { describe, expect, it } from 'vitest';
import { excludedRanges, findMentions, mentionNames } from './mentions';

describe('unlinked mentions', () => {
  it('finds whole-word mentions of a name whatever their case', () => {
    const text = 'The Roadmap is here; roadmaps are not, nor is preRoadmap. ROADMAP!';
    expect(findMentions(text, ['Roadmap']).map((mention) => [mention.text, mention.from])).toEqual([
      ['Roadmap', 4],
      ['ROADMAP', text.indexOf('ROADMAP')],
    ]);
  });

  it('skips links, embeds, code, tags, comments and addresses', () => {
    const text = [
      '[[Roadmap]] and [[Other|Roadmap]] and ![[Roadmap]]',
      '[Roadmap](Roadmap.md) and `Roadmap` and #Roadmap and %%Roadmap%%',
      'https://example.com/Roadmap <Roadmap@example.com>',
      'but this Roadmap counts',
    ].join('\n');
    const found = findMentions(text, ['Roadmap']);
    expect(found).toHaveLength(1);
    expect(text.slice(found[0]!.from - 9, found[0]!.to)).toBe('but this Roadmap');
  });

  it('prefers the longest name and reports which name matched', () => {
    const found = findMentions('The project plan and the Plan', ['Plan', 'Project Plan']);
    expect(found.map((mention) => [mention.text, mention.name])).toEqual([
      ['project plan', 'Project Plan'],
      ['Plan', 'Plan'],
    ]);
  });

  it('works for names with punctuation and for other scripts', () => {
    expect(findMentions('C++ (and c++), not C+++', ['C++']).map((mention) => mention.text)).toEqual(['C++', 'c++', 'C++']);
    expect(findMentions('Bugün Günlük Notlar yazıldı, günlük notlarım değil', ['Günlük Notlar']).map((mention) => mention.text)).toEqual(['Günlük Notlar']);
  });

  it('honours excluded ranges and ignores empty names', () => {
    const text = 'Roadmap in frontmatter\nRoadmap in body';
    expect(findMentions(text, ['Roadmap'], [[0, 22]]).map((mention) => mention.from)).toEqual([23]);
    expect(findMentions(text, ['', '  '])).toEqual([]);
    expect(mentionNames(['b', 'Longer', 'B', null, ' longer '])).toEqual(['Longer', 'b']);
  });

  it('takes the ranges to skip from a note\'s metadata', () => {
    const pos = (start: number, end: number): { start: { offset: number }; end: { offset: number } } => ({ start: { offset: start }, end: { offset: end } });
    expect(
      excludedRanges({
        links: [{ position: pos(10, 20) }],
        embeds: [{ position: pos(30, 40) }],
        sections: [
          { type: 'code', position: pos(50, 60) },
          { type: 'paragraph', position: pos(0, 45) },
        ],
        frontmatterPosition: pos(0, 5),
      }),
    ).toEqual([
      [10, 20],
      [30, 40],
      [50, 60],
      [0, 5],
    ]);
    expect(excludedRanges(null)).toEqual([]);
  });
});
