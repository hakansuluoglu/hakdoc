import { describe, expect, it } from 'vitest';
import { getAllTags, iterateCacheRefs, iterateRefs, resolveSubpath } from './cache-helpers.ts';
import { extractMetadata } from './metadata.ts';

const NOTE = [
  '---',
  'tags: [project, "#area/home"]',
  '---',
  '# Target Note',
  '',
  'Opening paragraph. ^para1',
  '',
  '## Second Section: details?',
  '',
  '- item ^Item1',
  '',
  '### Deeper',
  '',
  'Deep text.[^fn] #inline #project',
  '',
  '## Third Section',
  '',
  '[^fn]: Footnote.',
  '',
].join('\n');

const cache = extractMetadata(NOTE);

describe('getAllTags', () => {
  it('lists frontmatter tags first, then inline tags, keeping duplicates', () => {
    expect(getAllTags(cache)).toStrictEqual(['#project', '#area/home', '#inline', '#project']);
  });

  it('returns an empty list for a note without tags', () => {
    expect(getAllTags(extractMetadata('plain'))).toStrictEqual([]);
    expect(getAllTags({})).toStrictEqual([]);
  });
});

describe('iterateRefs / iterateCacheRefs', () => {
  const refs = extractMetadata('[[A]] ![[B]] [[C]] ![[D]]');

  it('visits links, then embeds', () => {
    const seen: string[] = [];
    expect(iterateCacheRefs(refs, (ref) => void seen.push(ref.link))).toBe(false);
    expect(seen).toStrictEqual(['A', 'C', 'B', 'D']);
  });

  it('stops when the callback returns true', () => {
    const seen: string[] = [];
    expect(
      iterateCacheRefs(refs, (ref) => {
        seen.push(ref.link);
        return ref.link === 'C';
      }),
    ).toBe(true);
    expect(seen).toStrictEqual(['A', 'C']);
    expect(iterateRefs(refs.links!, () => true)).toBe(true);
    expect(iterateRefs([], () => true)).toBe(false);
    expect(iterateCacheRefs({}, () => true)).toBe(false);
  });
});

describe('resolveSubpath', () => {
  it('resolves a heading to its section, ignoring case and link-breaking punctuation', () => {
    const result = resolveSubpath(cache, '#second section details');
    expect(result).toMatchObject({ type: 'heading', current: { heading: 'Second Section: details?', level: 2 } });
    expect(result).toMatchObject({ next: { heading: 'Third Section' }, start: { line: 7 }, end: { line: 15 } });
  });

  it('matches a single part at any depth and ends at the next heading of the same or a higher level', () => {
    expect(resolveSubpath(cache, '#Deeper')).toMatchObject({
      type: 'heading',
      current: { level: 3 },
      next: { heading: 'Third Section' },
    });
  });

  it('runs to the end of the file for the last section', () => {
    const result = resolveSubpath(cache, '#Third Section');
    expect(result).toMatchObject({ type: 'heading', next: null, end: null });
    expect(resolveSubpath(cache, '#Target Note')).toMatchObject({ next: null, end: null });
  });

  it('walks a heading path downwards only', () => {
    expect(resolveSubpath(cache, '#Second Section details#Deeper')).toMatchObject({ current: { heading: 'Deeper' } });
    expect(resolveSubpath(cache, '#Target Note#Second Section details#Deeper')).toMatchObject({ current: { heading: 'Deeper' } });
    expect(resolveSubpath(cache, '#Deeper#Second Section details')).toBeNull();
    expect(resolveSubpath(cache, '#Third Section#Deeper')).toBeNull();
  });

  it('resolves block ids case-insensitively, with the list item when there is one', () => {
    const paragraph = resolveSubpath(cache, '#^PARA1');
    expect(paragraph).toMatchObject({ type: 'block', block: { id: 'para1' }, list: null, start: { line: 5 }, end: { line: 5 } });
    const item = resolveSubpath(cache, '#^item1');
    expect(item).toMatchObject({ type: 'block', block: { id: 'Item1' }, list: { id: 'Item1', parent: -9 } });
  });

  it('resolves a footnote definition', () => {
    expect(resolveSubpath(cache, '#[^fn]')).toMatchObject({ type: 'footnote', footnote: { id: 'fn' }, start: { line: 17 } });
  });

  it('returns null when nothing matches', () => {
    for (const subpath of ['#Nope', '#^nope', '#[^nope]', '#', '']) expect(resolveSubpath(cache, subpath)).toBeNull();
    expect(resolveSubpath({}, '#Heading')).toBeNull();
  });
});
