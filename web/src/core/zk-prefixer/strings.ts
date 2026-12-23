// Every user-visible string of the unique note creator plugin.
const STRINGS = {
  name: 'Unique note creator',
  description: 'Creates notes named after the moment they are made, for Zettelkasten-style note taking.',
  command: 'Create new unique note',
  'notice.folderMissing': 'Could not create the note: the folder "{folder}" does not exist.',
  'notice.templateMissing': 'The template "{path}" was not found. The note was created empty.',
  'notice.noName': 'The format "{format}" cannot produce a free note name. Change it under Settings → Unique note creator.',
  'notice.createFailed': 'Could not create the note "{path}": {reason}',
  'setting.format': 'Unique prefix format',
  'setting.format.desc': 'The name of a new note. When it is taken, the time moves forward until the name is free.',
  'setting.format.sample': 'A note made now would be: ',
  'setting.format.invalid': 'This format produces a name that cannot be used for a file.',
  'setting.folder': 'New file location',
  'setting.folder.desc': 'Unique notes are placed in this folder. Empty: the default location for new notes.',
  'setting.folder.placeholder': 'Example: Zettelkasten',
  'setting.folder.missing': 'This folder does not exist yet. Create it, or unique notes cannot be created.',
  'setting.template': 'Template file location',
  'setting.template.desc': 'The note whose content a new unique note starts with.',
  'setting.template.placeholder': 'Example: Templates/Zettel',
  'setting.template.missing': 'This file does not exist.',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
