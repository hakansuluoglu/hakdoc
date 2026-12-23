// Every user-visible string of the app shell, in one place so it can be localised later.

const STRINGS = {
  // Start-up screens
  'start.failed-title': 'HakDoc could not start',
  'start.failed-hint': 'The details below help to find the cause. Reloading often helps after an update.',
  'start.offline-title': 'The HakDoc server cannot be reached',
  'start.offline-hint': 'Check that the server is running and that this device can reach it (same network or VPN).',
  'start.offline-waiting': 'HakDoc opens by itself as soon as the server answers.',
  'start.offline-checking': 'Checking…',
  'start.details': 'Technical details',
  'start.retry': 'Try again',
  'start.indexing': 'Indexing notes… {done} of {total}',

  // Updates
  'update.ready': 'A new version of HakDoc is ready.',
  'update.elsewhere': 'HakDoc was updated in another window. Reload this one to keep using it.',
  'update.reload': 'Reload',
  'update.later': 'Later',
  'update.command': 'Reload to update HakDoc',
  'update.none': 'HakDoc is up to date.',
  'update.check-command': 'Check for a new version of HakDoc',
  'update.offline': 'HakDoc did not reload: the server cannot be reached, and HakDoc cannot start without it. Reload once the connection is back.',
  'update.unsaved': 'HakDoc did not reload: the changes to {names} could not be saved. Copy them somewhere safe, or try again.',
  'update.failed': 'HakDoc could not reload for the update. Try again.',

  // Sync status
  'sync.label': 'Sync status',
  'sync.saved': 'Saved',
  'sync.saved-detail': 'All changes are saved on the server.',
  'sync.saving': 'Saving…',
  'sync.saving-detail': 'Your latest changes are being saved.',
  'sync.unsaved': 'Unsaved changes',
  'sync.unsaved-detail': 'The open note has changes that were not saved yet. They are written with your next edit or when you leave the note.',
  'sync.sending.one': 'Sending 1 change…',
  'sync.sending.other': 'Sending {count} changes…',
  'sync.sending-detail': 'Changes made while offline are being sent to the server.',
  'sync.offline': 'Offline',
  'sync.offline.one': 'Offline · 1 change waiting',
  'sync.offline.other': 'Offline · {count} changes waiting',
  'sync.offline-detail': 'The server cannot be reached. You can keep writing: changes are kept on this device and sent when the connection is back.',
  'sync.failed.one': '1 change not saved',
  'sync.failed.other': '{count} changes not saved',
  'sync.failed-detail': 'The server refused these changes. They are kept on this device until you retry or discard them.',
  'sync.open-panel': 'Show sync details',

  // Sync panel
  'panel.title': 'Sync',
  'panel.queue-title': 'Changes on this device',
  'panel.queue-empty': 'Nothing is waiting to be sent.',
  'panel.settings-title': 'Settings and workspace layout',
  'panel.pending': 'Waiting to be sent',
  'panel.failed': 'Not saved: {reason}',
  'panel.queued-at': 'Changed {time}',
  'panel.size': '{size}',
  'panel.retry': 'Retry',
  'panel.retry-label': 'Retry saving {name}',
  'panel.discard': 'Discard',
  'panel.discard-label': 'Discard the unsent change to {name}',
  'panel.open-label': 'Open {name}',
  'panel.retry-all': 'Retry all',
  'panel.check-now': 'Check connection',
  'panel.checking': 'Checking…',
  'panel.conflicts-title': 'Conflict copies',
  'panel.conflicts-hint': 'An offline change met a newer version from another device. Your change was saved as a copy next to the note.',
  'panel.conflict-row': '{name} → {copy}',
  'panel.open-both': 'Open both',
  'panel.open-both-label': 'Open {name} and its conflict copy side by side',
  'panel.update-title': 'Update',
  'panel.version': 'Version {version}',
  'panel.check-update': 'Check for updates',
  'discard.title': 'Discard unsent change',
  'discard.message': 'The change to "{name}" exists only on this device. Discarding it cannot be undone.',
  'discard.confirm': 'Discard',
  'discard.cancel': 'Keep',
  'discard.done': 'The unsent change to "{name}" was discarded.',

  // Conflict and failure notices
  'conflict.notice': 'Your offline changes to "{name}" met a newer version from another device. They were saved as "{copy}".',
  'conflict.open-both': 'Open both',
  'failed.notice': 'Changes to "{name}" could not be saved to the server ({reason}). They are kept on this device.',
  'failed.details': 'Details',

  // Keyboard
  'keys.tab-hint': 'In a browser tab, {keys} belongs to the browser. Use {alternative}, or install HakDoc as an app.',

  // Units
  'time.just-now': 'just now',
  'time.minutes.one': '1 minute ago',
  'time.minutes.other': '{count} minutes ago',
  'time.hours.one': '1 hour ago',
  'time.hours.other': '{count} hours ago',
  'time.days.one': '1 day ago',
  'time.days.other': '{count} days ago',
} as const;

export type StringKey = keyof typeof STRINGS;

/** The text for `key` with `{name}` placeholders filled in. */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

type PluralBase = {
  [K in StringKey]: K extends `${infer Base}.one` ? (`${Base}.other` extends StringKey ? Base : never) : never;
}[StringKey];

/** "1 change waiting" / "3 changes waiting". */
export function plural(base: PluralBase, count: number, vars: Record<string, string | number> = {}): string {
  return t(`${base}.${count === 1 ? 'one' : 'other'}` as StringKey, { count, ...vars });
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function relativeTime(then: number, now: number = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - then) / 60_000);
  if (minutes < 1) return t('time.just-now');
  if (minutes < 60) return plural('time.minutes', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural('time.hours', hours);
  return plural('time.days', Math.floor(hours / 24));
}

/** "512 B", "1.4 kB", "2.0 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
