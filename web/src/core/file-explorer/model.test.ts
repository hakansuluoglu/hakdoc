import { describe, expect, it } from 'vitest';
import type * as O from 'obsidian';
import { TreeLayout, topLevelOnly } from './layout';
import { breaksLinks, cleanName, nameProblem } from './names';
import { comparator, compareNames, isSortOrder } from './sort';
import { RigVault } from './testing';

function vaultOf(paths: string[]): RigVault {
  const vault = new RigVault();
  for (const path of paths) vault.add(path);
  return vault;
}

function layoutOf(vault: RigVault, expanded: string[], order: Parameters<typeof comparator>[0] = 'alphabetical'): TreeLayout {
  return TreeLayout.build(vault.root, {
    compare: comparator(order),
    isExpanded: (folder) => expanded.includes(folder.path),
    accept: () => true,
  });
}

const paths = (layout: TreeLayout): string[] => layout.rows.map((file) => file.path);

describe('sort orders', () => {
  it('orders names naturally and ignores case first', () => {
    const names = ['note 10', 'Note 2', 'note 1', 'Zebra', 'apple', 'Äpfel'];
    expect([...names].sort(compareNames)).toEqual(['Äpfel', 'apple', 'note 1', 'Note 2', 'note 10', 'Zebra']);
  });

  it('puts folders first in every order and sorts files by the chosen key', () => {
    const vault = new RigVault();
    vault.add('b.md', { mtime: 30, ctime: 1 });
    vault.add('a.md', { mtime: 10, ctime: 3 });
    vault.add('c.md', { mtime: 20, ctime: 2 });
    vault.add('Zed/');
    vault.add('Alpha/');
    const order = (name: Parameters<typeof comparator>[0]): string[] => paths(layoutOf(vault, [], name));
    expect(order('alphabetical')).toEqual(['Alpha', 'Zed', 'a.md', 'b.md', 'c.md']);
    expect(order('alphabeticalReverse')).toEqual(['Zed', 'Alpha', 'c.md', 'b.md', 'a.md']);
    expect(order('byModifiedTime')).toEqual(['Alpha', 'Zed', 'b.md', 'c.md', 'a.md']);
    expect(order('byModifiedTimeReverse')).toEqual(['Alpha', 'Zed', 'a.md', 'c.md', 'b.md']);
    expect(order('byCreatedTime')).toEqual(['Alpha', 'Zed', 'a.md', 'c.md', 'b.md']);
    expect(order('byCreatedTimeReverse')).toEqual(['Alpha', 'Zed', 'b.md', 'c.md', 'a.md']);
  });

  it('knows its own names', () => {
    expect(isSortOrder('byModifiedTime')).toBe(true);
    expect(isSortOrder('frequency')).toBe(false);
    expect(isSortOrder(undefined)).toBe(false);
  });
});

describe('tree layout', () => {
  const vault = vaultOf(['Home.md', 'A/one.md', 'A/two.md', 'A/Sub/deep.md', 'B/three.md', 'Z.md']);

  it('shows only the children of unfolded folders, with their depth', () => {
    expect(paths(layoutOf(vault, []))).toEqual(['A', 'B', 'Home.md', 'Z.md']);
    const layout = layoutOf(vault, ['A', 'A/Sub']);
    expect(paths(layout)).toEqual(['A', 'A/Sub', 'A/Sub/deep.md', 'A/one.md', 'A/two.md', 'B', 'Home.md', 'Z.md']);
    expect(layout.depths).toEqual([0, 1, 2, 1, 1, 0, 0, 0]);
    expect(layout.indexOf(vault.getAbstractFileByPath('A/two.md'))).toBe(4);
    expect(layout.indexOf(vault.getAbstractFileByPath('B/three.md'))).toBe(-1);
  });

  it('does not show the children of an unfolded folder inside a folded one', () => {
    expect(paths(layoutOf(vault, ['A/Sub']))).toEqual(['A', 'B', 'Home.md', 'Z.md']);
  });

  it('records where each folder’s rows start and end', () => {
    const layout = layoutOf(vault, ['A', 'A/Sub']);
    const a = layout.folders.get(vault.getAbstractFileByPath('A') as O.TFolder)!;
    expect([a.start, a.end, a.depth, a.tops]).toEqual([1, 5, 1, [1, 3, 4]]);
    const root = layout.folders.get(vault.root)!;
    expect([root.start, root.end, root.tops]).toEqual([0, 8, [0, 5, 6, 7]]);
  });

  it('finds the children whose rows meet a window', () => {
    const layout = layoutOf(vault, ['A', 'A/Sub']);
    const root = layout.folders.get(vault.root)!;
    // Rows 2..3 lie inside A: only A is needed at the top level.
    expect(layout.childRange(root, 2, 4)).toEqual([0, 1]);
    expect(layout.childRange(root, 4, 7)).toEqual([0, 3]);
    expect(layout.childRange(root, 6, 100)).toEqual([2, 4]);
    expect(layout.childRange(root, 0, 0)).toEqual([0, 0]);
    expect(layout.childRange(root, 8, 20)).toEqual([0, 0]);
    const a = layout.folders.get(vault.getAbstractFileByPath('A') as O.TFolder)!;
    expect(layout.childRange(a, 2, 3)).toEqual([0, 1]);
    expect(layout.childRange(a, 3, 5)).toEqual([1, 3]);
    expect(layout.childRange(a, 6, 8)).toEqual([0, 0]);
  });

  it('covers every row exactly once however a big folder is windowed', () => {
    const big = vaultOf(Array.from({ length: 500 }, (_, i) => `Big/n${i}.md`).concat(['Other/x.md', 'last.md']));
    const layout = layoutOf(big, ['Big', 'Other']);
    const folder = layout.folders.get(big.getAbstractFileByPath('Big') as O.TFolder)!;
    for (const [from, to] of [[0, 30], [17, 61], [480, 520], [499, 504]] as const) {
      const [first, last] = layout.childRange(folder, from, to);
      const rows = folder.tops.slice(first, last);
      const expected: number[] = [];
      for (let row = Math.max(from, folder.start); row < Math.min(to, folder.end); row++) expected.push(row);
      expect(rows).toEqual(expected);
    }
  });

  it('gives the rows between two rows and the top-level entries of a set', () => {
    const layout = layoutOf(vault, ['A']);
    expect(layout.between(3, 1).map((file) => file.path)).toEqual(['A/Sub', 'A/one.md', 'A/two.md']);
    const set = ['A', 'A/one.md', 'A/Sub', 'Z.md'].map((path) => vault.getAbstractFileByPath(path) as O.TAbstractFile);
    expect(topLevelOnly(set).map((file) => file.path)).toEqual(['A', 'Z.md']);
  });

  it('reuses sorted children that are handed back in', () => {
    const sorted = new Map<O.TFolder, O.TAbstractFile[]>();
    const options = { compare: comparator('alphabetical'), isExpanded: () => true, accept: () => true, sorted };
    const first = TreeLayout.build(vault.root, options);
    const kept = sorted.get(vault.root);
    const second = TreeLayout.build(vault.root, options);
    expect(sorted.get(vault.root)).toBe(kept);
    expect(paths(second)).toEqual(paths(first));
  });
});

describe('names typed by the user (vault-format §2.3)', () => {
  it('cleans what was typed', () => {
    expect(cleanName('  a\tb c  ')).toBe('a b c');
    expect(cleanName('é')).toBe('é');
  });

  it('accepts ordinary names and refuses what one of the platforms cannot store', () => {
    expect(nameProblem('Günlük Notlar', 'md')).toBeNull();
    expect(nameProblem('a.b', 'md')).toBeNull();
    expect(nameProblem('', 'md')).toMatch(/empty/);
    for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b']) expect(nameProblem(bad, 'md')).toMatch(/characters/);
    expect(nameProblem('.hidden', 'md')).toMatch(/dot/);
    expect(nameProblem('folder.', '')).toMatch(/end with/);
    expect(nameProblem('CON', 'md')).toMatch(/reserved/);
    expect(nameProblem('lpt3', '')).toMatch(/reserved/);
    expect(nameProblem('console', 'md')).toBeNull();
    expect(nameProblem('x'.repeat(260), 'md')).toMatch(/long/);
  });

  it('knows which names break links', () => {
    expect(breaksLinks('a#b')).toBe(true);
    expect(breaksLinks('a [b]')).toBe(true);
    expect(breaksLinks('plain name')).toBe(false);
  });
});
