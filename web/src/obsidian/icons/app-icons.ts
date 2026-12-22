/*
 * The app's own icon ids: names that are not Lucide names (or that deliberately differ from the
 * Lucide icon of the same name) but that plugins, themes and the app shell ask for by id
 * (design/compat/dom-and-css.md section 12 lists them).
 *
 * Every drawing here is ours. Where a Lucide icon says the same thing, the id simply points at it;
 * the rest are simple original shapes on the same 24-unit grid, drawn for the same stroke style
 * (no fill, 2-unit round strokes, which the wrapper element supplies).
 */
export type AppIcon =
  /** Uses the drawing of this Lucide icon. */
  | { lucide: string }
  /** Inner SVG markup of an original drawing. */
  | { body: string };

export const APP_ICONS: Readonly<Record<string, AppIcon>> = {
  // --- Workspace chrome ---
  // Themes style and animate the two shapes separately, so both class names are part of the contract.
  'sidebar-toggle-button-icon': {
    body:
      '<rect class="sidebar-toggle-icon-outer" x="3" y="4" width="18" height="16" rx="2"/>' +
      '<rect class="sidebar-toggle-icon-inner" x="6" y="7" width="3" height="10" rx="1"/>',
  },
  'sidebar-left': { lucide: 'panel-left' },
  'sidebar-right': { lucide: 'panel-right' },
  // Two tab heads on a shared baseline.
  tabs: {
    body:
      '<path d="M3 20V7a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2h8a2 2 0 0 1 2 2v9"/>' +
      '<path d="M11 7a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v2"/>' +
      '<path d="M2 20h20"/>',
  },
  // A pane with one tab head.
  'tab-frame': {
    body: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M5 8V6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  },
  // The fold arrow of every tree and heading. Points down (expanded); CSS rotates it when collapsed.
  'right-triangle': { body: '<path d="M3 8l9 9 9-9"/>' },
  'left-arrow': { lucide: 'chevron-left' },
  'right-arrow': { lucide: 'chevron-right' },
  vault: { lucide: 'vault' },
  'open-vault': { lucide: 'folder-open' },
  help: { lucide: 'circle-question-mark' },
  // A keyboard with a "dismiss" chevron under it.
  'keyboard-toggle': {
    body:
      '<rect x="2" y="3" width="20" height="12" rx="2"/>' +
      '<path d="M6 7h.01"/><path d="M10 7h.01"/><path d="M14 7h.01"/><path d="M18 7h.01"/><path d="M7 11h10"/>' +
      '<path d="m9 19 3 2 3-2"/>',
  },

  // --- Links and files ---
  link: { lucide: 'link' },
  'link-glyph': { lucide: 'link-2' },
  'broken-link': { lucide: 'unlink' },
  'links-coming-in': { lucide: 'file-input' },
  'links-going-out': { lucide: 'file-output' },
  'sheets-in-box': { lucide: 'archive' },
  // A star heading a list.
  'star-list': {
    body:
      '<path d="M6.5 3.3 7.6 6l2.9.2-2.3 1.9.8 2.8-2.5-1.6L4 10.9l.8-2.8-2.3-1.9L5.4 6z"/>' +
      '<path d="M14 7h7"/><path d="M3 15h18"/><path d="M3 20h18"/>',
  },

  // --- Editor toolbar glyphs ---
  'bracket-glyph': { lucide: 'brackets' },
  'box-glyph': { lucide: 'square' },
  'heading-glyph': { lucide: 'heading' },
  'question-mark-glyph': { lucide: 'circle-question-mark' },
  'dice-glyph': { lucide: 'dice-5' },
  dice: { lucide: 'dices' },
  'uppercase-lowercase-a': { lucide: 'case-sensitive' },
  // A check mark drawn smaller than Lucide's, for dense rows.
  'check-small': { body: '<path d="m8 12.5 3 3 5-6.5"/>' },

  // --- Status ---
  'refresh-cw-off': { lucide: 'refresh-cw-off' },
  // Two arrows chasing each other, drawn smaller than Lucide's refresh icon for the status bar.
  'sync-small': {
    body:
      '<path d="M7 9.5A5.5 5.5 0 0 1 17 11"/><path d="M17 7.5V11h-3.5"/>' +
      '<path d="M17 14.5A5.5 5.5 0 0 1 7 13"/><path d="M7 16.5V13h3.5"/>',
  },
  paused: { lucide: 'circle-pause' },
  experiment: { lucide: 'flask-conical' },
  // Not the brand mark (we do not ship third-party logos): a neutral "community chat" icon.
  discord: { lucide: 'messages-square' },

  // --- Canvas ---
  'stack-horizontal': { lucide: 'gallery-horizontal' },
  'stack-vertical': { lucide: 'gallery-vertical' },
  'stretch-horizontal': { lucide: 'stretch-horizontal' },
  'stretch-vertical': { lucide: 'stretch-vertical' },
  'distribute-space-horizontal': { lucide: 'align-horizontal-space-between' },
  'distribute-space-vertical': { lucide: 'align-vertical-space-between' },
  'zoom-to-selection': { lucide: 'scan-search' },
  'create-group': { lucide: 'group' },
  'snap-to-object': { lucide: 'magnet' },
  'line-horizontal': { lucide: 'minus' },
  'aspect-ratio': { lucide: 'ratio' },
  // Two upright rectangles side by side.
  'rectangle-vertical-double': {
    body: '<rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/>',
  },
};

/**
 * Names the reference app's Lucide set has but the installed lucide-static does not (brand icons
 * were dropped from Lucide). Each points at the Lucide icon that stands in for it.
 */
export const LUCIDE_SUBSTITUTES: Readonly<Record<string, string>> = {
  github: 'git-branch',
};
