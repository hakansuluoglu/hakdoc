import { describe, expect, it } from 'vitest';
import { contains, dataPath, displayTitle, findByPath, iconOf, isGroup, locate, moveItem, readItems, removeItem, rewritePaths, type BookmarkGroup, type BookmarkItem } from './store';

function sample(): BookmarkItem[] {
  return readItems({
    items: [
      { type: 'file', ctime: 1, path: 'Welcome.md' },
      { type: 'group', ctime: 2, title: 'Work', items: [{ type: 'file', ctime: 3, path: 'Projects/Roadmap.md', subpath: '#Goals' }, { type: 'folder', ctime: 4, path: 'Projects' }] },
      { type: 'search', ctime: 5, query: 'tag:#idea' },
      { type: 'url', ctime: 6, url: 'https://example.com', title: 'Example' },
    ],
  });
}

const titles = (items: BookmarkItem[]): unknown[] => items.map((item) => (isGroup(item) ? [displayTitle(item), titles(item.items)] : displayTitle(item)));

describe('bookmark list (vault-format §1.7)', () => {
  it('reads the file shape, keeps unknown types and keys, and drops what is not an item', () => {
    const graph = { type: 'graph', ctime: 9, title: 'G', options: { showTags: true }, zzExtra: 1 };
    const future = { type: 'something-new', ctime: 10, payload: [1, 2] };
    const items = readItems({ items: [graph, null, 'text', { ctime: 1 }, future, { type: 'group', ctime: 11, title: 'Empty' }] });
    expect(items).toEqual([graph, future, { type: 'group', ctime: 11, title: 'Empty', items: [] }]);
    // The very objects of the file, not copies: other plugins keep references.
    expect(items[0]).toBe(graph);
    expect(readItems(null)).toEqual([]);
    expect(readItems({ items: 'nope' })).toEqual([]);
  });

  it('names and marks rows by what they point at', () => {
    const items = sample();
    expect(titles(items)).toEqual(['Welcome', ['Work', ['Roadmap > Goals', 'Projects']], 'tag:#idea', 'Example']);
    expect(items.map(iconOf)).toEqual(['lucide-file', 'lucide-bookmark', 'lucide-search', 'lucide-globe']);
    const group = items[1] as BookmarkGroup;
    expect(iconOf(group.items[0]!)).toBe('lucide-heading');
    expect(iconOf({ type: 'file', ctime: 1, path: 'a.md', subpath: '#^abc' })).toBe('lucide-toy-brick');
    expect(displayTitle({ type: 'file', ctime: 1, path: 'Attachments/pic.png' })).toBe('pic.png');
    expect(dataPath(group.items[0]!)).toBe('Projects/Roadmap.md#Goals');
    expect(dataPath(items[3]!)).toBe('Example');
  });

  it('finds the bookmark of a file itself apart from the bookmarks of its headings', () => {
    const items = sample();
    expect(findByPath(items, 'file', 'Projects/Roadmap.md')).toBeNull();
    expect(findByPath(items, 'file', 'Projects/Roadmap.md', '#Goals')?.ctime).toBe(3);
    expect(findByPath(items, 'folder', 'Projects')?.ctime).toBe(4);
    expect(findByPath(items, 'file', 'Welcome.md')?.ctime).toBe(1);
  });

  it('moves items within a list, into groups and out of them', () => {
    const items = sample();
    const [welcome, work, search] = items as [BookmarkItem, BookmarkGroup, BookmarkItem];
    // Down by one: the index is counted before the move.
    expect(moveItem(items, welcome, null, 2)).toBe(true);
    expect(titles(items)).toEqual([['Work', ['Roadmap > Goals', 'Projects']], 'Welcome', 'tag:#idea', 'Example']);
    // Where it already is (before or after itself): nothing happens.
    expect(moveItem(items, welcome, null, 1)).toBe(false);
    expect(moveItem(items, welcome, null, 2)).toBe(false);
    // Into the group, between its members.
    expect(moveItem(items, search, work, 1)).toBe(true);
    expect(titles(items)).toEqual([['Work', ['Roadmap > Goals', 'tag:#idea', 'Projects']], 'Welcome', 'Example']);
    expect(locate(items, search)).toMatchObject({ index: 1, parent: work });
    // Out again, to the very top.
    expect(moveItem(items, search, null, 0)).toBe(true);
    expect(titles(items)).toEqual(['tag:#idea', ['Work', ['Roadmap > Goals', 'Projects']], 'Welcome', 'Example']);
  });

  it('never moves a group into itself or below itself', () => {
    const items = sample();
    const work = items[1] as BookmarkGroup;
    const inner: BookmarkGroup = { type: 'group', ctime: 20, title: 'Inner', items: [] };
    work.items.push(inner);
    expect(moveItem(items, work, work, 0)).toBe(false);
    expect(moveItem(items, work, inner, 0)).toBe(false);
    expect(contains(work, inner)).toBe(true);
    expect(contains(inner, work)).toBe(false);
    expect(moveItem(items, inner, null, 0)).toBe(true);
    expect(items[0]).toBe(inner);
  });

  it('removes an item wherever it is', () => {
    const items = sample();
    const work = items[1] as BookmarkGroup;
    expect(removeItem(items, work.items[0]!)).toBe(true);
    expect(titles(items)).toEqual(['Welcome', ['Work', ['Projects']], 'tag:#idea', 'Example']);
    expect(removeItem(items, { type: 'file', ctime: 99, path: 'x.md' })).toBe(false);
  });

  it('follows renames of files and of the folders above them', () => {
    const items = sample();
    expect(rewritePaths(items, 'Welcome.md', 'Start.md')).toBe(true);
    expect(rewritePaths(items, 'Projects', 'Work/Projects')).toBe(true);
    expect(rewritePaths(items, 'Nothing.md', 'Else.md')).toBe(false);
    const work = items[1] as BookmarkGroup;
    expect(items[0]!.path).toBe('Start.md');
    expect(work.items[0]).toMatchObject({ path: 'Work/Projects/Roadmap.md', subpath: '#Goals' });
    expect(work.items[1]!.path).toBe('Work/Projects');
    // A path that merely starts with the same letters is left alone.
    items.push({ type: 'file', ctime: 30, path: 'Work/Projects2/a.md' });
    expect(rewritePaths(items, 'Work/Projects', 'P')).toBe(true);
    expect(items.at(-1)!.path).toBe('Work/Projects2/a.md');
  });
});
