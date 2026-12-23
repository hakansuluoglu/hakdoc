// Every user-visible string of markdown/ goes through `t`, so the module can be localised in one place.
const STRINGS = {
  'code.copy': 'Copy',
  'code.copied': 'Copied',
  'embed.open-link': 'Open link',
  'embed.missing-note': '“{name}” is not created yet. Click to create.',
  'embed.missing-file': '“{name}” could not be found.',
  'embed.pdf.page': 'Page {page} of {count}',
  'embed.pdf.failed': 'This PDF could not be shown.',
  'embed.pdf.open': 'Open PDF',
  'mermaid.failed': 'This diagram could not be drawn.',
  'fold.toggle': 'Toggle fold',
  'find.placeholder': 'Find in note…',
  'find.clear': 'Clear',
  'find.previous': 'Previous match',
  'find.next': 'Next match',
  'find.close': 'Close search',
  'find.none': 'No matches',
  'find.count': '{current} of {count}',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, values: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
