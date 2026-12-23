// Editor settings from `.obsidian/app.json` with their defaults (design/compat/editor.md §8).
// Always read through `app.vault.getConfig` on the `app` the component was given: Kanban hands the
// edit component a proxy whose `vault.config` differs.
import type * as O from 'obsidian';

export interface EditorConfig {
  tabSize: number;
  useTab: boolean;
  showLineNumber: boolean;
  autoPairBrackets: boolean;
  autoPairMarkdown: boolean;
  smartIndentList: boolean;
  foldHeading: boolean;
  foldIndent: boolean;
  showIndentGuide: boolean;
  rightToLeft: boolean;
  spellcheck: boolean;
  livePreview: boolean;
  defaultViewMode: 'source' | 'preview';
  readableLineLength: boolean;
  showInlineTitle: boolean;
  propertiesInDocument: 'visible' | 'hidden' | 'source';
  vimMode: boolean;
  autoConvertHtml: boolean;
  useMarkdownLinks: boolean;
  mobileToolbarCommands: string[];
}

export const DEFAULT_MOBILE_TOOLBAR_COMMANDS: readonly string[] = [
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
];

export const EDITOR_CONFIG_DEFAULTS: EditorConfig = {
  tabSize: 4,
  useTab: true,
  showLineNumber: false,
  autoPairBrackets: true,
  autoPairMarkdown: true,
  smartIndentList: true,
  foldHeading: true,
  foldIndent: true,
  showIndentGuide: true,
  rightToLeft: false,
  spellcheck: true,
  livePreview: true,
  defaultViewMode: 'source',
  readableLineLength: true,
  showInlineTitle: true,
  propertiesInDocument: 'visible',
  vimMode: false,
  autoConvertHtml: true,
  useMarkdownLinks: false,
  mobileToolbarCommands: [...DEFAULT_MOBILE_TOOLBAR_COMMANDS],
};

/** One setting, falling back to the default when the vault has no value (or no `getConfig`). */
export function getEditorConfig<K extends keyof EditorConfig>(app: O.App, key: K): EditorConfig[K] {
  const vault = app.vault as unknown as { getConfig?(key: string): unknown; config?: Record<string, unknown> } | undefined;
  let value: unknown;
  if (vault && typeof vault.getConfig == 'function') value = vault.getConfig(key);
  else if (vault?.config) value = vault.config[key];
  return (value === undefined || value === null ? EDITOR_CONFIG_DEFAULTS[key] : value) as EditorConfig[K];
}
