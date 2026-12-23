// The bookmark list as `bookmarks.json` holds it (design/compat/vault-format.md §1.7) and the
// operations on it. Items are plain objects that other plugins read (Dataview walks them), so they
// are changed in place and unknown keys and unknown item types are left exactly as they were found.
import { t } from './strings';

export interface BookmarkItem {
  type: string;
  /** Creation time in ms. */
  ctime: number;
  title?: string;
  /** `file`, `folder`. */
  path?: string;
  /** `file`: `#Heading` or `#^block`. */
  subpath?: string;
  /** `search`. */
  query?: string;
  /** `url`. */
  url?: string;
  /** `graph`. */
  options?: unknown;
  /** `group`. */
  items?: BookmarkItem[];
  [key: string]: unknown;
}

export interface BookmarkGroup extends BookmarkItem {
  type: 'group';
  items: BookmarkItem[];
}

export function isGroup(item: BookmarkItem | null | undefined): item is BookmarkGroup {
  return !!item && item.type === 'group' && Array.isArray(item.items);
}

/** The list read from a data file: only entries that are objects with a type survive. */
export function readItems(data: unknown): BookmarkItem[] {
  const raw = data && typeof data === 'object' ? (data as { items?: unknown }).items : null;
  if (!Array.isArray(raw)) return [];
  const clean = (list: unknown[]): BookmarkItem[] => {
    const items: BookmarkItem[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || typeof (entry as BookmarkItem).type !== 'string') continue;
      const item = entry as BookmarkItem;
      if (item.type === 'group') item.items = Array.isArray(item.items) ? clean(item.items) : [];
      items.push(item);
    }
    return items;
  };
  return clean(raw);
}

/** Calls `visit` for every item, groups before their members. Returning `false` stops the walk. */
export function walk(items: BookmarkItem[], visit: (item: BookmarkItem, siblings: BookmarkItem[], parent: BookmarkGroup | null) => boolean | void, parent: BookmarkGroup | null = null): boolean {
  for (const item of items.slice()) {
    if (visit(item, items, parent) === false) return false;
    if (isGroup(item) && !walk(item.items, visit, item)) return false;
  }
  return true;
}

/** Where an item sits: the list that holds it, its index there and the group that list belongs to. */
export function locate(items: BookmarkItem[], target: BookmarkItem): { siblings: BookmarkItem[]; index: number; parent: BookmarkGroup | null } | null {
  let found: { siblings: BookmarkItem[]; index: number; parent: BookmarkGroup | null } | null = null;
  walk(items, (item, siblings, parent) => {
    if (item !== target) return;
    found = { siblings, index: siblings.indexOf(item), parent };
    return false;
  });
  return found;
}

export function findItem(items: BookmarkItem[], test: (item: BookmarkItem) => boolean): BookmarkItem | null {
  let found: BookmarkItem | null = null;
  walk(items, (item) => {
    if (!test(item)) return;
    found = item;
    return false;
  });
  return found;
}

/** The bookmark of a file (of the file itself when `subpath` is not given), or of a folder. */
export function findByPath(items: BookmarkItem[], type: 'file' | 'folder', path: string, subpath?: string): BookmarkItem | null {
  return findItem(items, (item) => item.type === type && item.path === path && (item.subpath ?? '') === (subpath ?? ''));
}

export function removeItem(items: BookmarkItem[], target: BookmarkItem): boolean {
  const place = locate(items, target);
  if (!place) return false;
  place.siblings.splice(place.index, 1);
  return true;
}

/** Whether `inner` is `group` or sits somewhere inside it. */
export function contains(group: BookmarkItem, inner: BookmarkItem): boolean {
  if (group === inner) return true;
  return isGroup(group) && group.items.some((item) => contains(item, inner));
}

/**
 * Moves `item` so that it ends up at position `index` of `parent`'s list (the top-level list for
 * `null`), `index` counted in the list as it is before the move. A group cannot go into itself.
 */
export function moveItem(items: BookmarkItem[], item: BookmarkItem, parent: BookmarkGroup | null, index: number): boolean {
  if (parent && contains(item, parent)) return false;
  const from = locate(items, item);
  if (!from) return false;
  const target = parent ? parent.items : items;
  let at = Math.max(0, Math.min(index, target.length));
  if (from.siblings === target) {
    if (at === from.index || at === from.index + 1) return false;
    if (at > from.index) at -= 1;
  }
  from.siblings.splice(from.index, 1);
  target.splice(at, 0, item);
  return true;
}

/** Follows a rename: every bookmark of the path, and of anything below it, gets the new path. */
export function rewritePaths(items: BookmarkItem[], oldPath: string, newPath: string): boolean {
  let changed = false;
  walk(items, (item) => {
    if ((item.type !== 'file' && item.type !== 'folder') || typeof item.path !== 'string') return;
    if (item.path === oldPath) item.path = newPath;
    else if (item.path.startsWith(`${oldPath}/`)) item.path = newPath + item.path.slice(oldPath.length);
    else return;
    changed = true;
  });
  return changed;
}

function baseName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.slice(dot + 1).toLowerCase() === 'md' ? name.slice(0, dot) : name;
}

/** What a row shows: the title the user gave, or a name made from what the bookmark points at. */
export function displayTitle(item: BookmarkItem): string {
  if (typeof item.title === 'string' && item.title !== '') return item.title;
  switch (item.type) {
    case 'file': {
      const name = baseName(String(item.path ?? ''));
      const subpath = typeof item.subpath === 'string' ? item.subpath.replace(/^#\^?/, '') : '';
      return subpath ? `${name} > ${subpath}` : name;
    }
    case 'folder':
      return baseName(String(item.path ?? '')) || '/';
    case 'search':
      return String(item.query ?? '');
    case 'url':
      return String(item.url ?? '');
    case 'graph':
      return t('graph.title');
    case 'group':
      return t('group.default');
    default:
      return item.type;
  }
}

export function iconOf(item: BookmarkItem): string {
  switch (item.type) {
    case 'file':
      if (typeof item.subpath === 'string' && item.subpath.startsWith('#^')) return 'lucide-toy-brick';
      if (typeof item.subpath === 'string' && item.subpath !== '') return 'lucide-heading';
      return 'lucide-file';
    case 'folder':
      return 'lucide-folder';
    case 'search':
      return 'lucide-search';
    case 'url':
      return 'lucide-globe';
    case 'graph':
      return 'lucide-git-fork';
    default:
      return 'lucide-bookmark';
  }
}

/** The value of `data-path` on a row: what the bookmark points at, or its title. */
export function dataPath(item: BookmarkItem): string {
  if ((item.type === 'file' || item.type === 'folder') && typeof item.path === 'string') return item.path + (typeof item.subpath === 'string' ? item.subpath : '');
  return displayTitle(item);
}
