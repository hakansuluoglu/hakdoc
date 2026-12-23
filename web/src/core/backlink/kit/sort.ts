// Sort orders of the result lists, with the reference's names (vault-format §1.6 view states).
import type * as O from 'obsidian';
import { Menu } from '@obsidian';

export type FileSortOrder =
  | 'alphabetical'
  | 'alphabeticalReverse'
  | 'byModifiedTime'
  | 'byModifiedTimeReverse'
  | 'byCreatedTime'
  | 'byCreatedTimeReverse';

export const FILE_SORT_ORDERS: FileSortOrder[] = [
  'alphabetical',
  'alphabeticalReverse',
  'byModifiedTime',
  'byModifiedTimeReverse',
  'byCreatedTime',
  'byCreatedTimeReverse',
];

export const FILE_SORT_LABELS: Record<FileSortOrder, string> = {
  alphabetical: 'File name (A to Z)',
  alphabeticalReverse: 'File name (Z to A)',
  byModifiedTime: 'Modified time (new to old)',
  byModifiedTimeReverse: 'Modified time (old to new)',
  byCreatedTime: 'Created time (new to old)',
  byCreatedTimeReverse: 'Created time (old to new)',
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Compares names the way a person reads them: case-insensitive, `Note 2` before `Note 10`. */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function isFileSortOrder(value: unknown): value is FileSortOrder {
  return typeof value === 'string' && (FILE_SORT_ORDERS as string[]).includes(value);
}

interface Sortable {
  basename: string;
  path: string;
  stat: { mtime: number; ctime: number };
}

/** Returns a sorted copy. Ties fall back to the path, so the order is stable across refreshes. */
export function sortByFile<T>(items: T[], fileOf: (item: T) => Sortable, order: FileSortOrder): T[] {
  const byName = (a: T, b: T): number => compareNames(fileOf(a).basename, fileOf(b).basename) || compareNames(fileOf(a).path, fileOf(b).path);
  const compare: Record<FileSortOrder, (a: T, b: T) => number> = {
    alphabetical: byName,
    alphabeticalReverse: (a, b) => byName(b, a),
    byModifiedTime: (a, b) => fileOf(b).stat.mtime - fileOf(a).stat.mtime || byName(a, b),
    byModifiedTimeReverse: (a, b) => fileOf(a).stat.mtime - fileOf(b).stat.mtime || byName(a, b),
    byCreatedTime: (a, b) => fileOf(b).stat.ctime - fileOf(a).stat.ctime || byName(a, b),
    byCreatedTimeReverse: (a, b) => fileOf(a).stat.ctime - fileOf(b).stat.ctime || byName(a, b),
  };
  return items.slice().sort(compare[order]);
}

/** A menu of choices with the current one ticked, opened under the button that asked for it. */
export function showChoiceMenu<T extends string>(
  anchor: HTMLElement,
  evt: MouseEvent,
  choices: Array<{ value: T; label: string; section?: string }>,
  current: T,
  onPick: (value: T) => void,
): O.Menu {
  const menu = new Menu();
  for (const choice of choices) {
    menu.addItem((item) => {
      item.setTitle(choice.label).setChecked(choice.value === current).onClick(() => onPick(choice.value));
      if (choice.section) item.setSection(choice.section);
    });
  }
  // A click made with the keyboard has no pointer position.
  if (evt.detail === 0 || (evt.clientX === 0 && evt.clientY === 0)) {
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
  } else {
    menu.showAtMouseEvent(evt);
  }
  return menu;
}
