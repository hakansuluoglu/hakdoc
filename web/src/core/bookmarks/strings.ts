// Every user-visible string of the bookmarks plugin.
const STRINGS = {
  'plugin.name': 'Bookmarks',
  'plugin.description': 'Keeps notes, folders, headings, searches and links one tap away, in groups you arrange yourself.',
  'view.title': 'Bookmarks',
  'tree.label': 'Bookmarks',
  'empty.title': 'No bookmarks yet',
  'empty.hint': 'Bookmark the note you are in with the button above, or from the menu of any file.',

  'nav.bookmark-active': 'Bookmark the active tab',
  'nav.unbookmark-active': 'Remove the bookmark of the active tab',
  'nav.new-group': 'New bookmark group',
  'nav.collapse-all': 'Collapse all',
  'nav.expand-all': 'Expand all',

  'command.open': 'Show bookmarks',
  'command.bookmark-current-view': 'Bookmark the current file',
  'command.unbookmark-current-view': 'Remove the bookmark of the current file',
  'command.bookmark-current-search': 'Bookmark the current search',
  'command.bookmark-current-heading': 'Bookmark the heading under the cursor',
  'command.bookmark-current-section': 'Bookmark the block under the cursor',
  'command.bookmark-all-tabs': 'Bookmark all tabs',

  'menu.bookmark': 'Bookmark',
  'menu.unbookmark': 'Remove bookmark',
  'menu.bookmark-heading': 'Bookmark this heading',
  'menu.bookmark-block': 'Bookmark this block',
  'menu.bookmark-search': 'Bookmark this search',
  'menu.open-tab': 'Open in new tab',
  'menu.open-split': 'Open to the right',
  'menu.reveal': 'Reveal file in navigation',
  'menu.rename': 'Edit title…',
  'menu.remove': 'Remove',
  'menu.remove-group': 'Remove group',
  'menu.move-up': 'Move up',
  'menu.move-down': 'Move down',
  'menu.move-to-group': 'Move to group…',
  'menu.new-group': 'New group',
  'menu.no-group': 'No group (top level)',

  'title.prompt': 'Bookmark title',
  'title.placeholder': 'Leave empty to use the name',
  'group.prompt': 'Group name',
  'group.default': 'New group',
  'group.all-tabs': 'Open tabs',
  'group.pick': 'Choose a group',
  'graph.title': 'Graph',

  'remove-group.title': 'Remove group',
  'remove-group.message': 'Remove the group “{name}” and the {count} bookmarks in it? The files themselves are not touched.',
  'remove-group.confirm': 'Remove',

  'notice.added': 'Bookmarked “{name}”.',
  'notice.removed': 'Bookmark removed.',
  'notice.exists': '“{name}” is already bookmarked.',
  'notice.missing': '“{name}” does not exist any more.',
  'notice.no-file': 'No file is open.',
  'notice.no-heading': 'The cursor is not in a heading.',
  'notice.no-block': 'The block under the cursor has no block id yet. Add one (a space and ^name at its end) to bookmark it.',
  'notice.no-search': 'There is no search to bookmark.',
  'notice.no-search-plugin': 'Search is not available.',
  'notice.no-graph': 'The graph view is not available.',
  'notice.no-explorer': 'The file explorer is switched off.',
  'notice.tabs': 'Bookmarked {count} tabs in the group “{name}”.',
} as const;

export type StringKey = keyof typeof STRINGS;

/** Looks a string up and fills its `{name}` placeholders. */
export function t(key: StringKey, values?: Record<string, string | number>): string {
  const text: string = STRINGS[key];
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
