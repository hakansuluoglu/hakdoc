import { describe, expect, it } from 'vitest';
import { buildTagList, buildTagTree, countTags, filterTags, normalizeTag, tagSignature } from './model';

const NOTES = [
  ['#project', '#status/active', '#status/active'],
  ['#Status/Active', '#idea'],
  ['#status/done/archived'],
  ['#idea', '#Idea', '#journal/2026'],
  [],
];

describe('tag counts', () => {
  it('normalises what is written', () => {
    expect(normalizeTag('#a//b/')).toBe('a/b');
    expect(normalizeTag('idea')).toBe('idea');
    expect(normalizeTag('#')).toBe('');
  });

  it('counts each note once per tag and merges spellings that differ in case', () => {
    const counts = countTags(NOTES);
    expect(counts.direct.get('status/active')).toBe(2);
    expect(counts.direct.get('idea')).toBe(2);
    expect(counts.direct.has('status')).toBe(false);
    // A parent counts the notes under it, each once.
    expect(counts.nested.get('status')).toBe(3);
    expect(counts.nested.get('status/done')).toBe(1);
    expect(counts.spelling.get('status/active')).toBe('status/active');
  });

  it('builds the tree with parents that are never used alone', () => {
    const tree = buildTagTree(countTags(NOTES), 'frequency');
    expect(tree.map((node) => [node.tag, node.count])).toEqual([
      ['status', 3],
      ['idea', 2],
      ['journal', 1],
      ['project', 1],
    ]);
    const status = tree[0]!;
    expect(status.children.map((node) => [node.name, node.parent, node.count])).toEqual([
      ['active', 'status/', 2],
      ['done', 'status/', 1],
    ]);
    expect(status.children[1]!.children[0]!.tag).toBe('status/done/archived');
  });

  it('sorts by name and by frequency, both ways', () => {
    const counts = countTags(NOTES);
    expect(buildTagTree(counts, 'alphabetical').map((node) => node.tag)).toEqual(['idea', 'journal', 'project', 'status']);
    expect(buildTagTree(counts, 'alphabeticalReverse').map((node) => node.tag)).toEqual(['status', 'project', 'journal', 'idea']);
    expect(buildTagTree(counts, 'frequencyReverse').map((node) => node.tag)).toEqual(['journal', 'project', 'idea', 'status']);
  });

  it('lists only tags that are used as such when flat', () => {
    const list = buildTagList(countTags(NOTES), 'alphabetical');
    expect(list.map((node) => node.tag)).toEqual(['idea', 'journal/2026', 'project', 'status/active', 'status/done/archived']);
    expect(list.every((node) => node.children.length === 0)).toBe(true);
  });

  it('filters to matching tags and keeps their ancestors', () => {
    const tree = buildTagTree(countTags(NOTES), 'alphabetical');
    const filtered = filterTags(tree, '#ARCH');
    expect(filtered.map((node) => node.tag)).toEqual(['status']);
    expect(filtered[0]!.children.map((node) => node.tag)).toEqual(['status/done']);
    // A matching parent keeps its whole subtree.
    expect(filterTags(tree, 'status')[0]!.children).toHaveLength(2);
    expect(filterTags(tree, 'nothing')).toEqual([]);
    expect(filterTags(tree, '')).toBe(tree);
  });

  it('has a signature that changes with a count', () => {
    const a = tagSignature(buildTagTree(countTags(NOTES), 'frequency'));
    const b = tagSignature(buildTagTree(countTags(NOTES.concat([['#idea']])), 'frequency'));
    expect(a).not.toBe(b);
    expect(a).toBe(tagSignature(buildTagTree(countTags(NOTES), 'frequency')));
  });
});
