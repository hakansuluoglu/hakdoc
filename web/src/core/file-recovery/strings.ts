// Every user-visible string of the file recovery plugin.
const STRINGS = {
  name: 'File recovery',
  description: 'Keeps copies of the notes you edit on this device, so an earlier version can be brought back.',
  'command.open': 'Open saved snapshots',
  'menu.open': 'Saved snapshots...',
  'modal.title': 'Saved snapshots',
  'modal.search': 'Find a note…',
  'modal.files': 'Notes with snapshots',
  'modal.versions': 'Snapshots of {name}',
  'modal.empty.title': 'Nothing has been saved yet',
  'modal.empty.text': 'While you edit a note, a copy of it is kept on this device every few minutes. The copies show up here.',
  'modal.noMatch': 'No note matches.',
  'modal.more': 'Showing the first {count} notes. Type to narrow the list.',
  'modal.pickFile': 'Choose a note to see its snapshots.',
  'modal.pickVersion': 'Choose a snapshot to see what the note looked like.',
  'modal.back': 'Back',
  'modal.count.one': '1 snapshot',
  'modal.count.other': '{count} snapshots',
  'modal.chars.one': '1 character',
  'modal.chars.other': '{count} characters',
  'modal.deleted': 'deleted',
  'modal.current': 'Same as the note now',
  'modal.showChanges': 'Show changes',
  'modal.showChanges.desc': 'Compare this snapshot with the note as it is now',
  'modal.noChanges': 'This snapshot is the same as the note now.',
  'modal.tooLarge': 'This note is too large to compare. The snapshot is shown as it was saved.',
  'modal.missing': 'This note no longer exists. Restoring creates it again.',
  'modal.copy': 'Copy',
  'modal.copied': 'Copied the snapshot to the clipboard.',
  'modal.copyFailed': 'The clipboard is not available.',
  'modal.restore': 'Restore this version',
  'modal.restored': 'Restored "{name}" to the version from {time}.',
  'modal.restoreFailed': 'Could not restore "{name}": {reason}',
  'restore.notKept': 'the note as it is now could not be saved as a snapshot first, so it was left unchanged.',
  'modal.loadFailed': 'The snapshots could not be read: {reason}',
  'setting.interval': 'Snapshot interval',
  'setting.interval.desc': 'Minutes between two snapshots of the same note.',
  'setting.keep': 'History length',
  'setting.keep.desc': 'Days a snapshot is kept before it is deleted.',
  'setting.view': 'Snapshots',
  'setting.view.desc': 'Browse the saved snapshots and restore an earlier version of a note.',
  'setting.view.button': 'View',
  'setting.clear': 'Clear history',
  'setting.clear.desc': 'Deletes every snapshot kept on this device.',
  'setting.clear.button': 'Clear',
  'clear.title': 'Clear history',
  'clear.message': 'Every snapshot kept on this device will be deleted. Your notes are not touched.',
  'clear.confirm': 'Clear history',
  'clear.cancel': 'Cancel',
  'clear.done': 'The snapshot history was cleared.',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export function plural(noun: 'count' | 'chars', count: number): string {
  return t(`modal.${noun}.${count === 1 ? 'one' : 'other'}`, { count: count.toLocaleString('en-US') });
}
