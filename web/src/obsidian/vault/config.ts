// The vault's settings store: one key/value map kept in two files of the config folder
// (vault-format §1.2, plugin-loader §6.10). Pure helpers; the `Vault` owns the state.
import type * as I from './internal';

export const DEFAULT_CONFIG_DIR = '.obsidian';

/** The 15 keys that are saved to `appearance.json`; every other key goes to `app.json`. */
export const APPEARANCE_KEYS: ReadonlySet<string> = new Set<I.AppearanceConfigKey>([
  'accentColor',
  'theme',
  'cssTheme',
  'enabledCssSnippets',
  'showViewHeader',
  'showRibbon',
  'nativeMenus',
  'translucency',
  'textFontFamily',
  'interfaceFontFamily',
  'monospaceFontFamily',
  'baseFontSize',
  'baseFontSizeAction',
  'floatingNavigation',
  'autoFullScreen',
]);

/** Built-in defaults; only values that differ from these are stored (vault-format §1.2). */
export const CONFIG_DEFAULTS: Readonly<Record<string, unknown>> = {
  alwaysUpdateLinks: false,
  newFileLocation: 'root',
  newFileFolderPath: '/',
  attachmentFolderPath: '/',
  useMarkdownLinks: false,
  newLinkFormat: 'shortest',
  showUnsupportedFiles: false,
  userIgnoreFilters: null,
  promptDelete: true,
  trashOption: 'system',
  deleteUnlinkedAttachments: 'ask',
  openBehavior: '',
  focusNewTab: true,
  defaultViewMode: 'source',
  livePreview: true,
  showInlineTitle: true,
  readableLineLength: true,
  strictLineBreaks: false,
  propertiesInDocument: 'visible',
  foldHeading: true,
  foldIndent: true,
  showLineNumber: false,
  showIndentGuide: true,
  rightToLeft: false,
  autoPairBrackets: true,
  autoPairMarkdown: true,
  smartIndentList: true,
  useTab: true,
  tabSize: 4,
  autoConvertHtml: true,
  spellcheck: true,
  vimMode: false,
  pdfExportSettings: { pageSize: 'Letter', landscape: false, margin: '0', downscalePercent: 100 },
  uriCallbacks: false,
  mobilePullAction: 'command-palette:open',
  mobileQuickRibbonItem: '',
  mobileToolbarCommands: [
    'editor:undo',
    'editor:redo',
    'editor:insert-wikilink',
    'editor:insert-embed',
    'editor:insert-tag',
    'editor:attach-file',
    'editor:set-heading',
    'editor:toggle-bold',
    'editor:toggle-italics',
    'editor:toggle-strikethrough',
    'editor:toggle-highlight',
    'editor:toggle-code',
    'editor:toggle-blockquote',
    'editor:toggle-comments',
    'editor:insert-link',
    'editor:toggle-bullet-list',
    'editor:toggle-numbered-list',
    'editor:toggle-checklist-status',
    'editor:indent-list',
    'editor:unindent-list',
    'editor:configure-toolbar',
  ],
  settingsPopoutWindow: true,
  // `hotkeys` and `types` are in the reference's defaults table but live in their own files.
  hotkeys: {},
  types: {},
  theme: 'system',
  cssTheme: '',
  enabledCssSnippets: [],
  accentColor: '',
  baseFontSizeAction: false,
  interfaceFontFamily: '',
  textFontFamily: '',
  monospaceFontFamily: '',
  translucency: false,
  nativeMenus: null,
  showViewHeader: true,
  showRibbon: true,
  floatingNavigation: true,
  autoFullScreen: true,
};

const hasOwn = Object.prototype.hasOwnProperty;

export function own(object: object, key: string): boolean {
  return hasOwn.call(object, key);
}

/** Arrays and objects leave the store as copies, so a caller cannot change settings by mutating a result. */
export function deepCopy<T>(value: T): T {
  return value !== null && typeof value === 'object' ? (JSON.parse(JSON.stringify(value)) as T) : value;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A config-dir name is valid when it starts with a dot, is not just a dot, and has no forbidden character. */
export function isValidConfigDir(name: unknown): name is string {
  return typeof name === 'string' && name.startsWith('.') && name !== '.' && name !== '..' && !/[\\/:*?"<>|]/.test(name);
}

/** The exact text the reference writes for a config file: two-space JSON, no trailing newline. */
export function serializeConfig(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Parses a config file's text; anything that is not a JSON object counts as "no data". */
export function parseConfigObject(text: string | null, label: string): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    console.error(`[hakdoc] ${label} does not hold a JSON object; ignoring it`);
  } catch (error) {
    console.error(`[hakdoc] failed to read JSON from ${label}`, error);
  }
  return null;
}

/** `appearance.json` overlaid by `app.json`, with the legacy editor font key moved to its new name. */
export function mergeConfig(appearance: Record<string, unknown> | null, app: Record<string, unknown> | null): I.VaultConfig {
  const config: I.VaultConfig = { ...(appearance ?? {}), ...(app ?? {}) };
  if (own(config, 'editorFontFamily')) {
    if (!own(config, 'textFontFamily')) config.textFontFamily = config.editorFontFamily as string;
    delete config.editorFontFamily;
  }
  return config;
}

/** Splits the store into the two objects that are written to disk. */
export function splitConfig(config: I.VaultConfig): { app: Record<string, unknown>; appearance: Record<string, unknown> } {
  const app: Record<string, unknown> = {};
  const appearance: Record<string, unknown> = {};
  for (const key of Object.keys(config)) (APPEARANCE_KEYS.has(key) ? appearance : app)[key] = config[key];
  return { app, appearance };
}

/** Keys whose value differs between two stores, removed keys included. */
export function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => own(before, key) !== own(after, key) || !sameValue(before[key], after[key]));
}
