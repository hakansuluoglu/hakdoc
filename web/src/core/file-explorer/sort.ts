// Sort orders of the file tree. Folders always come before files and are ordered by name; only the
// direction of the name orders applies to them.
import type { TAbstractFile, TFile } from 'obsidian';

export const SORT_ORDERS = [
  'alphabetical',
  'alphabeticalReverse',
  'byModifiedTime',
  'byModifiedTimeReverse',
  'byCreatedTime',
  'byCreatedTimeReverse',
] as const;

export type SortOrder = (typeof SORT_ORDERS)[number];

export const DEFAULT_SORT_ORDER: SortOrder = 'alphabetical';

export function isSortOrder(value: unknown): value is SortOrder {
  return typeof value === 'string' && (SORT_ORDERS as readonly string[]).includes(value);
}

/** Whether the order looks at file times, so a `modify` event can change it. */
export function dependsOnTime(order: SortOrder): boolean {
  return order !== 'alphabetical' && order !== 'alphabeticalReverse';
}

// Natural order: "Note 2" before "Note 10", case and accents only as tie-breakers.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'variant', caseFirst: 'upper' });
const baseCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function compareNames(a: string, b: string): number {
  return baseCollator.compare(a, b) || collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function isFolder(file: TAbstractFile): boolean {
  return Array.isArray((file as { children?: unknown }).children);
}

function sortName(file: TAbstractFile): string {
  return (file as Partial<TFile>).basename ?? file.name;
}

/** The comparison for one sort order. */
export function comparator(order: SortOrder): (a: TAbstractFile, b: TAbstractFile) => number {
  const byName = (a: TAbstractFile, b: TAbstractFile): number => compareNames(sortName(a), sortName(b)) || compareNames(a.name, b.name);
  const time = (file: TAbstractFile, key: 'mtime' | 'ctime'): number => (file as Partial<TFile>).stat?.[key] ?? 0;
  let files: (a: TAbstractFile, b: TAbstractFile) => number;
  switch (order) {
    case 'alphabeticalReverse':
      files = (a, b) => byName(b, a);
      break;
    case 'byModifiedTime':
      files = (a, b) => time(b, 'mtime') - time(a, 'mtime') || byName(a, b);
      break;
    case 'byModifiedTimeReverse':
      files = (a, b) => time(a, 'mtime') - time(b, 'mtime') || byName(a, b);
      break;
    case 'byCreatedTime':
      files = (a, b) => time(b, 'ctime') - time(a, 'ctime') || byName(a, b);
      break;
    case 'byCreatedTimeReverse':
      files = (a, b) => time(a, 'ctime') - time(b, 'ctime') || byName(a, b);
      break;
    default:
      files = byName;
  }
  const folders = order === 'alphabeticalReverse' ? (a: TAbstractFile, b: TAbstractFile) => byName(b, a) : byName;
  return (a, b) => {
    const aFolder = isFolder(a);
    const bFolder = isFolder(b);
    if (aFolder !== bFolder) return aFolder ? -1 : 1;
    return aFolder ? folders(a, b) : files(a, b);
  };
}
