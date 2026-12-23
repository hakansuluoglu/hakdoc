// Every user-visible string of the graph plugin.
const STRINGS = {
  name: 'Graph view',
  description: 'Shows your notes as a network: every note is a dot, every link a line.',
  'command.open': 'Open graph view',
  'command.openLocal': 'Open local graph',
  'view.title': 'Graph view',
  'view.localTitle': 'Graph of {name}',
  'view.localEmpty': 'Local graph',
  'canvas.label': 'Graph of {nodes} and {links}. Drag to move, scroll or pinch to zoom, press Enter on a dot to open its note.',
  'canvas.nodes.one': '1 note',
  'canvas.nodes.other': '{count} notes',
  'canvas.links.one': '1 link',
  'canvas.links.other': '{count} links',
  'empty.global': 'Nothing to show. Notes appear here as dots once the vault has some, or once the filters let them through.',
  'empty.local': 'Open a note to see the notes around it.',
  'controls.open': 'Open graph settings',
  'controls.close': 'Close',
  'controls.reset': 'Restore default settings',
  'controls.fit': 'Zoom to fit',
  'section.filters': 'Filters',
  'section.groups': 'Groups',
  'section.display': 'Display',
  'section.forces': 'Forces',
  'filter.search': 'Search files…',
  'filter.tags': 'Tags',
  'filter.attachments': 'Attachments',
  'filter.existing': 'Existing files only',
  'filter.orphans': 'Orphans',
  'local.depth': 'Depth',
  'local.backlinks': 'Incoming links',
  'local.forelinks': 'Outgoing links',
  'local.interlinks': 'Neighbor links',
  'group.new': 'New group',
  'group.query': 'Enter query…',
  'group.queryLabel': 'Query of group {index}',
  'group.color': 'Color of group {index}',
  'group.remove': 'Delete group {index}',
  'display.arrows': 'Arrows',
  'display.textFade': 'Text fade threshold',
  'display.nodeSize': 'Node size',
  'display.lineSize': 'Link thickness',
  'forces.center': 'Center force',
  'forces.repel': 'Repel force',
  'forces.link': 'Link force',
  'forces.distance': 'Link distance',
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export function count(noun: 'nodes' | 'links', value: number): string {
  return t(`canvas.${noun}.${value === 1 ? 'one' : 'other'}`, { count: value.toLocaleString('en-US') });
}
