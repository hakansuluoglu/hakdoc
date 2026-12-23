// Small widgets shared by the host's own features (core plugins, settings, workspace chrome).
// Not part of the `obsidian` module.
import type * as O from 'obsidian';
import { getIcon, setIcon } from '../icons/icons';
import { TextComponent } from './components/text';
import { addClassList, makeButtonLike, setContent } from './dom-util';
import { ConfirmationModal } from './modal';
import { t } from './strings';
import { setTooltip } from './tooltip';

// ---------------------------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------------------------

export interface ConfirmOptions {
  title: string;
  /** The question or explanation under the title. */
  message?: string | DocumentFragment;
  /** Label of the confirming button. Default "Confirm". */
  cta?: string;
  /** Label of the dismissing button. Default "Cancel". */
  cancel?: string;
  /** Styles the confirming button as destructive (deleting, overwriting). */
  warning?: boolean;
  /** Extra classes for `.modal`. */
  cls?: string;
}

/**
 * Asks a yes/no question in a confirmation dialog. Resolves `true` when the user confirms and
 * `false` for every way of dismissing it (cancel button, Escape, backdrop, close button).
 */
export function confirm(app: O.App, options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let confirmed = false;
    const modal = new ConfirmationModal(app);
    modal.setTitle(options.title);
    if (options.message !== undefined) modal.setContent(options.message);
    if (options.cls) modal.addClass(options.cls);
    modal.addButton((button) => {
      button.setButtonText(options.cta ?? t('confirm')).onClick(() => {
        confirmed = true;
      });
      if (options.warning) button.setWarning();
      else button.setCta();
      button.setInitialFocus();
    });
    modal.addCancelButton(options.cancel);
    modal.setCloseCallback(() => resolve(confirmed));
    modal.open();
  });
}

export interface PromptOptions {
  title: string;
  /** Text above the input. */
  message?: string | DocumentFragment;
  /** Initial text, selected when the dialog opens. */
  value?: string;
  placeholder?: string;
  /** Label of the accepting button. Default "OK". */
  cta?: string;
  /** Label of the dismissing button. Default "Cancel". */
  cancel?: string;
  /** Returns an error text to keep the dialog open, or nothing to accept the value. */
  validate?: (value: string) => string | null | undefined | void;
  /** Extra classes for `.modal`. */
  cls?: string;
}

/**
 * Asks for one line of text. Resolves with the text when the user accepts (button or Enter) and
 * with `null` when the dialog is dismissed.
 */
export function prompt(app: O.App, options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const modal = new ConfirmationModal(app);
    modal.setTitle(options.title);
    if (options.message !== undefined) modal.contentEl.createDiv({ cls: 'modal-prompt-message' }, (el) => setContent(el, options.message));
    if (options.cls) modal.addClass(options.cls);
    const text = new TextComponent(modal.contentEl);
    text.inputEl.addClass('modal-prompt-input');
    text.inputEl.setAttribute('aria-label', options.title);
    if (options.placeholder) text.setPlaceholder(options.placeholder);
    text.setValue(options.value ?? '');
    const errorEl = modal.contentEl.createDiv({ cls: 'modal-prompt-error', attr: { role: 'alert' } });
    errorEl.hide();

    /** Returns whether the value was accepted. */
    const accept = (): boolean => {
      const value = text.getValue();
      const problem = options.validate?.(value);
      if (problem) {
        errorEl.setText(problem);
        errorEl.show();
        text.inputEl.focus();
        return false;
      }
      result = value;
      return true;
    };
    text.onChange(() => errorEl.hide());
    modal.scope.register([], 'Enter', (evt) => {
      if (evt.isComposing) return;
      // Enter on the cancel button means cancel, as everywhere else.
      if (evt.target instanceof HTMLButtonElement) return;
      if (accept()) modal.close();
      return false;
    });
    // A truthy result keeps the dialog open.
    modal.addButton((button) => button.setButtonText(options.cta ?? t('ok')).setCta().onClick(() => !accept()));
    modal.addCancelButton(options.cancel);
    modal.setCloseCallback(() => resolve(result));
    modal.open();
    text.inputEl.focus();
    text.inputEl.select();
  });
}

// ---------------------------------------------------------------------------------------------
// Clickable icon
// ---------------------------------------------------------------------------------------------

export interface ClickableIconOptions {
  icon: O.IconName;
  /** Accessible name and tooltip (`aria-label`). */
  label: string;
  /** Element kind; the reference uses all three [DC §6]. Default `div`. */
  tag?: 'div' | 'span' | 'button';
  /** Extra classes, space separated. */
  cls?: string;
  onClick?: (evt: MouseEvent) => unknown;
  tooltip?: O.TooltipOptions;
  /** Insert as the first child instead of the last. */
  prepend?: boolean;
}

/**
 * The one icon-button shape: `div|span|button.clickable-icon[aria-label]` > `svg.svg-icon` [DC §6].
 * Non-button elements are made focusable and answer Enter and Space.
 */
export function createClickableIcon(parent: HTMLElement | null, options: ClickableIconOptions): HTMLElement {
  const el = createEl(options.tag ?? 'div', { cls: 'clickable-icon' });
  if (options.cls) addClassList(el, options.cls);
  setTooltip(el, options.label, options.tooltip);
  setIcon(el, options.icon);
  if (el instanceof HTMLButtonElement) el.type = 'button';
  else makeButtonLike(el);
  if (options.onClick) {
    const onClick = options.onClick;
    el.addEventListener('click', (evt) => {
      if (el.getAttribute('aria-disabled') === 'true') return;
      void onClick(evt as MouseEvent);
    });
  }
  if (parent) {
    if (options.prepend) parent.prepend(el);
    else parent.appendChild(el);
  }
  return el;
}

// ---------------------------------------------------------------------------------------------
// Tree item
// ---------------------------------------------------------------------------------------------

export interface TreeItemOptions {
  /** Row label; a string becomes text, a fragment is appended as is. */
  text?: string | DocumentFragment;
  /** Extra classes for `.tree-item` (e.g. `nav-folder`). */
  cls?: string;
  /** Extra classes for `.tree-item-self` (e.g. `nav-folder-title`). */
  selfCls?: string;
  /** Extra classes for `.tree-item-inner` (e.g. `nav-folder-title-content`). */
  innerCls?: string;
  /** Extra classes for `.tree-item-children` (e.g. `nav-folder-children`). */
  childrenCls?: string;
  /** Gives the row a fold arrow and a children container. */
  collapsible?: boolean;
  /** Initial fold state of a collapsible row. Default expanded. */
  collapsed?: boolean;
  /** An icon in front of the label (`.tree-item-icon`), for rows without a fold arrow. */
  icon?: O.IconName;
  /** Count badge text (`.tree-item-flair`). */
  flair?: string;
  /** Adds `is-clickable` to the row. Default true. */
  clickable?: boolean;
  /** Called for a click on the row (not on its fold arrow). */
  onClick?: (evt: MouseEvent) => unknown;
  /** Called after the fold state changed through `setCollapsed` or `toggle`. */
  onToggle?: (collapsed: boolean, item: TreeItem) => unknown;
  /** Makes a click anywhere on a collapsible row toggle it (section headers). Default false: only the arrow toggles. */
  toggleOnRowClick?: boolean;
}

/**
 * One row of a tree pane with the shared structure [DC §4]:
 * `.tree-item` > `.tree-item-self` (> `.tree-item-icon` ? + `.tree-item-inner` + `.tree-item-flair-outer` ?)
 * + `.tree-item-children` ?. Folding puts `is-collapsed` on `.tree-item` and on the arrow, and hides the children.
 */
export class TreeItem {
  /** `div.tree-item`. */
  el: HTMLElement;
  /** `div.tree-item-self`: the row. */
  selfEl: HTMLElement;
  /** `div.tree-item-icon` (with `collapse-icon` on a collapsible row), or `null`. */
  iconEl: HTMLElement | null;
  /** `div.tree-item-inner`: the label. */
  innerEl: HTMLElement;
  /** `div.tree-item-flair-outer`, created with the first flair. */
  flairOuterEl: HTMLElement | null;
  /** `span.tree-item-flair`. */
  flairEl: HTMLElement | null;
  /** `div.tree-item-children`; `null` on a row that cannot have children. */
  childrenEl: HTMLElement | null;
  collapsible: boolean;
  collapsed: boolean;
  private onToggle: TreeItemOptions['onToggle'];

  constructor(parent: HTMLElement | null, options: TreeItemOptions = {}) {
    this.collapsible = Boolean(options.collapsible);
    this.collapsed = false;
    this.onToggle = options.onToggle;
    this.flairOuterEl = null;
    this.flairEl = null;

    this.el = createDiv('tree-item');
    if (options.cls) addClassList(this.el, options.cls);
    this.selfEl = this.el.createDiv('tree-item-self');
    if (options.clickable !== false) this.selfEl.addClass('is-clickable');
    if (options.selfCls) addClassList(this.selfEl, options.selfCls);

    if (this.collapsible) {
      this.selfEl.addClass('mod-collapsible');
      this.iconEl = this.selfEl.createDiv('tree-item-icon collapse-icon');
      const arrow = getIcon('right-triangle');
      if (arrow) this.iconEl.appendChild(arrow);
      this.iconEl.addEventListener('click', (evt) => {
        evt.stopPropagation();
        this.toggle();
      });
    } else if (options.icon) {
      this.iconEl = this.selfEl.createDiv('tree-item-icon');
      setIcon(this.iconEl, options.icon);
    } else {
      this.iconEl = null;
    }

    this.innerEl = this.selfEl.createDiv('tree-item-inner');
    if (options.innerCls) addClassList(this.innerEl, options.innerCls);
    if (options.text !== undefined) setContent(this.innerEl, options.text);
    if (options.flair !== undefined) this.setFlair(options.flair);

    if (this.collapsible) {
      this.childrenEl = this.el.createDiv('tree-item-children');
      if (options.childrenCls) addClassList(this.childrenEl, options.childrenCls);
      this.selfEl.setAttribute('aria-expanded', 'true');
    } else {
      this.childrenEl = null;
    }

    const { onClick, toggleOnRowClick } = options;
    if (onClick || toggleOnRowClick) {
      this.selfEl.addEventListener('click', (evt) => {
        if (toggleOnRowClick && this.collapsible) this.toggle();
        void onClick?.(evt);
      });
    }
    if (options.collapsed) this.setCollapsed(true, true);
    if (parent) parent.appendChild(this.el);
  }

  /** Folds or unfolds the row. `silent` skips the `onToggle` callback (restoring saved state). */
  setCollapsed(collapsed: boolean, silent: boolean = false): this {
    if (!this.collapsible || this.collapsed === collapsed) return this;
    this.collapsed = collapsed;
    this.el.toggleClass('is-collapsed', collapsed);
    this.iconEl?.toggleClass('is-collapsed', collapsed);
    this.selfEl.setAttribute('aria-expanded', String(!collapsed));
    if (this.childrenEl) this.childrenEl.style.display = collapsed ? 'none' : '';
    if (!silent) void this.onToggle?.(collapsed, this);
    return this;
  }

  toggle(): this {
    return this.setCollapsed(!this.collapsed);
  }

  /** Sets or removes (`null`) the count badge. */
  setFlair(text: string | null): this {
    if (text === null) {
      this.flairOuterEl?.remove();
      this.flairOuterEl = null;
      this.flairEl = null;
      return this;
    }
    if (!this.flairOuterEl) {
      this.flairOuterEl = this.selfEl.createDiv('tree-item-flair-outer');
      this.flairEl = this.flairOuterEl.createSpan('tree-item-flair');
    }
    this.flairEl?.setText(text);
    return this;
  }

  /** Marks the row as the current one (`is-active`). */
  setActive(active: boolean): this {
    this.selfEl.toggleClass('is-active', active);
    return this;
  }

  /** Adds a child row. The item must be collapsible. */
  addChild(options: TreeItemOptions = {}): TreeItem {
    if (!this.childrenEl) throw new Error('TreeItem.addChild: the item is not collapsible');
    return new TreeItem(this.childrenEl, options);
  }
}

/** Builds one tree row; see `TreeItem`. */
export function createTreeItem(parent: HTMLElement | null, options: TreeItemOptions = {}): TreeItem {
  return new TreeItem(parent, options);
}
