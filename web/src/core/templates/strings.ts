// Every user-visible string of the templates plugin.
const STRINGS = {
  name: 'Templates',
  description: 'Inserts the content of a template note, the current date or the current time at the cursor.',
  'command.insert': 'Insert template',
  'command.date': 'Insert current date',
  'command.time': 'Insert current time',
  'notice.noEditor': 'Open a note in editing view to insert a template.',
  'notice.noFolder': 'No template folder is set. Choose one under Settings → Templates.',
  'notice.rootFolder': 'The template folder cannot be the vault root. Choose a folder under Settings → Templates.',
  'notice.folderMissing': 'The template folder "{folder}" does not exist.',
  'notice.noTemplates': 'There are no templates in "{folder}" yet.',
  'notice.readFailed': 'Could not read the template "{name}".',
  'picker.placeholder': 'Type the name of a template…',
  'picker.empty': 'No template matches.',
  'picker.navigate': 'to navigate',
  'picker.insert': 'to insert',
  'picker.dismiss': 'to dismiss',
  'setting.folder': 'Template folder location',
  'setting.folder.desc': 'Notes in this folder and its subfolders are offered as templates.',
  'setting.folder.placeholder': 'Example: Templates',
  'setting.folder.missing': 'This folder does not exist.',
  'setting.folder.root': 'The vault root cannot be the template folder.',
  'setting.dateFormat': 'Date format',
  'setting.dateFormat.desc': 'What {{date}} in a template and "Insert current date" produce.',
  'setting.timeFormat': 'Time format',
  'setting.timeFormat.desc': 'What {{time}} in a template and "Insert current time" produce.',
  'setting.sample': 'Right now: ',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
