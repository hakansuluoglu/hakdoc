// Sidebar panes of dom-and-css §4. Each builder fills a `.workspace-leaf-content[data-type]`.
import { dropdown, searchInput, settingToggle } from './controls';
import { add, afterLayout, collapseIcon, div, el, hide, icon, iconButton, make, span, type Attrs, type Part } from './dom';
import { metadataContainer, SAMPLE_PROPS } from './markdown';
import { LONG_FILE_NAME, longTitle, NOTE_TITLE } from './text';
import { viewHeader } from './view-header';

export type PaneId = 'files' | 'search' | 'bookmarks' | 'outline' | 'tags' | 'backlinks' | 'outgoing' | 'properties' | 'file-properties';
export type PaneVariant = 'default' | 'full' | 'empty' | 'stress';

export const PANES: Record<PaneId, { type: string; icon: string; title: string }> = {
  files: { type: 'file-explorer', icon: 'lucide-folder-closed', title: 'Files' },
  search: { type: 'search', icon: 'lucide-search', title: 'Search' },
  bookmarks: { type: 'bookmarks', icon: 'lucide-bookmark', title: 'Bookmarks' },
  outline: { type: 'outline', icon: 'lucide-list', title: 'Outline' },
  tags: { type: 'tag', icon: 'lucide-tags', title: 'Tags' },
  backlinks: { type: 'backlink', icon: 'links-coming-in', title: 'Backlinks' },
  outgoing: { type: 'outgoing-link', icon: 'links-going-out', title: 'Outgoing links' },
  properties: { type: 'all-properties', icon: 'lucide-archive', title: 'All properties' },
  'file-properties': { type: 'file-properties', icon: 'lucide-info', title: 'File properties' },
};

// --- shared tree pieces -------------------------------------------------------------------------

/**
 * Writes the per-depth inline indent on a tree row the way the app derives it: the row is pulled
 * back by the accumulated offset of its `.tree-item-children` ancestors and padded by the same
 * amount, so its background spans the pane while the label stays indented (§4, §13).
 */
function indentRow(row: HTMLElement, root: HTMLElement): void {
  afterLayout.push(() => {
    let accumulated = 0;
    for (let node = row.parentElement; node && node !== root; node = node.parentElement) {
      if (!node.hasClass('tree-item-children')) continue;
      const style = getComputedStyle(node);
      accumulated += parseFloat(style.marginInlineStart) + parseFloat(style.paddingInlineStart) + parseFloat(style.borderInlineStartWidth);
    }
    const base = parseFloat(getComputedStyle(row).paddingInlineStart);
    row.style.setProperty('margin-inline-start', `${-accumulated}px`, 'important');
    row.style.setProperty('padding-inline-start', `${base + accumulated}px`, 'important');
  });
}

/** The anonymous wrapper every tree scroll container holds, with its sizing `div` first (§4). */
function treeHost(scroller: HTMLElement): HTMLDivElement {
  const host = div(scroller);
  sizer(host);
  return host;
}

function sizer(parent: Node): HTMLDivElement {
  return div(parent, '', undefined, { style: 'width: 1px; height: 0.1px; margin-bottom: 0px;' });
}

interface NavButton {
  icon: string;
  label: string;
  active?: boolean;
}

function navHeader(parent: Node, buttons: NavButton[], filter?: { value: string; shown: boolean }): HTMLDivElement {
  const header = div(parent, 'nav-header');
  const container = div(header, 'nav-buttons-container');
  for (const button of buttons) iconButton(container, 'div', `nav-action-button${button.active ? ' is-active' : ''}`, button.icon, button.label);
  if (filter) {
    const box = searchInput(header, { value: filter.value, placeholder: 'Filter…' });
    if (!filter.shown) hide(box);
  }
  return header;
}

// --- file explorer (§4.1) -----------------------------------------------------------------------

interface FileNode {
  name: string;
  ext?: string;
  children?: FileNode[];
  collapsed?: boolean;
  /** Extra state classes on the row. */
  state?: string;
}

const file = (name: string, ext = 'md', state?: string): FileNode => ({ name, ext, state });
const folder = (name: string, children: FileNode[], extra: Partial<FileNode> = {}): FileNode => ({ name, children, ...extra });

function fileTree(variant: PaneVariant): FileNode[] {
  if (variant === 'default') {
    return [
      folder('Projeler', [
        folder('Bahçe', [file(NOTE_TITLE, 'md', 'is-active'), file('Sulama planı'), file('Toprak ölçümleri', 'canvas')]),
        folder('Arşiv', [], { collapsed: true }),
      ]),
      folder('Günlük', [], { collapsed: true }),
      file('Okuma listesi'),
      file('çatı-krokisi', 'png'),
      file(LONG_FILE_NAME),
    ];
  }
  const stress = variant === 'stress';
  return [
    folder('Projeler', [
      folder('Bahçe', [
        folder('2026 ilkbahar', [file(NOTE_TITLE, 'md', 'is-active'), file('Fide takvimi', 'md', 'is-selected'), file('Işık ölçümleri', 'md', 'is-selected'), file('ölçüm-tablosu', 'csv')]),
        folder('2025 sonbahar', [], { collapsed: true }),
        file('Sulama planı', 'md', 'has-focus'),
        file('Yeni not adı', 'md', 'is-being-renamed'),
        file('Toprak ölçümleri', 'canvas'),
        file(stress ? longTitle(200) : LONG_FILE_NAME),
      ]),
      folder('Sürüklenen hedef', [file('İçerideki not')], { state: 'is-being-dragged-over' }),
      folder('Arşiv', [], { collapsed: true }),
      file('Proje özeti'),
    ]),
    folder('Günlük', [file('2026-12-21'), file('2026-12-22'), file('2026-12-23')]),
    folder(stress ? longTitle(200) : 'A folder whose name is long enough to run past the edge of a narrow drawer without any trouble', [], { collapsed: true }),
    folder('Ekler', [file('çatı-krokisi', 'png'), file('toplantı-kaydı', 'm4a'), file('bütçe-2026', 'pdf'), file('fidan-listesi', 'base'), file('Unnamed attachment with a rather long descriptive name', 'jpeg')]),
    file('Okuma listesi'),
    file('Şablon – haftalık özet'),
    file('Iğdır gezisi'),
    file('Ödünç verilen aletler'),
    file('Untitled'),
    file('Untitled 1'),
    file(stress ? `${'Ççokuzunbirdosyaadı'.repeat(11)}x`.slice(0, 200) : 'Averyveryverylongfilenamewithoutanyspacesthatmustbeclippedortruncatedsomehow_final_v2'),
  ];
}

function fileRows(parent: Node, nodes: FileNode[], path: string, root: HTMLElement): void {
  for (const node of nodes) {
    const nodePath = `${path}${node.name}`;
    const state = node.state ? ` ${node.state}` : '';
    if (node.children) {
      const dragged = node.state === 'is-being-dragged-over';
      const item = div(parent, `tree-item nav-folder${node.collapsed ? ' is-collapsed' : ''}${dragged ? ' is-being-dragged-over' : ''}`);
      const self = div(item, `tree-item-self nav-folder-title is-clickable mod-collapsible${state}`, undefined, { 'data-path': nodePath, draggable: 'true' });
      indentRow(self, root);
      collapseIcon(self, 'div', 'tree-item-icon', node.collapsed);
      div(self, 'tree-item-inner nav-folder-title-content', node.name);
      const children = div(item, 'tree-item-children nav-folder-children');
      sizer(children);
      if (!node.collapsed) fileRows(children, node.children, `${nodePath}/`, root);
    } else {
      const ext = node.ext ?? 'md';
      const item = div(parent, 'tree-item nav-file');
      const self = div(item, `tree-item-self nav-file-title tappable is-clickable${state}`, undefined, { 'data-path': `${nodePath}.${ext}`, draggable: 'true' });
      indentRow(self, root);
      div(self, 'tree-item-inner nav-file-title-content', node.name);
      if (ext !== 'md') div(self, 'nav-file-tag', ext);
    }
  }
}

function filesPane(content: HTMLElement, variant: PaneVariant): void {
  const full = variant !== 'default';
  navHeader(
    content,
    [
      { icon: 'lucide-edit', label: 'New note' },
      { icon: 'lucide-folder-plus', label: 'New folder' },
      { icon: 'lucide-sort-asc', label: 'Change sort order' },
      { icon: 'lucide-gallery-vertical', label: 'Auto-reveal current file', active: true },
      { icon: 'lucide-chevrons-down-up', label: 'Collapse all' },
    ],
    { value: full ? 'ölçüm' : '', shown: full },
  );
  const container = div(content, 'nav-files-container node-insert-event');
  fileRows(treeHost(container), fileTree(variant), '', container);
}

// --- search (§4.2) and the result tree shared with backlinks ------------------------------------

interface ResultFile {
  name: Part[];
  count: number;
  collapsed?: boolean;
  matches: Part[][];
}

const hit = (text: string): HTMLSpanElement => make('span', 'search-result-file-matched-text', [text]);
const ctx = (text: string): HTMLSpanElement => make('span', '', [text]);

const RESULTS: ResultFile[] = [
  {
    name: ['Işık ', hit('ölçüm'), 'leri'],
    count: 3,
    matches: [
      [ctx('Üç haftalık ortalama '), hit('ölçüm'), ctx(' değerleri aşağıdaki tabloda; gölge uzadıkça düşüş belirginleşiyor.')],
      [ctx('The second '), hit('ölçüm'), ctx(' was taken at noon, when the roof no longer blocks the sun.')],
      [ctx('…andaverylongunbrokenprefixthatcannotwrapanywhereonitsownbeforethe'), hit('ölçüm'), ctx('wordappears.')],
    ],
  },
  {
    name: [NOTE_TITLE],
    count: 1,
    matches: [[ctx('Toprak nemini her sabah aynı saatte '), hit('ölçüm'), ctx(' cihazıyla kaydet.')]],
  },
  { name: ['Projeler / Arşiv / ', hit('ölçüm'), '-tablosu-2019'], count: 12, collapsed: true, matches: [] },
];

function resultTree(container: HTMLElement, files: ResultFile[]): void {
  const children = div(container, 'search-results-children');
  sizer(children);
  for (const result of files) {
    const item = div(children, `tree-item search-result${result.collapsed ? ' is-collapsed' : ''}`);
    const self = div(item, 'tree-item-self search-result-file-title is-clickable', undefined, { draggable: 'true' });
    collapseIcon(self, 'div', 'tree-item-icon', result.collapsed);
    add(div(self, 'tree-item-inner'), ...result.name);
    span(div(self, 'tree-item-flair-outer'), 'tree-item-flair', String(result.count));
    if (result.collapsed) continue;
    const matches = div(item, 'search-result-file-matches');
    sizer(matches);
    for (const parts of result.matches) {
      const match = div(matches, 'search-result-file-match tappable');
      add(match, ...parts.map((part) => (typeof part === 'string' ? part : part.cloneNode(true))));
      icon(div(match, 'search-result-hover-button mod-top', undefined, { 'aria-label': 'Show more context' }), 'lucide-chevron-up');
      icon(div(match, 'search-result-hover-button mod-bottom', undefined, { 'aria-label': 'Show more context' }), 'lucide-chevron-down');
    }
  }
}

function searchPane(content: HTMLElement): void {
  const row = div(content, 'search-row');
  searchInput(row, { cls: 'global-search-input-container', value: 'ölçüm', placeholder: 'Search…', decorator: { icon: 'uppercase-lowercase-a', label: 'Match case', active: true } });
  iconButton(row, 'div', 'is-active', 'lucide-sliders-horizontal', 'Search settings');
  div(content, 'search-info-container');
  const params = div(content, 'search-params');
  settingToggle(params, 'Collapse results', false);
  settingToggle(params, 'Show more context', true);
  settingToggle(params, 'Explain search term', false);
  settingToggle(params, 'Match case', true);
  const info = div(content, 'search-results-info');
  const count = div(info, 'clickable-icon search-results-result-count');
  span(count, '', '16 results');
  icon(div(count, 'more-options-icon'), 'lucide-chevrons-up-down');
  dropdown(info, ['File name (A to Z)', 'File name (Z to A)', 'Modified time (new to old)', 'Created time (old to new)'], 2);
  resultTree(div(content, 'search-result-container mod-global-search node-insert-event'), RESULTS);
}

// --- backlinks and outgoing links (§4.3) --------------------------------------------------------

function sectionHeader(parent: Node, label: string, count: number, collapsed: boolean): void {
  const header = div(parent, `tree-item-self is-clickable${collapsed ? ' is-collapsed' : ''}`, undefined, { 'aria-label': 'Click to collapse', 'data-tooltip-position': 'left' });
  collapseIcon(header, 'span', 'tree-item-icon', collapsed);
  div(header, 'tree-item-inner', label);
  span(div(header, 'tree-item-flair-outer'), 'tree-item-flair', String(count));
}

const LINK_PANE_BUTTONS: NavButton[] = [
  { icon: 'lucide-list', label: 'Collapse results' },
  { icon: 'lucide-move-vertical', label: 'Show more context', active: true },
  { icon: 'lucide-sort-asc', label: 'Change sort order' },
  { icon: 'lucide-search', label: 'Show search filter' },
];

function backlinksPane(content: HTMLElement): void {
  viewHeader(content, { title: `Backlinks for ${NOTE_TITLE}`, editable: false });
  const view = div(content, 'view-content');
  navHeader(view, LINK_PANE_BUTTONS, { value: '', shown: false });
  const pane = div(view, 'backlink-pane node-insert-event');
  sectionHeader(pane, 'Linked mentions', 4, false);
  resultTree(div(pane, 'search-result-container'), [
    {
      name: ['Sulama planı'],
      count: 2,
      matches: [
        [ctx('Ayrıntılar için '), hit(NOTE_TITLE), ctx(' notuna bak; orada haftalık tablo var.')],
        [ctx('See '), hit(NOTE_TITLE), ctx(' for the reasoning behind the four o’clock slot.')],
      ],
    },
    { name: ['Günlük / 2026-12-22'], count: 2, collapsed: true, matches: [] },
  ]);
  sectionHeader(pane, 'Unlinked mentions', 7, true);
  hide(div(pane, 'search-result-container'));
}

function outgoingPane(content: HTMLElement): void {
  viewHeader(content, { title: `Outgoing links from ${NOTE_TITLE}`, editable: false });
  const view = div(content, 'view-content');
  const pane = div(view, 'outgoing-link-pane node-insert-event');
  sectionHeader(pane, 'Links', 5, false);
  const links = div(pane, 'search-result-container');
  const rows: Array<[text: string, subtext: string | null, resolved: boolean]> = [
    ['Sulama planı', 'Projeler/Bahçe', true],
    ['Işık ölçümleri', 'Projeler/Bahçe/2026 ilkbahar', true],
    [LONG_FILE_NAME, 'Projeler/Bahçe', true],
    ['Kompost günlüğü', null, false],
    ['Henüz yazılmamış bir not', null, false],
  ];
  for (const [text, subtext, resolved] of rows) {
    const attr: Attrs = resolved ? { draggable: 'true' } : { 'aria-label': 'Not created yet, click to create' };
    const row = div(links, 'tree-item-self is-clickable outgoing-link-item', undefined, attr);
    icon(span(row, 'tree-item-icon'), resolved ? 'link' : 'lucide-file-plus');
    const inner = div(row, 'tree-item-inner');
    div(inner, 'tree-item-inner-text', text);
    if (subtext !== null) div(inner, 'tree-item-inner-subtext', subtext);
  }
  sectionHeader(pane, 'Unlinked mentions', 2, true);
  hide(div(pane, 'search-result-container'));
}

// --- outline, tags, bookmarks, properties (§4.4) ------------------------------------------------

interface Heading {
  text: string;
  active?: boolean;
  collapsed?: boolean;
  children?: Heading[];
}

const OUTLINE: Heading[] = [
  {
    text: NOTE_TITLE,
    children: [
      {
        text: 'Ölçümler',
        children: [
          { text: 'Işık', children: [{ text: 'Sabah değerleri', active: true }, { text: 'Öğleden sonra' }] },
          { text: 'Toprak nemi' },
          { text: 'A heading that is long enough to need two lines or an ellipsis inside the outline pane' },
        ],
      },
      { text: 'Yapılacaklar', collapsed: true, children: [{ text: 'Gizli alt başlık' }] },
      { text: 'Kaynaklar' },
    ],
  },
];

function outlineRows(parent: Node, headings: Heading[], root: HTMLElement): void {
  for (const heading of headings) {
    const item = div(parent, `tree-item${heading.collapsed ? ' is-collapsed' : ''}`);
    const self = div(item, `tree-item-self is-clickable${heading.children ? ' mod-collapsible' : ''}${heading.active ? ' is-active' : ''}`, undefined, { draggable: 'true' });
    indentRow(self, root);
    if (heading.children) collapseIcon(self, 'div', 'tree-item-icon', heading.collapsed);
    div(self, 'tree-item-inner', heading.text);
    if (heading.children) {
      const children = div(item, 'tree-item-children');
      sizer(children);
      if (!heading.collapsed) outlineRows(children, heading.children, root);
    }
  }
}

function emptyText(parent: Node, text: string, cls = ''): void {
  div(parent, `pane-empty${cls ? ` ${cls}` : ''}`, text);
}

function outlinePane(content: HTMLElement, variant: PaneVariant): void {
  navHeader(content, [
    { icon: 'lucide-search', label: 'Show search filter' },
    { icon: 'lucide-gallery-vertical', label: 'Auto-reveal current heading', active: true },
    { icon: 'lucide-chevrons-down-up', label: 'Collapse all' },
  ]);
  viewHeader(content, { title: `Outline of ${NOTE_TITLE}`, editable: false });
  const view = div(content, 'view-content node-insert-event');
  const host = treeHost(view);
  if (variant === 'empty') emptyText(view, 'No headings found.');
  else outlineRows(host, variant === 'stress' ? [{ text: longTitle(200), children: OUTLINE }] : OUTLINE, view);
}

interface TagNode {
  parent: string;
  name: string;
  count: number;
  collapsed?: boolean;
  children?: TagNode[];
}

const TAGS: TagNode[] = [
  {
    parent: '',
    name: 'bahçe',
    count: 41,
    children: [
      { parent: 'bahçe/', name: 'fide', count: 12, children: [{ parent: 'bahçe/fide/', name: 'domates', count: 5 }, { parent: 'bahçe/fide/', name: 'biber', count: 2 }] },
      { parent: 'bahçe/', name: 'sulama', count: 9 },
    ],
  },
  { parent: '', name: 'saha', count: 18, collapsed: true, children: [{ parent: 'saha/', name: 'ölçüm', count: 18 }] },
  { parent: '', name: 'review', count: 7 },
  { parent: '', name: 'a-tag-with-an-unusually-long-name-that-keeps-going', count: 1284 },
  { parent: '', name: 'çeviri', count: 3 },
];

function tagRows(parent: Node, tags: TagNode[], root: HTMLElement): void {
  for (const tagNode of tags) {
    const item = div(parent, `tree-item${tagNode.collapsed ? ' is-collapsed' : ''}`);
    const self = div(item, `tree-item-self tag-pane-tag is-clickable${tagNode.children ? ' mod-collapsible' : ''}`);
    indentRow(self, root);
    if (tagNode.children) collapseIcon(self, 'div', 'tree-item-icon', tagNode.collapsed);
    const text = div(div(self, 'tree-item-inner'), 'tree-item-inner-text');
    span(text, 'tag-pane-tag-parent', tagNode.parent);
    span(text, 'tree-item-inner-text', tagNode.name);
    span(div(self, 'tree-item-flair-outer'), 'tag-pane-tag-count tree-item-flair', String(tagNode.count));
    if (tagNode.children) {
      const children = div(item, 'tree-item-children');
      sizer(children);
      if (!tagNode.collapsed) tagRows(children, tagNode.children, root);
    }
  }
}

function tagsPane(content: HTMLElement, variant: PaneVariant): void {
  navHeader(content, [
    { icon: 'lucide-sort-asc', label: 'Change sort order' },
    { icon: 'lucide-folder-tree', label: 'Show nested tags', active: true },
    { icon: 'lucide-chevrons-down-up', label: 'Collapse all' },
  ]);
  const container = div(content, 'tag-container node-insert-event');
  const host = treeHost(container);
  if (variant === 'empty') emptyText(container, 'No tags found.');
  else tagRows(host, TAGS, container);
}

interface Bookmark {
  title: string;
  icon: string;
  active?: boolean;
  collapsed?: boolean;
  children?: Bookmark[];
}

const BOOKMARKS: Bookmark[] = [
  {
    title: 'Bahçe',
    icon: 'group',
    children: [
      { title: NOTE_TITLE, icon: 'lucide-file', active: true },
      { title: 'Sulama planı › Haftalık tablo', icon: 'lucide-heading' },
      { title: 'tag:#saha/ölçüm', icon: 'lucide-search' },
      { title: 'İç içe grup', icon: 'group', children: [{ title: 'Projeler/Bahçe', icon: 'lucide-folder' }, { title: LONG_FILE_NAME, icon: 'lucide-file' }] },
    ],
  },
  { title: 'Okunacaklar', icon: 'group', collapsed: true, children: [{ title: 'Gizli', icon: 'lucide-file' }] },
  { title: 'https://example.org/toprak-analizi', icon: 'lucide-globe' },
  { title: 'Graph view', icon: 'lucide-git-fork' },
];

function bookmarkRows(parent: Node, bookmarks: Bookmark[], root: HTMLElement): void {
  for (const bookmark of bookmarks) {
    const group = bookmark.children !== undefined;
    const item = div(parent, `tree-item${bookmark.collapsed ? ' is-collapsed' : ''}`, undefined, { 'data-path': bookmark.title });
    const self = div(item, `tree-item-self bookmark is-clickable${group ? ' mod-collapsible' : ''}${bookmark.active ? ' is-active' : ''}`, undefined, { draggable: 'true' });
    indentRow(self, root);
    if (group) collapseIcon(self, 'div', 'tree-item-icon', bookmark.collapsed);
    else icon(div(self, 'tree-item-icon'), bookmark.icon);
    span(div(self, 'tree-item-inner'), 'tree-item-inner-text', bookmark.title);
    if (bookmark.children) {
      const children = div(item, 'tree-item-children');
      sizer(children);
      if (!bookmark.collapsed) bookmarkRows(children, bookmark.children, root);
    }
  }
}

function bookmarksPane(content: HTMLElement, variant: PaneVariant): void {
  navHeader(content, [
    { icon: 'lucide-bookmark-plus', label: 'Bookmark the active tab' },
    { icon: 'lucide-folder-plus', label: 'New bookmark group' },
    { icon: 'lucide-chevrons-down-up', label: 'Collapse all' },
  ]);
  viewHeader(content, { title: 'Bookmarks', editable: false });
  const view = div(content, 'view-content node-insert-event');
  const host = treeHost(view);
  if (variant === 'empty') emptyText(view, 'No bookmarks found.', 'bookmarks-pane-empty');
  else bookmarkRows(host, BOOKMARKS, view);
}

const ALL_PROPERTIES: Array<[name: string, iconId: string, count: number]> = [
  ['aliases', 'lucide-forward', 214],
  ['archived', 'lucide-check-square', 38],
  ['authors', 'lucide-list', 96],
  ['a-property-key-that-is-much-longer-than-usual', 'lucide-text', 2],
  ['plots', 'lucide-binary', 14],
  ['started', 'lucide-calendar', 407],
  ['summary', 'lucide-text', 1284],
  ['tags', 'lucide-tags', 963],
];

function propertiesPane(content: HTMLElement, variant: PaneVariant): void {
  navHeader(content, [
    { icon: 'lucide-sort-asc', label: 'Change sort order' },
    { icon: 'lucide-search', label: 'Show search filter' },
  ]);
  viewHeader(content, { title: 'All properties', editable: false });
  const view = div(content, 'view-content node-insert-event');
  const host = treeHost(view);
  if (variant === 'empty') {
    emptyText(view, 'No properties found.');
    return;
  }
  for (const [name, iconId, count] of ALL_PROPERTIES) {
    const self = div(div(host, 'tree-item'), 'tree-item-self tappable is-clickable');
    indentRow(self, view);
    icon(div(self, 'tree-item-icon'), iconId);
    div(div(self, 'tree-item-inner'), 'tree-item-inner-text', name);
    span(div(self, 'tree-item-flair-outer'), 'tree-item-flair', String(count));
  }
}

function filePropertiesPane(content: HTMLElement, variant: PaneVariant): void {
  viewHeader(content, { title: `File properties for ${NOTE_TITLE}`, editable: false });
  const view = div(content, 'view-content');
  if (variant === 'empty') {
    emptyText(view, 'No file is open.');
    return;
  }
  metadataContainer(view, SAMPLE_PROPS);
  hide(el(view, 'div', 'pane-empty', 'No file is open.'));
}

export function buildPane(content: HTMLElement, id: PaneId, variant: PaneVariant = 'default'): void {
  switch (id) {
    case 'files':
      return filesPane(content, variant);
    case 'search':
      return searchPane(content);
    case 'backlinks':
      return backlinksPane(content);
    case 'outgoing':
      return outgoingPane(content);
    case 'outline':
      return outlinePane(content, variant);
    case 'tags':
      return tagsPane(content, variant);
    case 'bookmarks':
      return bookmarksPane(content, variant);
    case 'properties':
      return propertiesPane(content, variant);
    case 'file-properties':
      return filePropertiesPane(content, variant);
  }
}
