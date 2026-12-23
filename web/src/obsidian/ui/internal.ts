// Seams owned by ui/: undocumented members of the overlay classes and the transient layers ui/ mounts.
// Types only. Spec references: DC = design/compat/dom-and-css.md, ED = editor.md,
// PS = plugin-surface.md, GD = globals-and-dom.md.
import type * as O from 'obsidian';
import type { AppInternal } from '../internal';

/** `Modal` instance fields beyond the typings; the public ones are `containerEl`, `modalEl`, `titleEl`, `contentEl` [DC §7.1]. */
export interface ModalInternal extends O.Modal {
  /** `div.modal-bg`, first child of `.modal-container` [DC §7.1]. */
  bgEl: HTMLElement;
  /** `div.modal-header`, parent of `titleEl` [DC §7.1]. */
  headerEl: HTMLElement;
}

/** `Menu` beyond the typings. */
export interface MenuInternal extends O.Menu {
  /**
   * Declares the section order for this menu. Kanban calls it with an array of section ids before
   * `workspace.handleExternalLinkContextMenu` (plugins: call site in Kanban 2.0.51; not covered by the
   * compat specs, so the return value is not observed). The host's section ids are listed in [ED §3.4].
   */
  addSections(sections: string[]): this;
}

/**
 * `MenuItem` beyond the typings: submenus. Plugins: call sites in Kanban 2.0.51
 * (`item.setTitle(…).setIcon(…).setSubmenu()`, then `addItem` on the result) and Copilot
 * (`item.setSubmenu(); item.submenu`). Not covered by the compat specs.
 */
export interface MenuItemInternal extends O.MenuItem {
  /** The menu this item opens; `null` until `setSubmenu()` is called [plugins: Copilot reads it right after `setSubmenu()`]. */
  submenu: O.Menu | null;
  /** Makes the item open a submenu (`has-submenu`, chevron icon [DC §7.5]) and returns that menu; repeated calls return the same one [plugins: Kanban, Copilot]. */
  setSubmenu(): O.Menu;
}

/** The list object behind a suggestion popup (`PopoverSuggest#suggestions`) [ED §4.3]. */
export interface SuggestChooser<T> {
  /** Replaces the rows; each row is `div.suggestion-item`, exactly one carries `is-selected` [DC §7.2-7.3]. */
  setSuggestions(values: T[]): void;
}

/**
 * `PopoverSuggest` base members that `EditorSuggest` (editor/) and `AbstractInputSuggest` build on
 * [ED §4.3]. Kanban reads `suggestEl` on its own `EditorSuggest` subclass in the constructor [PS §4.3].
 * LOAD PATH (Kanban constructs two suggests in `onload`).
 */
export interface PopoverSuggestInternal<T> extends O.PopoverSuggest<T> {
  /** `div.suggestion-container`, appended to `body` while open [DC §7.3]. LOAD PATH (Kanban adds a class to it in its suggest's constructor). */
  suggestEl: HTMLElement;
  /** `div.suggestion` inside `suggestEl` [ED §4.3]. */
  suggestInnerEl: HTMLElement;
  /** The chooser that renders the rows [ED §4.3]. */
  suggestions: SuggestChooser<T>;
  /** Whether the popup is attached [ED §4.3]. */
  isOpen: boolean;
  /** Positions the popup against a rectangle; the second argument is observed by arity only [ED §4.3]. */
  reposition(rect: DOMRect | { left: number; right: number; top: number; bottom: number }, dir?: unknown): void;
}

/**
 * Transient layers ui/ creates as direct children of `document.body`, each removed when closed
 * [DC §2.1]. No other owner may create elements with these root classes.
 */
export type UiBodyLayer =
  | '.modal-container'
  | '.menu'
  | '.suggestion-bg'
  | '.suggestion-container'
  | '.popover.hover-popover'
  | '.tooltip'
  | '.notice-container';

/**
 * ui/'s built-in registrar (see `BuiltinRegistrar` in ../internal). It installs the delegated
 * `[aria-label]` tooltip handler on `body`, which honours `data-tooltip-position`, `-delay`,
 * `-classes`, `-gap` and stays silent while `body` has `is-grabbing` [GD §12.3, DC §7.7].
 */
export type UiBuiltins = (app: AppInternal) => void;
