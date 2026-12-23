// Every user-visible string of the command palette.
const strings = {
  name: 'Command palette',
  description: 'Run any command by typing part of its name.',
  commandOpen: 'Open command palette',
  placeholder: 'Run a command…',
  inputLabel: 'Command palette',
  clear: 'Clear',
  cancel: 'Cancel',
  empty: 'No commands found.',
  pinned: 'Pinned',
  instructNavigate: 'to navigate',
  instructRun: 'to run',
  instructDismiss: 'to dismiss',
  settingPinnedHeading: 'Pinned commands',
  settingPinnedEmpty: 'No pinned commands yet. Pinned commands stay at the top of the palette.',
  settingNew: 'New pinned command',
  settingNewDesc: 'Pinned commands are listed first, in this order.',
  settingSelect: 'Select a command',
  settingSelectPlaceholder: 'Choose a command to pin…',
  settingMoveUp: 'Move up',
  settingMoveDown: 'Move down',
  settingUnpin: 'Unpin',
  settingUnavailable: 'Not available (its plugin is switched off)',
} as const;

export type PaletteString = keyof typeof strings;

export function t(key: PaletteString): string {
  return strings[key];
}
