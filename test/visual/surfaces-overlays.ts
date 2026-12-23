// Overlay surfaces (dom-and-css §7): transient layers appended to `body`, over the app shell.
import { dropdown, setting, settingToggle, slider } from './controls';
import { add, afterLayout, div, el, hide, icon, make, span, type Part } from './dom';
import { code, EMBED_CLASSES, ilink, metadataContainer, Rendered, SAMPLE_PROPS, strong } from './markdown';
import { isPhone } from './shell';
import { backdrop } from './surfaces-shell';
import type { Surface } from './surfaces';
import { longTitle, paragraph, sentence } from './text';

// --- modal --------------------------------------------------------------------------------------

export interface ModalOptions {
  /** Extra classes on `.modal-container` (`mod-confirmation`). */
  container?: string;
  /** Extra classes on `.modal` (`mod-lg`, `mod-settings mod-sidebar-layout`). */
  cls?: string;
  title?: Part[];
  contentCls?: string;
}

export interface ModalEls {
  container: HTMLDivElement;
  modal: HTMLDivElement;
  title: HTMLDivElement;
  content: HTMLDivElement;
}

/** `Modal` of §7.1. The close button carries the current and the old class names (§14). */
export function modal(options: ModalOptions = {}): ModalEls {
  const container = div(document.body, `modal-container mod-dim${options.container ? ` ${options.container}` : ''}`);
  div(container, 'modal-bg', undefined, { style: 'opacity: 0.85;' });
  const modalEl = div(container, `modal${options.cls ? ` ${options.cls}` : ''}`);
  icon(div(modalEl, 'modal-header-button mod-raised clickable-icon modal-close-button'), 'lucide-x');
  const title = div(div(modalEl, 'modal-header'), 'modal-title');
  add(title, ...(options.title ?? []));
  const content = div(modalEl, `modal-content${options.contentCls ? ` ${options.contentCls}` : ''}`);
  return { container, modal: modalEl, title, content };
}

function plainModal(): void {
  const { content } = modal({ title: ['Yeni ölçüm kaydı'] });
  el(content, 'p', '', 'Fill in the reading for today. Values are saved to the note as properties, kaydetmeden kapatırsan kaybolur.');
  setting(content, { name: 'Bed', desc: ['Which bed the reading belongs to.'] }).control.createEl('input', { type: 'text', value: 'Kuzeydoğu', attr: { spellcheck: 'false' } });
  const unit = setting(content, { name: 'Unit' });
  dropdown(unit.control, ['Lux', 'Foot-candle', 'PPFD (µmol/m²/s)'], 0);
  settingToggle(content, 'Add to the weekly table', true, ['Appends a row to ', code('Işık ölçümleri'), '.']);
  const shade = setting(content, { name: 'Shade', desc: ['Estimated share of the bed in shade.'] });
  slider(shade.control, 35);
  // Plugins build their button row inside contentEl; core dialogs put it next to it (modal-confirm).
  const buttons = div(content, 'modal-button-container');
  el(buttons, 'button', 'mod-cancel', 'Cancel');
  el(buttons, 'button', '', 'Save draft');
  el(buttons, 'button', 'mod-cta', 'Save');
}

function confirmModal(): void {
  const { modal: modalEl, content } = modal({ container: 'mod-confirmation', title: ['Delete “Işık ölçümleri”?'] });
  el(content, 'p', '', 'It will be moved to the system trash. 3 notes link to it; those links will become unresolved.');
  const buttons = div(modalEl, 'modal-button-container');
  el(buttons, 'button', 'mod-warning', 'Delete');
  el(buttons, 'button', 'mod-destructive mod-cta', 'Delete and unlink');
  el(buttons, 'button', 'mod-cancel', 'Cancel');
}

function longModal(): void {
  const { content } = modal({ cls: 'mod-lg', title: ['Release notes: ', longTitle(90)] });
  for (let i = 0; i < 30; i++) el(content, 'p', '', `${i + 1}. ${paragraph(i, 2)}`);
  const buttons = div(content, 'modal-button-container');
  el(buttons, 'button', 'mod-cta', 'Close');
}

// --- prompt -------------------------------------------------------------------------------------

interface PromptEls {
  prompt: HTMLDivElement;
  results: HTMLDivElement;
}

/** `SuggestModal` of §7.2. */
function prompt(value: string, placeholder: string, instructions: Array<[command: string, purpose: string]>, fill: (results: HTMLDivElement) => void): PromptEls {
  const container = div(document.body, 'modal-container mod-dim');
  div(container, 'modal-bg', undefined, { style: 'opacity: 0.85;' });
  const promptEl = div(container, 'prompt');
  const input = div(promptEl, 'prompt-input-container mod-raised');
  input.createEl('input', { cls: 'prompt-input', type: 'text', value, placeholder, attr: { autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done' } });
  div(input, 'prompt-input-cta');
  div(input, 'search-input-clear-button');
  const results = div(promptEl, 'prompt-results');
  fill(results);
  if (instructions.length > 0) instructionBar(promptEl, instructions);
  return { prompt: promptEl, results };
}

function instructionBar(parent: Node, instructions: Array<[command: string, purpose: string]>): void {
  const bar = div(parent, 'prompt-instructions');
  for (const [command, purpose] of instructions) {
    const item = div(bar, 'prompt-instruction');
    span(item, 'prompt-instruction-command', command);
    span(item, '', purpose);
  }
}

/** Text with the fuzzy-matched pieces in `span.suggestion-highlight`: `*` toggles a match. */
function matched(text: string): Part[] {
  return text.split('*').map((piece, index) => (index % 2 === 1 ? make('span', 'suggestion-highlight', [piece]) : piece)).filter((part) => part !== '');
}

interface Row {
  title: string;
  prefix?: string;
  note?: string;
  hotkeys?: string[];
  flair?: string;
  flairIcon?: string;
  selected?: boolean;
  simple?: boolean;
}

function suggestionRow(parent: Node, row: Row, draggable = false): HTMLDivElement {
  const item = div(parent, `suggestion-item${row.simple ? '' : ' mod-complex'}${row.selected ? ' is-selected' : ''}`, undefined, draggable ? { draggable: 'true' } : undefined);
  if (row.simple) {
    add(item, ...matched(row.title));
    return item;
  }
  const content = div(item, 'suggestion-content');
  const title = div(content, 'suggestion-title');
  if (row.prefix) span(title, 'suggestion-prefix', row.prefix);
  add(title, ...matched(row.title));
  if (row.note !== undefined) add(div(content, 'suggestion-note'), ...matched(row.note));
  const aux = div(item, 'suggestion-aux');
  for (const hotkey of row.hotkeys ?? []) el(aux, 'kbd', 'suggestion-hotkey', hotkey);
  if (row.flair !== undefined || row.flairIcon !== undefined) {
    const flair = span(aux, 'suggestion-flair', row.flair, row.flair === undefined ? { 'aria-label': 'Alias' } : undefined);
    if (row.flairIcon) icon(flair, row.flairIcon);
  }
  return item;
}

const COMMANDS: Row[] = [
  { prefix: 'Editor: ', title: '*Tog*gle bold', hotkeys: ['⌘ B'] },
  { prefix: 'Editor: ', title: '*Tog*gle italic', hotkeys: ['⌘ I'], selected: true },
  { prefix: 'Editor: ', title: '*Tog*gle highlight' },
  { prefix: 'Editor: ', title: '*Tog*gle checkbox status', hotkeys: ['⌘ L'] },
  { title: '*Tog*gle left sidebar', flair: 'Pinned' },
  { title: '*Tog*gle right sidebar' },
  { title: '*Tog*gle reading view', hotkeys: ['⌘ E'] },
  { prefix: 'Bahçe takvimi: ', title: '*T*ohum ekim hatırlatıcısını aç ve *g*ünlük notuna bağla', hotkeys: ['⌃ ⌥ ⇧ G', '⌘ ⇧ T'] },
  { prefix: 'Templates: ', title: 'Insert *t*emplate', flair: 'Core plugin' },
  { prefix: 'A community plugin with a long name: ', title: `*Tog*gle ${longTitle(110)}` },
  { title: 'Open *t*oday’s daily note' },
  { title: 'Show *t*ags pane' },
];

const NAVIGATE: Array<[string, string]> = [['↑↓', 'to navigate'], ['↵', 'to use'], ['esc', 'to dismiss']];

const SWITCHER: Row[] = [
  { title: '*Su*lama planı', note: 'Projeler/Bahçe', selected: true },
  { title: 'I*ş*ık ölç*ü*mleri', note: 'Projeler/Bahçe/2026 ilkbahar' },
  { title: 'Roof garden log', note: 'Projeler/Bahçe/Şehir bahçesi günlüğü', flairIcon: 'lucide-forward' },
  { title: `${longTitle(140)}`, note: `Projeler/Arşiv/${longTitle(120)}` },
  { title: 'Sulama planı › Haftalık tablo', note: 'Projeler/Bahçe', flairIcon: 'lucide-heading' },
  { title: '*Su* basıncı notları', note: '', flair: 'Enter to create' },
];

// --- suggest, menu, popover, tooltip, notice ----------------------------------------------------

function suggest(): void {
  const shell = backdrop({
    note: {
      mode: 'live',
      editor: {
        focused: true,
        fill: (editor) => {
          editor.line('HyperMD-header HyperMD-header-2', [['## ', 'formatting formatting-header formatting-header-2 header header-2'], ['Bu hafta', 'header header-2']]);
          editor.line('', [sentence(0)]);
          const line = editor.line('', ['Bkz. ', ['[[', 'formatting-link formatting-link-start'], ['Su', 'hmd-internal-link']], { active: true });
          editor.cursorAfter(line);
          editor.line('', [sentence(1)]);
        },
      },
    },
  });
  const container = div(document.body, 'suggestion-container');
  const list = div(container, 'suggestion');
  const rows: Row[] = [
    { title: '*Su*lama planı', note: 'Projeler/Bahçe', selected: true },
    { title: '*Su* basıncı', note: 'Projeler/Arşiv' },
    { title: 'Kı*s*a *u*yarılar', note: '' },
    { title: 'Roof garden log', note: 'Şehir bahçesi günlüğü', flairIcon: 'lucide-forward' },
    { title: '*Su*', simple: true },
    { title: `*Su* ${longTitle(120)}`, simple: true },
    { title: 'Son g*ü*ncelleme', simple: true },
    { title: 'Ö*s*ym*ü*', note: 'No match in path', flair: 'Not created' },
  ];
  for (const row of rows) suggestionRow(list, row);
  instructionBar(container, [['Type #', 'to link heading'], ['Type ^', 'to link blocks'], ['Type |', 'to change display text']]);
  const editor = shell.note?.editor;
  afterLayout.push(() => {
    const cursor = editor?.cursorLayer.querySelector('.cm-cursor')?.getBoundingClientRect();
    container.setCssStyles({ left: `${Math.round(cursor?.left ?? 0)}px`, top: `${Math.round((cursor?.bottom ?? 0) + 4)}px` });
  });
}

interface MenuItem {
  title: string;
  icon?: string;
  cls?: string;
  section?: string;
  checked?: boolean;
  submenu?: boolean;
  label?: boolean;
}

/** `Menu` of §7.5: groups separated by `.menu-separator`. */
function menu(groups: MenuItem[][], cls = ''): HTMLDivElement {
  const menuEl = div(document.body, `menu${cls ? ` ${cls}` : ''}`);
  div(menuEl, 'menu-grabber');
  const scroll = div(menuEl, 'menu-scroll');
  groups.forEach((group, index) => {
    if (index > 0) div(scroll, 'menu-separator');
    const groupEl = div(scroll, 'menu-group');
    for (const item of group) {
      const classes = ['menu-item', item.label ? 'is-label' : 'tappable', item.checked ? 'mod-checked' : '', item.submenu ? 'has-submenu' : '', item.cls ?? ''];
      const itemEl = div(groupEl, classes.filter(Boolean).join(' '), undefined, item.section ? { 'data-section': item.section } : undefined);
      const iconEl = div(itemEl, 'menu-item-icon');
      if (item.icon) icon(iconEl, item.icon);
      div(itemEl, 'menu-item-title', item.title);
      if (item.checked) icon(div(itemEl, 'menu-item-icon mod-checked'), 'lucide-check');
      if (item.submenu) icon(div(itemEl, 'menu-item-icon mod-submenu'), 'lucide-chevron-right');
    }
  });
  return menuEl;
}

function menuSurface(): void {
  backdrop();
  const groups: MenuItem[][] = [
    [
      { title: 'Open in new tab', icon: 'lucide-file-plus', section: 'open' },
      { title: 'Open to the right', icon: 'lucide-separator-vertical', section: 'open', cls: 'selected' },
      { title: 'Open in', icon: 'lucide-arrow-up-right', section: 'open', submenu: true },
    ],
    [
      { title: 'Görünüm', label: true },
      { title: 'Reading view', icon: 'lucide-book-open', checked: true },
      { title: 'Source mode' },
      { title: 'Export to PDF… (not available here)', icon: 'lucide-file-down', cls: 'is-disabled' },
      { title: `A menu entry with a long title: ${sentence(2)}`, icon: 'lucide-text' },
    ],
    [
      { title: 'Rename…', icon: 'lucide-edit-3', section: 'danger' },
      { title: 'Delete file', icon: 'lucide-trash-2', section: 'danger', cls: 'is-warning' },
    ],
  ];
  if (isPhone()) {
    // A phone shows a menu as a bottom sheet over a backdrop (§9).
    div(document.body, 'suggestion-bg');
    menu(groups, 'mod-sheet');
    return;
  }
  const main = menu(groups);
  main.setCssStyles({ left: '420px', top: '96px' });
  const sub = menu([
    [
      { title: 'New window', icon: 'lucide-maximize' },
      { title: 'Default app', icon: 'lucide-arrow-up-right', cls: 'selected' },
    ],
    [{ title: 'Reveal in file explorer', icon: 'lucide-folder-open' }],
  ]);
  afterLayout.push(() => {
    const parent = main.querySelector('.menu-item.has-submenu')?.getBoundingClientRect();
    const box = main.getBoundingClientRect();
    const rtl = document.body.hasClass('mod-rtl');
    const width = sub.getBoundingClientRect().width;
    sub.setCssStyles({ left: `${Math.round(rtl ? box.left - width : box.right)}px`, top: `${Math.round(parent?.top ?? box.top)}px` });
  });
}

function popover(): void {
  backdrop();
  const hover = div(document.body, 'popover hover-popover', undefined, { style: isPhone() ? 'left: 12px; top: 180px;' : 'left: 520px; top: 220px;' });
  const embed = div(hover, 'markdown-embed is-loaded');
  const content = div(embed, 'markdown-embed-content node-insert-event');
  const view = div(content, `markdown-preview-view markdown-rendered node-insert-event ${EMBED_CLASSES}`);
  const sizer = div(view, 'markdown-preview-sizer markdown-preview-section');
  div(sizer, 'markdown-preview-pusher', undefined, { style: 'width: 1px; height: 0.1px; margin-bottom: 0px;' });
  const header = div(sizer, 'mod-header mod-ui');
  div(header, 'inline-title', 'Sulama planı', { contenteditable: 'true', spellcheck: 'false', tabindex: -1, enterkeyhint: 'done' });
  metadataContainer(header, SAMPLE_PROPS.slice(3, 5));
  const md = new Rendered(sizer, true);
  md.heading(2, ['Haftalık tablo']);
  md.p(sentence(1), ' ', ilink('Şehir bahçesi günlüğü'), ' ', strong('önemli'), '.');
  md.list({ items: [{ parts: ['Salı ve perşembe: 45 dakika'], task: 'x' }, { parts: ['Cumartesi: 20 dakika'], task: ' ' }] });
  md.callout({ type: 'tip', icon: 'lucide-flame', title: ['İpucu'], body: (_c, inner) => inner.p(sentence(3)) });
  div(div(sizer, 'mod-footer mod-ui'), 'embedded-backlinks');
  hide(div(embed, 'markdown-embed-content'));
  icon(div(embed, 'markdown-embed-link', undefined, { 'aria-label': 'Open link' }), 'lucide-maximize-2');
}

type Placement = 'bottom' | 'top' | 'left' | 'right';

/**
 * `.tooltip` of §7.7 next to `target`. The app measures the tooltip and writes `top`, `left`,
 * `width`, `height`; here `top`/`left` are the top-left corner of the box.
 */
function tooltip(target: HTMLElement, text: string, placement: Placement): void {
  const tip = div(document.body, `tooltip${placement === 'bottom' ? '' : ` mod-${placement}`}`, text);
  div(tip, 'tooltip-arrow');
  afterLayout.push(() => {
    const gap = 8;
    const anchor = target.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const centerX = anchor.left + anchor.width / 2 - size.width / 2;
    const centerY = anchor.top + anchor.height / 2 - size.height / 2;
    const at: Record<Placement, [left: number, top: number]> = {
      bottom: [centerX, anchor.bottom + gap],
      top: [centerX, anchor.top - gap - size.height],
      left: [anchor.left - gap - size.width, centerY],
      right: [anchor.right + gap, centerY],
    };
    const [left, top] = at[placement];
    tip.setCssStyles({ top: `${Math.round(top)}px`, left: `${Math.round(left)}px`, width: `${size.width}px`, height: `${size.height}px` });
  });
}

function tooltipsAndNotices(): void {
  backdrop();
  const { content } = modal({ title: ['Tooltips and notices'] });
  el(content, 'p', '', 'Each button below has one tooltip, placed on the side its label names.');
  // Harness layout only: spreads the four anchors so each tooltip has room.
  const row = div(content, 'gallery-tooltip-row');
  const placements: Array<[Placement, string]> = [['bottom', 'Below (default)'], ['top', 'Above'], ['left', 'Left'], ['right', 'Right']];
  for (const [placement, label] of placements) {
    const button = el(row, 'button', '', label, { 'aria-label': `Tooltip ${label}`, 'data-tooltip-position': placement });
    tooltip(button, placement === 'top' ? 'A longer tooltip: ⌘ ⇧ P opens the palette' : `Tooltip ${label}`, placement);
  }
  const notices = div(document.body, 'notice-container');
  div(div(notices, 'notice'), 'notice-message', 'Kaydedildi.');
  div(div(notices, 'notice'), 'notice-message', `A long notice that wraps over several lines. ${sentence(0)} ${sentence(1)}`);
  div(div(notices, 'notice is-loading'), 'notice-message', 'Indexing 1.284 files…');
  const withButtons = div(notices, 'notice');
  div(withButtons, 'notice-message', 'The file changed on the server while you were editing it.');
  const buttons = div(withButtons, 'notice-button-container');
  div(buttons, 'notice-cta', 'Reload', { role: 'button', tabindex: 0 });
  div(buttons, 'notice-cta', 'Keep mine', { role: 'button', tabindex: 0 });
}

export const OVERLAY_SURFACES: Record<string, Surface> = {
  modal: () => {
    backdrop();
    plainModal();
  },
  'modal-confirm': () => {
    backdrop();
    confirmModal();
  },
  'modal-long': () => {
    backdrop();
    longModal();
  },
  'prompt-commands': () => {
    backdrop();
    prompt('tog', 'Select a command…', NAVIGATE, (results) => COMMANDS.forEach((row) => suggestionRow(results, row)));
  },
  'prompt-switcher': () => {
    backdrop();
    prompt('su', 'Find or create a note…', [...NAVIGATE.slice(0, 2), ['⌘ ↵', 'to open in new tab'], ['⇧ ↵', 'to create'], ['esc', 'to dismiss']], (results) => SWITCHER.forEach((row) => suggestionRow(results, row, true)));
  },
  'prompt-empty': () => {
    backdrop();
    prompt('zzxq', 'Select a command…', NAVIGATE, (results) => {
      div(results, 'suggestion-empty', 'No commands found.');
    });
  },
  suggest,
  menu: menuSurface,
  popover,
  'tooltip-notice': tooltipsAndNotices,
};
