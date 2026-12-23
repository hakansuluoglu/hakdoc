// Every user-visible string of the quick switcher.
const strings = {
  name: 'Quick switcher',
  description: 'Jump to a note, a heading or a file by typing part of its name.',
  commandOpen: 'Open quick switcher',
  placeholder: 'Find or create a note…',
  placeholderExisting: 'Find a note…',
  empty: 'No notes found.',
  emptyVault: 'This vault has no notes yet. Type a name to create one.',
  emptyHeadings: 'No matching headings.',
  inputLabel: 'Quick switcher',
  clear: 'Clear',
  cancel: 'Cancel',
  createNote: 'Create new note',
  createHint: 'Enter to create',
  alias: 'Alias',
  unresolved: 'Not created yet',
  headingLevel: 'H{level}',
  failedCreate: 'Could not create "{name}".',
  invalidName: 'That name cannot be used for a note.',
  missingFile: '"{name}" is no longer in the vault.',
  instructNavigate: 'to navigate',
  instructOpen: 'to open',
  instructNewTab: 'to open in new tab',
  instructSplit: 'to open to the right',
  instructCreate: 'to create',
  instructComplete: 'to complete',
  instructDismiss: 'to dismiss',
  settingExistingOnly: 'Show existing only',
  settingExistingOnlyDesc: 'Hide links to notes that have not been created yet.',
  settingAttachments: 'Show attachments',
  settingAttachmentsDesc: 'Include images, audio, video and PDF files.',
  settingAllTypes: 'Show all file types',
  settingAllTypesDesc: 'Include files the app cannot open.',
} as const;

export type SwitcherString = keyof typeof strings;

export function t(key: SwitcherString, values?: Record<string, string | number>): string {
  const text: string = strings[key];
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
