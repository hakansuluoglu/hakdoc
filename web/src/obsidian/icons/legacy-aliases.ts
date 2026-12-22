/*
 * Icon ids from before the app adopted Lucide, kept because plugins still pass them to `setIcon`.
 * The table is interface compatibility data (design/compat/dom-and-css.md section 12): each old id
 * resolves to the Lucide icon named on the right, and the resulting element's class is
 * `lucide-<that name>`.
 *
 * Two things are deliberately absent:
 * - the 22 old ids that are also app-specific ids (`link`, `help`, `dice`, `vault`, ...): those are
 *   found in app-icons.ts before this table is consulted;
 * - `discord-filled` and `experiment-filled`, which resolve to nothing (see LEGACY_NULL_ALIASES).
 */
export const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  'create-new': 'edit', 'trash': 'trash-2', 'search': 'search', 'document': 'file', 'folder': 'folder-open',
  'pencil': 'edit-3', 'three-horizontal-bars': 'menu', 'dot-network': 'git-fork', 'audio-file': 'file-audio',
  'image-file': 'image', 'pdf-file': 'file-text', 'gear': 'settings', 'documents': 'files', 'blocks': 'layout-list',
  'go-to-file': 'file-input', 'presentation': 'monitor', 'cross-in-box': 'x-square', 'microphone': 'mic',
  'microphone-filled': 'mic', 'two-columns': 'columns', 'popup-open': 'arrow-up-right', 'checkmark': 'check',
  'hashtag': 'hash', 'left-arrow-with-tail': 'arrow-left', 'right-arrow-with-tail': 'arrow-right',
  'up-arrow-with-tail': 'arrow-up', 'down-arrow-with-tail': 'arrow-down', 'lines-of-text': 'align-left',
  'vertical-three-dots': 'more-vertical', 'pin': 'pin', 'magnifying-glass': 'search', 'info': 'info',
  'horizontal-split': 'separator-horizontal', 'vertical-split': 'separator-vertical',
  'calendar-with-checkmark': 'calendar-check', 'folder-minus': 'folder-minus', 'up-and-down-arrows': 'move-vertical',
  'cross': 'x', 'any-key': 'plus-circle', 'reset': 'rotate-ccw', 'star': 'star', 'crossed-star': 'star-off',
  'filled-pin': 'pin', 'enter': 'log-in', 'paper-plane': 'send', 'bullet-list': 'list',
  'expand-vertically': 'move-vertical', 'languages': 'languages', 'switch': 'repeat', 'pane-layout': 'layout',
  'install': 'download-cloud', 'sync': 'refresh-cw', 'check-in-circle': 'check-circle-2', 'forward-arrow': 'forward',
  'stacked-levels': 'folder-tree', 'note-glyph': 'sticky-note', 'tag-glyph': 'tag', 'price-tag-glyph': 'tag',
  'bold-glyph': 'bold', 'italic-glyph': 'italic', 'strikethrough-glyph': 'strikethrough',
  'highlight-glyph': 'highlighter', 'code-glyph': 'code-2', 'quote-glyph': 'quote', 'bullet-list-glyph': 'list',
  'number-list-glyph': 'list-ordered', 'checkbox-glyph': 'check-square', 'undo-glyph': 'undo-2',
  'redo-glyph': 'redo-2', 'up-chevron-glyph': 'chevron-up', 'down-chevron-glyph': 'chevron-down',
  'left-chevron-glyph': 'chevron-left', 'right-chevron-glyph': 'chevron-right', 'percent-sign-glyph': 'percent',
  'keyboard-glyph': 'keyboard', 'double-up-arrow-glyph': 'chevrons-up', 'double-down-arrow-glyph': 'chevrons-down',
  'image-glyph': 'paperclip', 'wrench-screwdriver-glyph': 'wrench', 'clock': 'clock',
  'plus-with-circle': 'plus-circle', 'minus-with-circle': 'minus-circle', 'indent-glyph': 'indent',
  'unindent-glyph': 'outdent', 'fullscreen': 'maximize', 'exit-fullscreen': 'minimize', 'cloud': 'cloud',
  'run-command': 'terminal', 'compress-glyph': 'minimize-2', 'enlarge-glyph': 'maximize-2',
  'scissors-glyph': 'scissors', 'up-curly-arrow-glyph': 'corner-right-up',
  'down-curly-arrow-glyph': 'corner-right-down', 'plus-minus-glyph': 'diff', 'add-note-glyph': 'file-plus',
  'duplicate-glyph': 'copy', 'clock-glyph': 'clock', 'calendar-glyph': 'calendar-days',
  'command-glyph': 'terminal-square', 'file-explorer-glyph': 'files', 'graph-glyph': 'git-fork',
  'import-glyph': 'download', 'navigate-glyph': 'navigation', 'open-elsewhere-glyph': 'arrow-up-right',
  'presentation-glyph': 'monitor', 'paper-plane-glyph': 'send', 'restore-file-glyph': 'rotate-ccw',
  'search-glyph': 'search', 'star-glyph': 'star', 'play-audio-glyph': 'play-circle',
  'stop-audio-glyph': 'stop-circle', 'tomorrow-glyph': 'calendar-plus', 'wand-glyph': 'wand',
  'workspace-glyph': 'layout', 'yesterday-glyph': 'calendar-minus', 'merge-files-glyph': 'git-merge',
  'merge-files': 'git-merge', 'two-blank-pages': 'copy', 'scissors': 'scissors', 'paste': 'clipboard-check',
  'paste-text': 'clipboard-type', 'split': 'git-branch-plus', 'select-all-text': 'box-select', 'wand': 'wand-2',
  'github-glyph': 'file-code', 'reading-glasses': 'glasses', 'user-manual-filled': 'book-open',
  'chat-bubbles-filled': 'message-circle',
};

/** Old ids that are known to the alias table but draw nothing: `getIcon` returns `null` for them. */
export const LEGACY_NULL_ALIASES: ReadonlySet<string> = new Set(['discord-filled', 'experiment-filled']);
