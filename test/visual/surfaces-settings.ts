// Settings modal and bare form controls (dom-and-css §6, §7.4).
import { dropdown, searchInput, setting, settingToggle, slider, textIconButton, toggle } from './controls';
import { add, div, el, hide, icon, iconButton, make, span, type Part } from './dom';
import { code, kbd, multiSelect, xlink } from './markdown';
import { modal } from './surfaces-overlays';
import { backdrop } from './surfaces-shell';
import type { Surface } from './surfaces';
import { longWord, sentence } from './text';

interface NavItem {
  id: string;
  title: string;
  icon?: string;
}

const NAV: Array<{ title: string; section: string; items: NavItem[] }> = [
  {
    title: 'Options',
    section: 'options',
    items: [
      { id: 'about', title: 'General', icon: 'lucide-settings' },
      { id: 'appearance', title: 'Appearance', icon: 'lucide-palette' },
      { id: 'interface', title: 'Interface', icon: 'lucide-layout' },
      { id: 'editor', title: 'Editor', icon: 'lucide-edit-3' },
      { id: 'file', title: 'Files and links', icon: 'lucide-folder-open' },
      { id: 'hotkeys', title: 'Hotkeys', icon: 'lucide-keyboard' },
      { id: 'keychain', title: 'Keychain', icon: 'lucide-key' },
      { id: 'plugins', title: 'Core plugins', icon: 'lucide-blocks' },
      { id: 'community-plugins', title: 'Community plugins', icon: 'lucide-puzzle' },
    ],
  },
  {
    title: 'Core plugins',
    section: 'core-plugins',
    items: [
      { id: 'backlink', title: 'Backlinks', icon: 'links-coming-in' },
      { id: 'daily-notes', title: 'Daily notes', icon: 'lucide-calendar' },
      { id: 'file-recovery', title: 'File recovery', icon: 'lucide-history' },
      { id: 'page-preview', title: 'Page preview', icon: 'lucide-file-search' },
      { id: 'switcher', title: 'Quick switcher', icon: 'lucide-navigation' },
      { id: 'templates', title: 'Templates', icon: 'lucide-copy' },
    ],
  },
  {
    title: 'Community plugins',
    section: 'community-plugins',
    items: [
      { id: 'bahce-takvimi', title: 'Bahçe takvimi' },
      { id: 'calendar', title: 'Calendar' },
      { id: 'style-settings', title: 'Style Settings' },
      { id: 'table-tools', title: 'A plugin with a rather long display name for the list' },
      { id: 'olcum-gunlugu', title: 'Ölçüm günlüğü' },
    ],
  },
];

/** The settings modal of §7.4. `active: null` is the state where no tab is open (phone tab list). */
function settingsModal(active: string | null, fill?: (content: HTMLDivElement) => void): void {
  const { title, content } = modal({ cls: 'mod-settings mod-sidebar-layout', contentCls: 'vertical-tabs-container' });
  iconButton(title, 'div', 'modal-setting-back-button mod-raised', 'lucide-chevron-left', 'Back');
  const activeItem = NAV.flatMap((group) => group.items).find((item) => item.id === active);
  div(title, '', activeItem?.title ?? 'Settings');

  const header = div(content, 'vertical-tab-header', undefined, { tabindex: -1 });
  searchInput(div(header, 'setting-search-container'), { cls: 'mod-raised', placeholder: 'Search settings…' });
  hide(div(header, 'setting-search-results'));
  const groups = div(header, 'vertical-tab-header-group-container');
  for (const group of NAV) {
    const groupEl = div(groups, 'vertical-tab-header-group');
    div(groupEl, 'vertical-tab-header-group-title', group.title);
    const items = div(groupEl, 'vertical-tab-header-group-items', undefined, { 'data-section': group.section });
    for (const item of group.items) {
      const nav = div(items, `vertical-tab-nav-item tappable${item.id === active ? ' is-active' : ''}`, undefined, { 'data-setting-id': item.id, tabindex: -1 });
      // A community plugin's tab has no icon child (§7.4).
      if (item.icon) icon(div(nav, 'vertical-tab-nav-item-icon'), item.icon);
      div(nav, 'vertical-tab-nav-item-title', item.title);
      icon(div(nav, 'vertical-tab-nav-item-chevron'), 'lucide-chevron-right');
    }
  }
  const tab = div(div(content, 'vertical-tab-content-container', undefined, { tabindex: -1 }), 'vertical-tab-content');
  fill?.(tab);
}

function group(parent: Node, heading: string, cls = ''): HTMLDivElement {
  const groupEl = div(parent, `setting-group${cls ? ` ${cls}` : ''}`);
  setting(groupEl, { name: heading, cls: 'setting-item-heading' });
  div(groupEl, 'setting-group-search');
  return div(groupEl, 'setting-items');
}

function editorTab(tab: HTMLDivElement): void {
  const display = group(tab, 'Display');
  setting(display, { name: 'Default folder for new notes', desc: ['Where a note goes when no folder is chosen.'] }).control.createEl('input', { type: 'text', value: 'Günlük', placeholder: 'Example: folder/subfolder', attr: { spellcheck: 'false' } });
  settingToggle(display, 'Readable line length', true, ['Limit the maximum line length. Less content fits on screen, but long blocks of text are more readable.']);
  settingToggle(display, 'Show line numbers', false);
  dropdown(setting(display, { name: 'Default editing mode', desc: ['The mode a new tab starts in.'] }).control, ['Live Preview', 'Source mode'], 0);
  slider(setting(display, { name: 'Font size', desc: ['Font size in pixels that affects the editor and the reading view.'] }).control, 16, 10, 30);
  setting(display, { name: 'Behaviour', cls: 'setting-item-heading' });
  setting(display, { name: 'Text formatting', desc: ['Bold, italic and highlight colours.'], cls: 'mod-navigable' });

  const advanced = group(tab, 'Advanced');
  el(setting(advanced, { name: 'Rebuild the search index', desc: ['Takes about a minute for 1.284 files.'] }).control, 'button', '', 'Rebuild');
  const update = setting(advanced, { name: 'Check for updates', desc: ['Current version: 2.0.0-alpha.0. ', xlink('https://example.org/changelog', 'Read the changelog'), '.'] });
  iconButton(update.control, 'div', 'extra-setting-button', 'lucide-rotate-ccw', 'Restore default', { tabindex: 0 });
  el(update.control, 'button', 'mod-cta', 'Check now');
  setting(advanced, { name: 'Accent colour', desc: ['Used for links, toggles and the active tab.'] }).control.createEl('input', { type: 'color', value: '#8a5cf5' });
  const progress = setting(advanced, { name: 'Indexing attachments', desc: ['412 of 1.284 files.'] });
  div(div(progress.control, 'setting-progress-bar'), 'setting-progress-bar-inner', undefined, { style: 'width: 32%;' });
  const disabled = setting(advanced, { name: 'Hardware acceleration', desc: ['Not available in the browser.'], cls: 'is-disabled mod-toggle' });
  toggle(disabled.control, false, true);
  const long = setting(advanced, {
    name: 'A setting whose name is long enough to wrap onto a second line on a narrow screen',
    desc: [
      'A long description with a link and code. ', sentence(0), ' Set ', code('readableLineLength'), ' in ', code('.obsidian/app.json'), ' to change it by hand, or see ',
      xlink('https://example.org/help/settings', 'the help page'), '. ', sentence(4), ' ', longWord(90),
    ],
  });
  const danger = el(long.control, 'button', 'mod-destructive mod-cta mod-warning', 'Reset everything');
  danger.setAttribute('aria-label', 'Reset everything');
}

function hotkeyRow(parent: Node, name: string, keys: string[]): void {
  const row = setting(parent, { name });
  const hotkeys = div(row.control, 'setting-command-hotkeys');
  for (const key of keys) {
    const hotkey = span(hotkeys, 'setting-hotkey', key);
    icon(span(hotkey, 'setting-hotkey-icon setting-delete-hotkey', undefined, { 'aria-label': 'Delete hotkey' }), 'lucide-x');
  }
  if (keys.length === 0) span(hotkeys, 'setting-hotkey mod-empty', 'Blank');
  icon(span(row.control, 'clickable-icon setting-add-hotkey-button', undefined, { 'aria-label': 'Customize this command' }), 'lucide-plus-circle');
}

/** What `PluginSettingTab.display()` leaves behind: flat `.setting-item`s, no groups (§14). */
function pluginTab(tab: HTMLDivElement): void {
  el(tab, 'h2', '', 'Bahçe takvimi');
  el(tab, 'p', '', 'Plugins write headings and paragraphs straight into the tab, between their settings.');
  setting(tab, { name: 'Calendar', cls: 'setting-item-heading' });
  searchInput(setting(tab, { name: 'Template note', desc: ['The note copied for each new entry.'] }).control, { value: 'Şablon – haftalık özet' });
  const area = setting(tab, { name: 'Reminder text', desc: ['One reminder per line.'] }).control.createEl('textarea', { attr: { spellcheck: 'false', rows: 3 } });
  area.value = 'Fideleri sula\nIşık ölçümünü kaydet\nKompostu çevir';
  setting(tab, { name: 'Date format', desc: ['Your current syntax looks like this: ', make('b', 'u-pop', ['2026-12-23'])] }).control.createEl('input', { type: 'text', value: '', placeholder: 'YYYY-MM-DD', attr: { spellcheck: 'false' } });
  settingToggle(tab, 'Open the calendar on startup', true);
  dropdown(setting(tab, { name: 'Week starts on' }).control, ['Pazartesi', 'Pazar', 'Cumartesi'], 0);
  setting(tab, { name: 'Hotkeys', cls: 'setting-item-heading' });
  hotkeyRow(tab, 'Bahçe takvimi: Open today', ['⌘ ⇧ T']);
  hotkeyRow(tab, 'Bahçe takvimi: Tohum ekim hatırlatıcısını aç ve günlük notuna bağla', ['⌃ ⌥ G', '⌘ K']);
  hotkeyRow(tab, 'Bahçe takvimi: Insert reading', []);
  const reset = setting(tab, { name: 'Reset plugin data', desc: ['Removes every saved reading. This cannot be undone.'] });
  el(reset.control, 'button', 'mod-warning', 'Reset');
}

// --- forms --------------------------------------------------------------------------------------

function formRow(parent: Node, label: string): HTMLDivElement {
  const row = div(parent, 'gallery-form-row');
  div(row, 'gallery-form-label', label);
  return row;
}

function forms(): void {
  backdrop();
  const { content } = modal({ cls: 'mod-lg', title: ['Form controls'] });

  const buttons = formRow(content, 'button');
  el(buttons, 'button', '', 'Default');
  el(buttons, 'button', 'mod-cta', 'mod-cta');
  el(buttons, 'button', 'mod-warning', 'mod-warning');
  el(buttons, 'button', 'mod-destructive', 'mod-destructive');
  el(buttons, 'button', 'mod-destructive mod-cta', 'destructive cta');
  el(buttons, 'button', 'mod-cancel', 'mod-cancel');
  el(buttons, 'button', 'mod-loading', 'mod-loading');
  el(buttons, 'button', '', 'disabled', { disabled: '' });
  el(buttons, 'button', 'mod-cta', 'cta disabled', { disabled: '' });
  icon(el(buttons, 'button', '', undefined, { 'aria-label': 'Icon only' }), 'lucide-plus');

  const textButtons = formRow(content, '.text-icon-button');
  textIconButton(textButtons, 'lucide-plus', 'Add property', '', { tabindex: 0 });
  textIconButton(textButtons, 'lucide-file-plus', 'Create new note', 'mod-pill', { tabindex: 0 });
  textIconButton(textButtons, 'lucide-trash-2', 'Delete', 'mod-destructive', { tabindex: 0 });

  const icons = formRow(content, '.clickable-icon');
  iconButton(icons, 'div', '', 'lucide-settings', 'Default');
  iconButton(icons, 'div', 'is-active', 'lucide-pin', 'Active');
  iconButton(icons, 'div', 'mod-warning', 'lucide-trash-2', 'Warning');
  iconButton(icons, 'div', '', 'lucide-arrow-left', 'Disabled', { 'aria-disabled': 'true' });
  iconButton(icons, 'button', '', 'lucide-search', 'Button element');
  iconButton(icons, 'span', '', 'lucide-plus', 'Span element');

  const texts = formRow(content, 'input[type=text | number | search | date]');
  texts.createEl('input', { type: 'text', placeholder: 'Empty, with placeholder' });
  texts.createEl('input', { type: 'text', value: 'Filled: çatı bahçesi' });
  texts.createEl('input', { type: 'text', value: 'Disabled' }).disabled = true;
  texts.createEl('input', { type: 'text', value: 'invalid', attr: { pattern: '[0-9]+' } });
  texts.createEl('input', { type: 'number', placeholder: '0' });
  texts.createEl('input', { type: 'number', value: '14' });
  texts.createEl('input', { type: 'number', value: '99', attr: { min: 0, max: 10 } });
  texts.createEl('input', { type: 'search', placeholder: 'Bare search input' });
  texts.createEl('input', { type: 'search', value: 'ölçüm' });
  texts.createEl('input', { type: 'date' });
  texts.createEl('input', { type: 'date', value: '2026-03-21' });
  texts.createEl('input', { type: 'date', value: '2026-03-21' }).disabled = true;

  const areas = formRow(content, 'textarea, select.dropdown');
  areas.createEl('textarea', { attr: { placeholder: 'Empty textarea', rows: 2 } });
  areas.createEl('textarea', { attr: { rows: 2 } }).value = `${sentence(0)}\n${sentence(1)}`;
  areas.createEl('textarea', { attr: { rows: 2, disabled: '' } }).value = 'Disabled';
  dropdown(areas, ['Live Preview', 'Source mode', 'An option with a much longer label than the others'], 0);
  dropdown(areas, ['Disabled dropdown'], 0, { disabled: '' });

  const toggles = formRow(content, 'label.checkbox-container, input[type=checkbox], input.slider, input[type=color]');
  toggle(toggles, false);
  toggle(toggles, true);
  toggle(toggles, false, true);
  toggle(toggles, true, true);
  const boxes: Array<[checked: boolean, indeterminate: boolean, disabled: boolean]> = [[false, false, false], [true, false, false], [false, true, false], [false, false, true], [true, false, true]];
  for (const [checked, indeterminate, disabled] of boxes) {
    const box = toggles.createEl('input', { type: 'checkbox' });
    box.checked = checked;
    box.indeterminate = indeterminate;
    box.disabled = disabled;
  }
  slider(toggles, 35);
  slider(toggles, 80, 0, 100, 10, false).disabled = true;
  toggles.createEl('input', { type: 'color', value: '#8a5cf5' });

  const search = formRow(content, '.search-input-container, .multi-select-container');
  searchInput(search, { placeholder: 'Search…' });
  searchInput(search, { cls: 'mod-raised', value: 'ölçüm' });
  searchInput(search, { value: 'case', decorator: { icon: 'uppercase-lowercase-a', label: 'Match case', active: true } });
  multiSelect(search, ['bahçe', 'saha/ölçüm', 'geçersiz etiket!', 'a-pill-with-a-long-unbroken-label-that-keeps-going'], 2);

  const small = formRow(content, 'kbd, .flair, u-* utilities');
  add(small, kbd('⌘'), kbd('⇧'), kbd('P'), ' ');
  span(small, 'flair', 'flair');
  const utilities: Array<[cls: string, sample: Part]> = [
    ['u-muted', 'u-muted'],
    ['u-small', 'u-small'],
    ['u-numeric', '1.284,50'],
    ['u-pop', 'u-pop'],
    ['u-clickable', 'u-clickable'],
    ['u-faded-text', 'u-faded-text'],
  ];
  for (const [cls, sample] of utilities) add(span(small, cls), sample);
  div(content, 'u-center-text', 'u-center-text: centred line');
  div(content, 'u-break-word', `u-break-word: ${longWord(160)}`);
}

export const SETTINGS_SURFACES: Record<string, Surface> = {
  settings: () => {
    backdrop();
    settingsModal('editor', editorTab);
  },
  'settings-plugin': () => {
    backdrop();
    settingsModal('bahce-takvimi', pluginTab);
  },
  // No tab is open: on a phone this is the tab list. The only spec'd hook for "which pane shows"
  // is the presence of `.vertical-tab-nav-item.is-active`.
  'settings-nav': () => {
    backdrop();
    settingsModal(null);
  },
  forms,
};
