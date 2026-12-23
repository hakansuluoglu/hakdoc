// Every user-visible string of ui/ goes through `t()`, so the texts can be localised in one place.
const strings = {
  close: 'Close',
  cancel: 'Cancel',
  ok: 'OK',
  save: 'Save',
  confirm: 'Confirm',
  search: 'Search...',
  clearSearch: 'Clear search',
  noResults: 'No results found.',
  dismiss: 'Dismiss',
  secretSelect: 'Select a secret',
  secretNone: 'No secret selected',
  secretAdd: 'Add a secret',
  secretAddTitle: 'Add a secret',
  secretId: 'Name',
  secretIdDesc: 'Lowercase letters, digits and dashes.',
  secretIdInvalid: 'Use lowercase letters, digits and dashes only.',
  secretValue: 'Secret',
  secretValueDesc: 'Stored on the server, outside the vault.',
} as const;

export type UiString = keyof typeof strings;

export function t(key: UiString): string {
  return strings[key];
}
