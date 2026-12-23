// Every user-visible string of the file explorer.
const STRINGS = {
  'plugin.name': 'Files',
  'plugin.description': 'Shows every file of the vault in a tree, and creates, renames, moves and deletes them.',
  'view.title': 'Files',
  'tree.label': 'Files of the vault',
  'empty.title': 'This vault is empty',
  'empty.hint': 'Create a note to get started.',
  'empty.action': 'Create new note',

  'nav.new-note': 'New note',
  'nav.new-folder': 'New folder',
  'nav.sort': 'Change sort order',
  'nav.auto-reveal': 'Auto-reveal current file',
  'nav.collapse-all': 'Collapse all',
  'nav.expand-all': 'Expand all',

  'sort.alphabetical': 'File name (A to Z)',
  'sort.alphabeticalReverse': 'File name (Z to A)',
  'sort.byModifiedTime': 'Modified time (new to old)',
  'sort.byModifiedTimeReverse': 'Modified time (old to new)',
  'sort.byCreatedTime': 'Created time (new to old)',
  'sort.byCreatedTimeReverse': 'Created time (old to new)',

  'command.new-file': 'Create new note',
  'command.new-file-in-current-tab': 'Create new note in current tab',
  'command.new-file-in-new-pane': 'Create note to the right',
  'command.new-folder': 'Create new folder',
  'command.open': 'Show file explorer',
  'command.reveal-active-file': 'Reveal current file in navigation',
  'command.move-file': 'Move current file to another folder',
  'command.duplicate-file': 'Make a copy of the current file',
  'command.rename-file': 'Rename current file',
  'command.delete-file': 'Delete current file',

  'menu.open-tab': 'Open in new tab',
  'menu.open-split': 'Open to the right',
  'menu.new-note': 'New note',
  'menu.new-folder': 'New folder',
  'menu.duplicate': 'Make a copy',
  'menu.move': 'Move file to…',
  'menu.move-folder': 'Move folder to…',
  'menu.move-many': 'Move {count} items to…',
  'menu.rename': 'Rename…',
  'menu.delete': 'Delete',
  'menu.delete-many': 'Delete {count} items',
  'menu.copy-path': 'Copy path',
  'menu.reveal': 'Reveal in navigation',
  'menu.download': 'Download',
  'menu.items': '{count} items',

  'move.placeholder': 'Type a folder name',
  'move.root': 'Vault root',
  'move.instruction.navigate': 'to navigate',
  'move.instruction.move': 'to move',
  'move.instruction.dismiss': 'to dismiss',
  'move.empty': 'No folder matches',

  'untitled.folder': 'Untitled',
  'rename.label': 'New name',

  'name.empty': 'A name cannot be empty.',
  'name.chars': 'A name cannot contain any of these characters: {chars}',
  'name.dot': 'A name cannot start with a dot: it would be hidden from the vault.',
  'name.trailing': 'A name cannot end with a dot or a space.',
  'name.reserved': '“{name}” is reserved by Windows and cannot be used as a name.',
  'name.long': 'This name is too long.',
  'name.exists': 'There is already a file or folder named “{name}” here.',
  'name.links': 'Links do not work with names that contain # ^ [ ] or |.',

  'notice.copied': 'Path copied to the clipboard.',
  'notice.copy-failed': 'The path could not be copied.',
  'notice.rename-failed': '“{name}” could not be renamed: {reason}',
  'notice.create-failed': 'Could not create “{name}”: {reason}',
  'notice.move-exists': '“{name}” was not moved: “{folder}” already has an item with that name.',
  'notice.move-failed': '“{name}” could not be moved: {reason}',
  'notice.move-into-self': 'A folder cannot be moved into itself.',
  'notice.duplicate-failed': '“{name}” could not be copied: {reason}',
  'notice.upload-failed': '“{name}” could not be uploaded: {reason}',
  'notice.uploading': 'Uploading {count} files…',
  'notice.uploaded-one': 'Uploaded “{name}” to {folder}.',
  'notice.uploaded-many': 'Uploaded {count} files to {folder}.',
  'notice.no-view': 'HakDoc cannot show “.{ext}” files. Use “Download” in the file menu instead.',
  'notice.no-active-file': 'No file is open.',

  'delete.title-many': 'Delete {count} items',
  'delete.message-many-trash': 'Are you sure you want to delete these {count} items? They will be moved to the trash.',
  'delete.message-many-permanent': 'Are you sure you want to delete these {count} items? This cannot be undone.',
  'delete.confirm': 'Delete',
  'delete.cancel': 'Cancel',
} as const;

export type StringKey = keyof typeof STRINGS;

/** Looks a string up and fills its `{name}` placeholders. */
export function t(key: StringKey, values?: Record<string, string | number>): string {
  const text: string = STRINGS[key];
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
