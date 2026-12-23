// Every user-visible string of the daily notes plugin.
const STRINGS = {
  name: 'Daily notes',
  description: "Opens today's daily note, creating it from your template when it does not exist yet.",
  'command.today': "Open today's daily note",
  'command.next': 'Open next daily note',
  'command.previous': 'Open previous daily note',
  'notice.folderMissing': 'Could not create the daily note: the folder "{folder}" does not exist.',
  'notice.templateMissing': 'The daily note template "{path}" was not found. The note was created empty.',
  'notice.createFailed': 'Could not create the daily note "{path}": {reason}',
  'notice.noNext': 'There is no later daily note.',
  'notice.noPrevious': 'There is no earlier daily note.',
  'setting.format': 'Date format',
  'setting.format.desc': 'How the note is named. Use "/" to file notes in subfolders, for example YYYY/MM/YYYY-MM-DD.',
  'setting.format.sample': 'Today\'s note would be: ',
  'setting.format.invalid': 'This format produces a name that cannot be used for a file.',
  'setting.folder': 'New file location',
  'setting.folder.desc': 'New daily notes are placed in this folder. Empty: the default location for new notes.',
  'setting.folder.placeholder': 'Example: Journal/Daily',
  'setting.folder.missing': 'This folder does not exist yet. Create it, or daily notes cannot be created.',
  'setting.template': 'Template file location',
  'setting.template.desc': 'The note whose content a new daily note starts with.',
  'setting.template.placeholder': 'Example: Templates/Daily',
  'setting.template.missing': 'This file does not exist.',
  'setting.autorun': 'Open daily note on startup',
  'setting.autorun.desc': 'Opens today\'s daily note whenever the app starts.',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
