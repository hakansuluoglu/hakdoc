// User-visible strings of plugin/. One table, so they can be localised in one place.

const STRINGS = {
  'plugin.failed': 'Failed to load plugin “{id}”',
  'plugin.failed-disable': 'Failed to disable plugin “{id}”',
  'plugin.desktop-only': '“{name}” needs the desktop app and cannot run in HakDoc.',
  'plugin.deprecated': '“{name}” {version} is blocked because this version is known to be broken.',
  'plugin.slow': '“{name}” is taking a long time to load.',
  'plugin.updates-none': 'All plugins are up to date.',
  'plugin.updates-found': '{count} plugin update(s) available.',
  'settings.back': 'Back',
  'settings.delete': 'Delete',
  'trust.title': 'Do you trust the author of this vault?',
  'trust.body':
    'This vault contains community plugins. Plugins can read and change your notes and talk to the network. Turn them on only if you trust where this vault came from.',
  'trust.accept': 'Trust author and enable plugins',
  'trust.decline': 'Browse vault in Restricted mode',
  'command.failed': 'Command failed to execute: {id}',
  'cmd.open-settings': 'Open settings',
  'cmd.open-help': 'Open help',
  'cmd.reload': 'Reload app without saving',
  'cmd.toggle-left-sidebar': 'Toggle left sidebar',
  'cmd.toggle-right-sidebar': 'Toggle right sidebar',
  'cmd.toggle-ribbon': 'Toggle ribbon',
  'cmd.theme-toggle': 'Toggle light/dark mode',
  'cmd.theme-dark': 'Use dark mode',
  'cmd.theme-light': 'Use light mode',
  'cmd.theme-change': 'Change theme',
  'cmd.browse-plugins': 'Browse community plugins',
  'protocol.plugins-restricted': 'Community plugins are turned off. Turn off Restricted mode to install “{id}”.',
} as const;

export type StringKey = keyof typeof STRINGS;

/** Looks up a user-visible string and fills `{name}` placeholders. */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
