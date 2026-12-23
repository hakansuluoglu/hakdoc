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
  'callout.toggle': 'Toggle callout',
  'fold.toggle': 'Toggle fold',
  'link.open-new-tab': 'Open in new tab',
  'link.open-to-right': 'Open to the right',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, values: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
