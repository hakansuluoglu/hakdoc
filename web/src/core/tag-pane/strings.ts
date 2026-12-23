import type { TagSortOrder } from './model';

export const STRINGS = {
  name: 'Tags',
  description: 'Lists every tag in the vault with the number of notes that use it.',
  commandOpen: 'Show tags',
  changeSort: 'Change sort order',
  showNested: 'Show nested tags',
  collapseAll: 'Collapse all',
  expandAll: 'Expand all',
  showSearch: 'Show search filter',
  searchPlaceholder: 'Filter tags…',
  noTags: 'No tags found.',
  noMatches: 'No tags match the filter.',
  searchOff: 'Turn on the Search core plugin to look up the notes of a tag.',
  notes: (tag: string, count: number): string => `#${tag}, ${count} ${count === 1 ? 'note' : 'notes'}`,
  sort: {
    alphabetical: 'Tag name (A to Z)',
    alphabeticalReverse: 'Tag name (Z to A)',
    frequency: 'Frequency (high to low)',
    frequencyReverse: 'Frequency (low to high)',
  } satisfies Record<TagSortOrder, string>,
} as const;
