// The app shell of dom-and-css §9 (the mobile profile, which HakDoc presents on every device),
// with the tab group, leaf and view header trees of §3.3-3.5.
import { div, el, hide, icon, iconButton, resizeHandle, span, type Attrs } from './dom';
import { Editor, type EditorOptions } from './editor';
import { readingView, type Prop, type Rendered } from './markdown';
import { buildPane, PANES, type PaneId, type PaneVariant } from './panes';
import { NOTE_TITLE, VAULT_NAME } from './text';
import { viewHeader, type ViewAction } from './view-header';

export { viewHeader, DEFAULT_ACTIONS, type ViewAction } from './view-header';

export type DrawerState = 'pinned' | 'open' | 'closed';

export const isPhone = (): boolean => document.body.hasClass('is-phone');

// --- tab groups ---------------------------------------------------------------------------------

export interface TabSpec {
  title: string;
  type?: string;
  icon?: string;
  pinned?: boolean;
}

export interface TabGroupOptions {
  tabs: TabSpec[];
  /** Index of the visible tab (`is-active`). */
  active: number;
  /** The group holds the window's active leaf (`mod-active` on group, header and leaf). */
  focused?: boolean;
  top?: boolean;
  leftSpace?: boolean;
  rightSpace?: boolean;
  visible?: boolean;
  stacked?: boolean;
  /** Fills the `.workspace-leaf-content` of tab `index`; without it inactive leaves stay deferred. */
  leaf: (content: HTMLElement, index: number, leaf: HTMLElement) => void;
}

export function tabHeader(parent: Node, tab: TabSpec, state: { active?: boolean; focused?: boolean } = {}, attr?: Attrs): HTMLDivElement {
  const type = tab.type ?? 'markdown';
  const header = div(parent, `workspace-tab-header tappable${state.active ? ' is-active' : ''}${state.active && state.focused ? ' mod-active' : ''}`, undefined, {
    draggable: 'true',
    'aria-label': tab.title,
    'data-type': type,
    'data-tooltip-delay': 300,
    ...attr,
  });
  const inner = div(header, 'workspace-tab-header-inner');
  icon(div(inner, 'workspace-tab-header-inner-icon'), tab.icon ?? (type === 'empty' ? 'lucide-file' : 'lucide-file-text'));
  div(inner, 'workspace-tab-header-inner-title', tab.title);
  const status = div(inner, 'workspace-tab-header-status-container');
  if (tab.pinned) icon(div(status, 'workspace-tab-header-status-icon mod-pinned', undefined, { 'aria-label': 'Pinned' }), 'lucide-pin');
  icon(div(inner, 'workspace-tab-header-inner-close-button', undefined, { 'aria-label': 'Close' }), 'lucide-x');
  return header;
}

export function sidebarToggle(parent: Node, side: 'left' | 'right'): HTMLDivElement {
  const role = side === 'left' ? 'mod-primary mod-left' : 'mod-secondary mod-right';
  const toggle = div(parent, `sidebar-toggle-button ${role}`, undefined, { 'aria-label': side === 'left' ? 'Toggle left sidebar' : 'Toggle right sidebar' });
  icon(div(toggle, 'clickable-icon'), 'sidebar-toggle-button-icon');
  return toggle;
}

export function leaf(parent: Node, options: { type: string; mode?: 'source' | 'preview'; active?: boolean; highlighted?: boolean; deferred?: boolean }): { leaf: HTMLDivElement; content: HTMLDivElement } {
  const leafEl = div(parent, `workspace-leaf${options.active ? ' mod-active' : ''}${options.highlighted ? ' is-highlighted' : ''}`);
  resizeHandle(leafEl);
  const attr: Attrs = { 'data-type': options.deferred ? 'undefined' : options.type };
  if (options.mode && !options.deferred) attr['data-mode'] = options.mode;
  const content = div(leafEl, `workspace-leaf-content${options.deferred ? ' node-insert-event' : ''}`, undefined, attr);
  return { leaf: leafEl, content };
}

/** One `.workspace-tabs` group with its header row and leaves (§3.3; §9 for the toggle order). */
export function tabGroup(parent: Node, options: TabGroupOptions): { group: HTMLDivElement; headers: HTMLDivElement; container: HTMLDivElement } {
  const classes = [
    'workspace-tabs',
    options.focused ? 'mod-active' : '',
    options.visible ? 'mod-visible' : '',
    options.top ? 'mod-top' : '',
    options.leftSpace ? 'mod-top-left-space' : '',
    options.rightSpace ? 'mod-top-right-space' : '',
    options.stacked ? 'mod-stacked' : '',
  ];
  const group = div(parent, classes.filter(Boolean).join(' '));
  // On the phone profile the workspace hides every tab group that is not on screen, inline (decision 26).
  if (isPhone() && !options.visible) group.style.display = 'none';
  resizeHandle(group);
  const headerContainer = div(group, 'workspace-tab-header-container');
  if (options.leftSpace) sidebarToggle(headerContainer, 'left');
  const headers = div(headerContainer, 'workspace-tab-header-container-inner', undefined, { style: '--animation-dur: 250ms;' });
  icon(span(div(headerContainer, 'workspace-tab-header-new-tab'), 'clickable-icon', undefined, { 'aria-label': 'New tab' }), 'lucide-plus');
  div(headerContainer, 'workspace-tab-header-spacer');
  icon(span(div(headerContainer, 'workspace-tab-header-tab-list'), 'clickable-icon', undefined, { 'aria-label': 'Tab list' }), 'lucide-chevron-down');
  if (options.rightSpace) sidebarToggle(headerContainer, 'right');
  const container = div(group, 'workspace-tab-container');

  options.tabs.forEach((tab, index) => {
    const active = index === options.active;
    const count = options.tabs.length;
    // Stacked groups move every header in front of its leaf and place both with inline offsets (§3.3).
    const stackedAttr: Attrs | undefined = options.stacked ? { style: `left: ${index * 40}px; right: ${(count - 1 - index) * 40}px;` } : undefined;
    tabHeader(options.stacked ? container : headers, tab, { active, focused: options.focused }, stackedAttr);
    const shown = active || options.stacked === true;
    const made = leaf(container, { type: tab.type ?? 'markdown', active: active && options.focused, deferred: !shown });
    if (options.stacked) {
      made.leaf.setCssStyles({ left: `${(index + 1) * 40}px`, minWidth: '700px', maxWidth: '700px' });
      if (index === count - 1) made.leaf.addClass('is-hidden');
    }
    if (shown) options.leaf(made.content, index, made.leaf);
    else hide(made.leaf);
  });
  return { group, headers, container };
}

// --- leaves -------------------------------------------------------------------------------------

export interface MarkdownLeafOptions {
  mode: 'preview' | 'source' | 'live';
  title?: string;
  crumbs?: string[];
  actions?: ViewAction[];
  props?: Prop[];
  /** Reading-view sections. */
  fill?: (md: Rendered) => void;
  backlinks?: (host: HTMLElement) => void;
  /** Editor settings and lines for the two editing modes. */
  editor?: Partial<EditorOptions>;
}

/** Fills a markdown leaf: header, then both mode subtrees with the inactive one hidden inline (§5). */
export function markdownLeaf(content: HTMLElement, options: MarkdownLeafOptions): { editor: Editor; reading: HTMLElement } {
  const title = options.title ?? NOTE_TITLE;
  content.setAttribute('data-type', 'markdown');
  content.setAttribute('data-mode', options.mode === 'preview' ? 'preview' : 'source');
  viewHeader(content, { title, crumbs: options.crumbs ?? ['Projeler', 'Bahçe'], actions: options.actions });
  const viewContent = div(content, 'view-content');
  const editing = options.mode !== 'preview';
  const editor = new Editor(viewContent, { live: options.mode !== 'source', title, props: options.props, ...(editing ? options.editor : {}) });
  const reading = readingView(viewContent, { title, props: options.props, fill: editing ? undefined : options.fill, backlinks: editing ? undefined : options.backlinks });
  hide(editing ? reading : editor.sourceEl);
  return { editor, reading };
}

export const EMPTY_ACTIONS: Array<[iconId: string, label: string, hotkey: string]> = [
  ['lucide-file-plus', 'Create new note', '⌘ N'],
  ['lucide-file-search', 'Go to file', '⌘ O'],
  ['lucide-x', 'Close', '⌘ W'],
];

/** The empty tab of §3.4. */
export function emptyLeaf(content: HTMLElement): void {
  content.setAttribute('data-type', 'empty');
  viewHeader(content, { title: 'New tab', crumbs: [], editable: false, backDisabled: true, actions: [{ icon: 'lucide-more-vertical', label: 'More options' }] });
  const state = div(div(content, 'view-content'), 'empty-state');
  const container = div(state, 'empty-state-container');
  div(container, 'empty-state-title', 'No file is open');
  const list = div(container, 'empty-state-action-list');
  for (const [iconId, label, hotkey] of EMPTY_ACTIONS) {
    const action = div(list, 'text-icon-button tappable mod-pill empty-state-action', undefined, { role: 'button', tabindex: 0, 'aria-label': label });
    icon(span(action, 'text-button-icon'), iconId);
    span(action, 'text-button-label', label);
    span(action, 'empty-state-hotkey', hotkey);
  }
}

// --- drawers ------------------------------------------------------------------------------------

export interface DrawerOptions {
  state: DrawerState;
  panes: PaneId[];
  active: PaneId | null;
  variant?: PaneVariant;
  pickerOpen?: boolean;
}

const RIBBON: Array<[iconId: string, label: string]> = [
  ['lucide-file-search', 'Open quick switcher'],
  ['lucide-git-fork', 'Open graph view'],
  ['lucide-layout-dashboard', 'Create new canvas'],
  ['lucide-calendar', "Open today's daily note"],
  ['lucide-terminal', 'Open command palette'],
  ['lucide-dice-5', 'Open random note'],
];

function paneHeaderInner(header: HTMLElement, id: PaneId, tagName: 'div' | 'span', chevron: boolean): void {
  const inner = div(header, 'workspace-tab-header-inner');
  icon(el(inner, tagName, 'workspace-tab-header-inner-icon'), PANES[id].icon);
  el(inner, tagName, 'workspace-tab-header-inner-title', PANES[id].title);
  if (chevron) icon(div(inner, 'workspace-tab-header-inner-chevron'), 'lucide-chevrons-up-down');
}

/** One drawer of §9. The left one carries the ribbon strip and the vault switcher. */
export function drawer(workspace: HTMLElement, side: 'left' | 'right', options: DrawerOptions): HTMLDivElement {
  const left = side === 'left';
  const drawerEl = div(workspace, `workspace-drawer ${left ? 'mod-primary mod-left' : 'mod-secondary mod-right'}${options.state === 'pinned' ? ' is-pinned' : ''}`);
  // What the workspace writes inline (design/seams.md, decision 26): a closed drawer is not displayed.
  if (options.state === 'closed') drawerEl.style.display = 'none';
  const inner = div(drawerEl, 'workspace-drawer-inner');

  if (left) {
    const ribbon = div(inner, 'side-dock-ribbon mod-primary mod-left workspace-drawer-ribbon');
    const actions = div(ribbon, 'side-dock-actions');
    for (const [iconId, label] of RIBBON) {
      iconButton(actions, 'div', 'side-dock-ribbon-action', iconId, label, { 'data-tooltip-position': 'right', 'data-tooltip-delay': 300 });
    }
    div(ribbon, 'side-dock-settings');
  }

  const header = div(inner, 'workspace-drawer-header');
  const headerLeft = div(header, 'workspace-drawer-header-left');
  const name = div(headerLeft, 'workspace-drawer-header-name');
  const info = div(headerLeft, 'workspace-drawer-header-info');
  if (left) {
    const switcher = el(name, 'label', 'workspace-drawer-header-switcher');
    span(switcher, 'workspace-drawer-header-name-text', VAULT_NAME);
    icon(span(switcher, 'workspace-drawer-header-name-chevron'), 'lucide-chevrons-up-down');
    const select = el(switcher, 'select');
    for (const vault of [VAULT_NAME, 'Okuma notları', 'Archive 2019–2024']) el(select, 'option', '', vault);
    info.setText('1.284 files, 96 folders');
    iconButton(header, 'div', 'workspace-drawer-header-icon mod-raised mod-settings', 'lucide-settings', 'Settings');
  } else {
    div(name, 'workspace-drawer-header-name-text', NOTE_TITLE);
    for (const item of ['3 backlinks', '412 words', '2.731 characters']) div(info, 'workspace-drawer-header-info-item', item);
  }
  iconButton(header, 'div', 'workspace-drawer-header-icon mod-raised mod-pin', options.state === 'pinned' ? 'lucide-pin-off' : 'lucide-pin', options.state === 'pinned' ? 'Unpin' : 'Pin');

  const tabContainer = div(inner, 'workspace-drawer-tab-container');
  const activeContainer = div(tabContainer, 'workspace-drawer-active-tab-container');
  const picker = div(activeContainer, `workspace-drawer-tab-options${options.pickerOpen ? '' : ' is-collapsed'}`);
  if (options.active) {
    paneHeaderInner(div(picker, 'workspace-tab-header workspace-drawer-tab-select', undefined, { 'data-ignore-swipe': 'true' }), options.active, 'span', true);
  }
  const list = div(picker, 'workspace-drawer-tab-options-list');
  for (const id of options.panes) {
    const row = div(list, `workspace-tab-header tappable${id === options.active ? ' is-active' : ''}`, undefined, { 'data-type': PANES[id].type, 'aria-label': PANES[id].title, draggable: 'false' });
    paneHeaderInner(row, id, 'div', false);
  }
  const tabContent = div(activeContainer, 'workspace-drawer-active-tab-content');
  if (options.active) {
    const made = leaf(tabContent, { type: PANES[options.active].type });
    buildPane(made.content, options.active, options.variant ?? 'default');
  } else {
    el(div(tabContent, 'workspace-sidedock-empty-state'), 'p', 'u-muted', 'Drag a tab here to add it to this sidebar.');
  }
  resizeHandle(drawerEl);
  return drawerEl;
}

// --- chrome below the workspace -----------------------------------------------------------------

export interface StatusItem {
  plugin: string;
  segments: string[];
  icon?: string;
  clickable?: boolean;
}

export const DEFAULT_STATUS: StatusItem[] = [
  { plugin: 'backlink', segments: ['3 backlinks'], clickable: true },
  { plugin: 'editor-status', segments: [], icon: 'lucide-book-open', clickable: true },
  { plugin: 'word-count', segments: ['412 words', '2.731 characters'] },
  { plugin: 'sync', segments: ['Synced'], icon: 'lucide-check-circle-2' },
];

export function statusBar(app: HTMLElement, items: StatusItem[]): HTMLDivElement {
  const bar = div(app, 'status-bar');
  for (const item of items) {
    const attr: Attrs | undefined = item.clickable ? { 'aria-label': item.segments[0] ?? item.plugin, 'data-tooltip-position': 'top' } : undefined;
    const itemEl = div(bar, `status-bar-item plugin-${item.plugin}${item.clickable ? ' mod-clickable' : ''}`, undefined, attr);
    if (item.icon) icon(span(itemEl, 'status-bar-item-icon'), item.icon);
    for (const segment of item.segments) span(itemEl, 'status-bar-item-segment', segment);
  }
  return bar;
}

export function mobileNavbar(app: HTMLElement, tabCount: number): HTMLDivElement {
  const bar = div(app, 'mobile-navbar mod-raised');
  const actions = div(bar, 'mobile-navbar-actions');
  iconButton(div(actions, 'mobile-navbar-action mobile-navbar-action-back'), 'button', '', 'lucide-chevron-left', 'Navigate back', { 'aria-disabled': 'false' });
  iconButton(div(actions, 'mobile-navbar-action mobile-navbar-action-forward'), 'button', '', 'lucide-chevron-right', 'Navigate forward', { 'aria-disabled': 'true' });
  iconButton(div(actions, 'mobile-navbar-action mobile-navbar-action-quick-switcher'), 'span', '', 'lucide-search', 'Open quick switcher');
  iconButton(div(actions, 'mobile-navbar-action mobile-navbar-action-new-tab'), 'span', '', 'lucide-plus', 'New tab');
  const tabs = iconButton(div(actions, 'mobile-navbar-action mobile-navbar-action-tabs'), 'div', '', 'tab-frame', 'Tabs');
  div(tabs, 'mobile-navbar-tabs-number', String(tabCount));
  const menu = div(actions, 'mobile-navbar-action mobile-navbar-action-menu has-longpress-menu tappable');
  iconButton(menu, 'span', '', 'lucide-menu', 'Menu');
  div(menu, 'navbar-action-flair');
  return bar;
}

const TOOLBAR: Array<[iconId: string, label: string, pressed?: boolean]> = [
  ['lucide-undo-2', 'Undo'],
  ['lucide-redo-2', 'Redo'],
  ['lucide-bold', 'Bold', true],
  ['lucide-italic', 'Italic'],
  ['lucide-highlighter', 'Highlight', true],
  ['lucide-heading', 'Heading'],
  ['lucide-list', 'Bullet list'],
  ['lucide-check-square', 'Task list'],
  ['lucide-indent', 'Indent'],
  ['lucide-outdent', 'Outdent'],
  ['bracket-glyph', 'Internal link'],
  ['keyboard-toggle', 'Hide keyboard'],
];

export function mobileToolbar(app: HTMLElement): HTMLDivElement {
  const bar = div(app, 'mobile-toolbar');
  const list = div(div(div(bar, 'mobile-toolbar-options-container'), 'mobile-toolbar-options-list-container mod-raised'), 'mobile-toolbar-options-list');
  for (const [iconId, label, pressed] of TOOLBAR) {
    const attr: Attrs = { role: 'button', 'aria-label': label };
    if (pressed !== undefined) attr['aria-pressed'] = String(pressed);
    icon(div(list, 'mobile-toolbar-option', undefined, attr), iconId);
  }
  return bar;
}

// --- whole app ----------------------------------------------------------------------------------

export interface ShellOptions {
  left?: Partial<DrawerOptions>;
  right?: Partial<DrawerOptions>;
  /** Builds the children of the root split; the default is one tab group with `tabs`. */
  root?: (rootSplit: HTMLElement) => void;
  tabs?: TabSpec[];
  activeTab?: number;
  note?: MarkdownLeafOptions;
  status?: StatusItem[];
  toolbar?: boolean;
}

export const DEFAULT_TABS: TabSpec[] = [
  { title: NOTE_TITLE },
  { title: 'Sulama planı', pinned: true },
  { title: 'Field notes from the İzmir workshop: what the gardeners said about soil, şeftali ağaçları and the long dry weeks of August' },
  { title: 'New tab', type: 'empty' },
];

export interface Shell {
  app: HTMLDivElement;
  workspace: HTMLDivElement;
  root: HTMLDivElement;
  note?: { editor: Editor; reading: HTMLElement };
}

/**
 * `body > .titlebar` and `body > .app-container` (§2.1). Drawer defaults follow the profile: a
 * tablet pins both drawers, a phone keeps both closed.
 */
export function buildShell(options: ShellOptions = {}): Shell {
  const body = document.body;
  div(body, 'titlebar');
  const app = div(body, 'app-container');
  const workspace = div(div(app, 'horizontal-main-container'), 'workspace');
  const defaultState: DrawerState = isPhone() ? 'closed' : 'pinned';
  const leftOptions: DrawerOptions = { state: defaultState, panes: ['files', 'search', 'bookmarks'], active: 'files', ...options.left };
  const rightOptions: DrawerOptions = { state: defaultState, panes: ['outline', 'backlinks', 'outgoing', 'tags', 'properties', 'file-properties'], active: 'outline', ...options.right };
  if (leftOptions.state !== 'closed') workspace.addClass('is-left-sidedock-open', 'is-primary-sidedock-open');
  if (rightOptions.state !== 'closed') workspace.addClass('is-right-sidedock-open', 'is-secondary-sidedock-open');

  drawer(workspace, 'left', leftOptions);
  const root = div(workspace, 'workspace-split mod-vertical mod-root mod-visible');
  resizeHandle(root);
  const shell: Shell = { app, workspace, root };
  if (options.root) {
    options.root(root);
  } else {
    const tabs = options.tabs ?? DEFAULT_TABS;
    tabGroup(root, {
      tabs,
      active: options.activeTab ?? 0,
      focused: true,
      visible: true,
      top: true,
      leftSpace: true,
      rightSpace: true,
      leaf: (content) => {
        shell.note = markdownLeaf(content, options.note ?? { mode: 'preview' });
      },
    });
  }
  drawer(workspace, 'right', rightOptions);
  // The scrim behind a drawer that lies over the content: the workspace's own element, last in `.workspace`.
  const overlay = leftOptions.state === 'open' || rightOptions.state === 'open' || (isPhone() && (leftOptions.state !== 'closed' || rightOptions.state !== 'closed'));
  const backdrop = div(workspace, `workspace-drawer-backdrop${overlay ? ' is-visible' : ''}`, undefined, { 'aria-label': 'Close sidebar' });
  if (!overlay) backdrop.style.display = 'none';

  statusBar(app, options.status ?? DEFAULT_STATUS);
  mobileNavbar(app, (options.tabs ?? DEFAULT_TABS).length);
  if (options.toolbar) {
    body.addClass('mod-toolbar-open');
    mobileToolbar(app);
  }
  return shell;
}
