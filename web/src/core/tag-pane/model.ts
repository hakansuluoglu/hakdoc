// The tag pane as data: how many notes use each tag, nested tags as a tree. DOM-free.
import { compareNames } from '../backlink/kit/sort';

export type TagSortOrder = 'frequency' | 'frequencyReverse' | 'alphabetical' | 'alphabeticalReverse';

export const TAG_SORT_ORDERS: TagSortOrder[] = ['alphabetical', 'alphabeticalReverse', 'frequency', 'frequencyReverse'];

export interface TagNode {
  /** Full tag without `#`, in the spelling first seen (`status/active`). */
  tag: string;
  /** Last segment (`active`). */
  name: string;
  /** Parent path with a trailing slash (`status/`), empty at the top level. */
  parent: string;
  /** Notes that use the tag or, in a tree, one nested under it. */
  count: number;
  children: TagNode[];
}

export interface TagCounts {
  /** Lower-cased tag → notes that use exactly this tag. */
  direct: Map<string, number>;
  /** Lower-cased tag → notes that use it or a tag nested under it; has every ancestor of every tag. */
  nested: Map<string, number>;
  /** Lower-cased tag → spelling first seen. */
  spelling: Map<string, string>;
}

/** Strips the `#` and stray slashes: `#a//b/` → `a/b`. Empty for something that is no tag. */
export function normalizeTag(tag: string): string {
  return tag
    .replace(/^#+/, '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/');
}

/** Counts notes per tag. `notes` yields each note's tags (with or without `#`, duplicates allowed). */
export function countTags(notes: Iterable<string[]>): TagCounts {
  const counts: TagCounts = { direct: new Map(), nested: new Map(), spelling: new Map() };
  for (const tags of notes) {
    const direct = new Set<string>();
    const nested = new Set<string>();
    for (const raw of tags) {
      const tag = normalizeTag(raw);
      if (tag === '') continue;
      const key = tag.toLocaleLowerCase();
      direct.add(key);
      const parts = tag.split('/');
      for (let depth = 1; depth <= parts.length; depth++) {
        const prefix = parts.slice(0, depth).join('/');
        const prefixKey = prefix.toLocaleLowerCase();
        nested.add(prefixKey);
        if (!counts.spelling.has(prefixKey)) counts.spelling.set(prefixKey, prefix);
      }
    }
    for (const key of direct) counts.direct.set(key, (counts.direct.get(key) ?? 0) + 1);
    for (const key of nested) counts.nested.set(key, (counts.nested.get(key) ?? 0) + 1);
  }
  return counts;
}

function sorter(order: TagSortOrder): (a: TagNode, b: TagNode) => number {
  const byName = (a: TagNode, b: TagNode): number => compareNames(a.name, b.name) || compareNames(a.tag, b.tag);
  switch (order) {
    case 'alphabetical':
      return byName;
    case 'alphabeticalReverse':
      return (a, b) => byName(b, a);
    case 'frequencyReverse':
      return (a, b) => a.count - b.count || byName(a, b);
    default:
      return (a, b) => b.count - a.count || byName(a, b);
  }
}

function sortTree(nodes: TagNode[], compare: (a: TagNode, b: TagNode) => number): TagNode[] {
  nodes.sort(compare);
  for (const node of nodes) sortTree(node.children, compare);
  return nodes;
}

/** Nested tags as a tree: `status/active` sits under `status`, which exists even if never used alone. */
export function buildTagTree(counts: TagCounts, order: TagSortOrder): TagNode[] {
  const nodes = new Map<string, TagNode>();
  const roots: TagNode[] = [];
  const keys = Array.from(counts.nested.keys()).sort((a, b) => a.split('/').length - b.split('/').length);
  for (const key of keys) {
    const tag = counts.spelling.get(key) ?? key;
    const slash = tag.lastIndexOf('/');
    const node: TagNode = { tag, name: tag.slice(slash + 1), parent: slash === -1 ? '' : tag.slice(0, slash + 1), count: counts.nested.get(key) ?? 0, children: [] };
    nodes.set(key, node);
    const parent = slash === -1 ? undefined : nodes.get(key.slice(0, key.lastIndexOf('/')));
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return sortTree(roots, sorter(order));
}

/** Every tag that is used as such, as a flat list with its full path. */
export function buildTagList(counts: TagCounts, order: TagSortOrder): TagNode[] {
  const nodes: TagNode[] = [];
  for (const [key, count] of counts.direct) {
    const tag = counts.spelling.get(key) ?? key;
    const slash = tag.lastIndexOf('/');
    nodes.push({ tag, name: tag.slice(slash + 1), parent: slash === -1 ? '' : tag.slice(0, slash + 1), count, children: [] });
  }
  const compare = sorter(order);
  // In a flat list the whole path is the name.
  const byPath = (a: TagNode, b: TagNode): number => compareNames(a.tag, b.tag);
  return nodes.sort(order === 'alphabetical' ? byPath : order === 'alphabeticalReverse' ? (a, b) => byPath(b, a) : compare);
}

/** Keeps the tags whose path contains `query` (case-insensitive, `#` optional), with their ancestors. */
export function filterTags(nodes: TagNode[], query: string): TagNode[] {
  const needle = normalizeTag(query.trim()).toLocaleLowerCase() || query.trim().replace(/^#+/, '').toLocaleLowerCase();
  if (needle === '') return nodes;
  const visit = (node: TagNode): TagNode | null => {
    if (node.tag.toLocaleLowerCase().includes(needle)) return node;
    const children = node.children.map(visit).filter((child): child is TagNode => child !== null);
    return children.length > 0 ? { ...node, children } : null;
  };
  return nodes.map(visit).filter((node): node is TagNode => node !== null);
}

/** Equal for two trees that draw the same rows. */
export function tagSignature(nodes: TagNode[]): string {
  const parts: string[] = [];
  const visit = (node: TagNode, depth: number): void => {
    parts.push(`${depth}\u0001${node.tag}\u0001${node.count}`);
    for (const child of node.children) visit(child, depth + 1);
  };
  for (const node of nodes) visit(node, 0);
  return parts.join('\u0002');
}
