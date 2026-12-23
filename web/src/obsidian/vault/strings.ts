// Every user-visible string of the vault folder, in one place so it can be localised later.

const STRINGS = {
  untitled: 'Untitled',
  'links.title': 'Update links',
  'links.message': 'Do you want to update {links} that point to this file, in {files}?',
  'links.always': 'Always update',
  'links.once': 'Just once',
  'links.never': 'Do not update',
  'links.updated': 'Updated {links} in {files}.',
  'links.count.one': '1 link',
  'links.count.other': '{count} links',
  'files.count.one': '1 file',
  'files.count.other': '{count} files',
  'delete.title.file': 'Delete file',
  'delete.title.folder': 'Delete folder',
  'delete.message.trash': 'Are you sure you want to delete "{name}"? It will be moved to the vault trash (.trash).',
  'delete.message.permanent': 'Are you sure you want to delete "{name}"? This cannot be undone.',
  'delete.message.folder': ' Everything inside it is deleted as well.',
  'delete.confirm': 'Delete',
  'delete.cancel': 'Cancel',
  'delete.failed': 'Could not delete "{name}": {reason}',
  'attachments.title': 'Delete attachments',
  'attachments.message': 'These attachments were linked only from "{name}". Delete them too?',
  'attachments.confirm': 'Delete attachments',
  'attachments.keep': 'Keep',
  'sync.conflict': 'Your offline changes to "{name}" met a newer version from another device. They were saved as "{copy}".',
  'sync.failed': 'Changes to "{name}" could not be saved to the server ({reason}). They are kept on this device.',
  'rename.title.file': 'Rename file',
  'rename.title.folder': 'Rename folder',
  'rename.confirm': 'Rename',
  'rename.empty': 'A name is needed.',
  'rename.slash': 'A name cannot contain "/". Use "Move to…" to change the folder.',
  'rename.exists': '"{name}" already exists here.',
  'rename.failed': 'Could not rename "{name}": {reason}',
  'rename.failedLinks': 'Renamed, but the links in {files} could not be updated: {reason}',
} as const;

export type StringKey = keyof typeof STRINGS;

/** The text for `key` with `{name}` placeholders filled in. */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

/** "1 link" / "3 links". */
export function plural(noun: 'links' | 'files', count: number): string {
  return t(`${noun}.count.${count === 1 ? 'one' : 'other'}`, { count });
}
