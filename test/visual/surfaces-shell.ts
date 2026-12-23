// Shell, workspace and pane surfaces.
import { div, el, icon, resizeHandle } from './dom';
import { br, code, ilink, imageUrl, strong, tag, type Rendered } from './markdown';
import type { PaneId, PaneVariant } from './panes';
import { buildShell, DEFAULT_STATUS, DEFAULT_TABS, emptyLeaf, isPhone, markdownLeaf, tabGroup, type DrawerState, type ShellOptions, type StatusItem, type TabSpec, type ViewAction } from './shell';
import type { Surface } from './surfaces';
import { longTitle, longWord, NOTE_TITLE, sentence } from './text';

/** The short note shown in the active leaf behind most surfaces. */
export function shortNote(md: Rendered): void {
  md.heading(2, ['Bu hafta']);
  md.p(sentence(0), ' ', ilink('Sulama planı'), ' and ', ilink('Kompost günlüğü', { unresolved: true }), ' hold the details. ', tag('bahçe'));
  md.list({
    items: [
      { parts: ['Fideleri ', strong('perşembe'), ' günü dışarı al'] },
      { parts: ['Check the drip line near the ', code('north-east'), ' bed'] },
      { parts: ['Işık ölçümlerini tabloya ekle', br(), 'second line of the same item'] },
    ],
  });
  md.p(sentence(1));
}

/** The shell every overlay and pane surface sits on. */
export function backdrop(options: ShellOptions = {}): ReturnType<typeof buildShell> {
  return buildShell({ note: { mode: 'preview', fill: shortNote }, ...options });
}

/** A drawer that is on screen on both profiles: pinned on a tablet, slid in on a phone. */
const shown = (): DrawerState => (isPhone() ? 'open' : 'pinned');

const LEFT_PANES: PaneId[] = ['files', 'search', 'bookmarks', 'outline', 'tags', 'backlinks'];

function paneSurface(id: PaneId, variant: PaneVariant = 'full'): Surface {
  return () => {
    backdrop({ left: { state: shown(), panes: LEFT_PANES.includes(id) ? LEFT_PANES : [...LEFT_PANES.slice(0, 5), id], active: id, variant } });
  };
}

function splits(root: HTMLElement): void {
  // Every group is on screen on a tablet; a phone shows only the active one.
  const all = !isPhone();
  const note = (title: string, highlighted = false) => (content: HTMLElement, _index: number, leaf: HTMLElement): void => {
    if (highlighted) leaf.addClass('is-highlighted');
    markdownLeaf(content, { mode: 'preview', title, fill: shortNote });
  };
  tabGroup(root, {
    tabs: [{ title: NOTE_TITLE }, { title: 'Sulama planı', pinned: true }],
    active: 0,
    focused: true,
    visible: true,
    top: true,
    leftSpace: true,
    leaf: note(NOTE_TITLE),
  });
  const nested = div(root, 'workspace-split mod-horizontal');
  resizeHandle(nested);
  tabGroup(nested, {
    tabs: [{ title: 'Işık ölçümleri' }, { title: 'Fide takvimi' }, { title: 'Toprak ölçümleri', type: 'canvas', icon: 'lucide-layout-dashboard' }],
    active: 1,
    visible: all,
    top: true,
    rightSpace: true,
    leaf: note('Fide takvimi', true),
  });
  tabGroup(nested, {
    tabs: [{ title: 'New tab', type: 'empty' }],
    active: 0,
    visible: all,
    leaf: (content) => emptyLeaf(content),
  });
}

function stacked(root: HTMLElement): void {
  const titles = [NOTE_TITLE, 'Sulama planı', 'Işık ölçümleri'];
  tabGroup(root, {
    tabs: titles.map((title) => ({ title })),
    active: 1,
    focused: true,
    visible: true,
    top: true,
    leftSpace: true,
    rightSpace: true,
    stacked: true,
    leaf: (content, index) => {
      markdownLeaf(content, { mode: 'preview', title: titles[index], fill: shortNote });
    },
  });
}

function tabSwitcher(): void {
  const switcher = div(document.body, 'mobile-tab-switcher');
  const container = div(div(div(switcher, 'mobile-tab-switcher-scroll'), 'mobile-tab-switcher-inner-scroll'), 'mobile-tab-group-container');
  const tabs: Array<{ title: string; active?: boolean; pinned?: boolean; empty?: boolean }> = [
    { title: NOTE_TITLE, active: true },
    { title: 'Sulama planı', pinned: true },
    { title: 'New tab', empty: true },
    { title: DEFAULT_TABS[2]?.title ?? '' },
    { title: 'Işık ölçümleri' },
  ];
  for (const tab of tabs) {
    const tabEl = div(container, `mobile-tab${tab.active ? ' is-active' : ''}`);
    const preview = div(tabEl, 'mobile-tab-preview');
    if (tab.pinned) icon(div(preview, 'mobile-tab-pin'), 'lucide-pin');
    icon(div(preview, 'close-button', undefined, { 'aria-label': 'Close' }), 'lucide-x');
    if (tab.empty) div(preview, 'mobile-tab-preview-empty', 'No file is open');
    else el(preview, 'img', 'mobile-tab-preview-embed', undefined, { src: imageUrl(390, 520, tab.title), alt: '' });
    div(tabEl, 'mobile-tab-title', tab.title);
  }
  const menubar = div(switcher, 'mobile-tab-switcher-menubar');
  icon(div(menubar, 'mobile-tab-switcher-menu-button tappable', undefined, { 'aria-label': 'New tab' }), 'lucide-plus');
  div(menubar, 'mobile-tab-switcher-menu-spacer');
  icon(div(menubar, 'mobile-tab-switcher-menu-button tappable', undefined, { 'aria-label': 'More options' }), 'lucide-more-horizontal');
  div(menubar, 'mobile-tab-switcher-menu-spacer');
  div(menubar, 'mobile-tab-switcher-menu-button tappable', 'Done');
}

function stress(): void {
  const tabs: TabSpec[] = Array.from({ length: 40 }, (_unused, index) => ({
    title: index % 3 === 0 ? `${index + 1} ${longTitle(200)}` : index % 3 === 1 ? `Sekme ${index + 1}` : longWord(200),
    pinned: index === 2,
  }));
  const status: StatusItem[] = [
    ...DEFAULT_STATUS,
    ...Array.from({ length: 8 }, (_unused, index) => ({ plugin: `stress-${index}`, segments: [index % 2 ? `Eklenti durumu ${index}` : longTitle(40)], clickable: index % 3 === 0 })),
  ];
  const actionIcons = ['lucide-bookmark', 'lucide-edit-3', 'lucide-link', 'lucide-share-2', 'lucide-printer', 'lucide-history', 'lucide-star', 'lucide-download', 'lucide-copy', 'lucide-search', 'lucide-pin', 'lucide-trash-2', 'lucide-info', 'lucide-more-vertical'];
  const actions: ViewAction[] = actionIcons.map((iconId, index) => ({ icon: iconId, label: `Action ${index + 1}` }));
  backdrop({
    tabs,
    status,
    left: { variant: 'stress' },
    right: { variant: 'stress' },
    note: {
      mode: 'preview',
      title: longTitle(200),
      crumbs: [longTitle(200), longWord(200)],
      actions,
      fill: (md) => {
        md.heading(1, [longTitle(200)]);
        md.heading(2, [longWord(200)]);
        md.p('Before the word ', longWord(300), ' and after it. ', sentence(2));
        md.callout({ type: 'warning', icon: 'lucide-alert-triangle', title: [longWord(300)], body: (_content, inner) => inner.p(sentence(3)) });
        md.table([['Ölçüm'], ['Değer']], [[['Işık'], [longWord(300)]], [[longTitle(200)], ['14']]]);
      },
    },
  });
}

export const SHELL_SURFACES: Record<string, Surface> = {
  shell: () => {
    backdrop();
  },
  'shell-splits': () => {
    backdrop({ root: splits });
  },
  'shell-stacked': () => {
    backdrop({ root: stacked, right: { state: 'closed' } });
  },
  'shell-collapsed': () => {
    backdrop({ left: { state: 'closed' }, right: { state: 'closed' } });
  },
  // Phone: the drawer slid in over the workspace. Tablet: the unpinned, floating drawer.
  'drawer-left': () => {
    backdrop({ left: { state: 'open' }, right: { state: 'closed' } });
  },
  'drawer-right': () => {
    backdrop({ left: { state: 'closed' }, right: { state: 'open' } });
  },
  'drawer-picker': () => {
    backdrop({ left: { state: shown(), panes: LEFT_PANES, active: 'files', pickerOpen: true } });
  },
  'tab-switcher': () => {
    backdrop();
    tabSwitcher();
  },
  'mobile-toolbar': () => {
    backdrop({
      toolbar: true,
      note: {
        mode: 'source',
        editor: {
          focused: true,
          fill: (editor) => {
            editor.line('HyperMD-header HyperMD-header-2', [['## ', 'formatting formatting-header formatting-header-2 header header-2'], ['Bu hafta', 'header header-2']]);
            const active = editor.line('', [sentence(0), ' ', ['**', 'formatting formatting-strong strong'], ['kalın', 'strong'], ['**', 'formatting formatting-strong formatting-strong-end strong']], { active: true });
            editor.cursorAfter(active);
            editor.blank();
            editor.line('', [sentence(1)]);
          },
        },
      },
    });
  },
  'pane-files': paneSurface('files'),
  'pane-search': paneSurface('search'),
  'pane-backlinks': paneSurface('backlinks'),
  'pane-outgoing': paneSurface('outgoing'),
  'pane-outline': paneSurface('outline'),
  'pane-tags': paneSurface('tags'),
  'pane-bookmarks': paneSurface('bookmarks'),
  'pane-properties': paneSurface('properties'),
  'pane-file-properties': paneSurface('file-properties'),
  'pane-empty': () => {
    backdrop({ left: { state: shown(), panes: LEFT_PANES, active: 'bookmarks', variant: 'empty' }, right: { variant: 'empty' } });
  },
  // A drawer without any pane: `.workspace-sidedock-empty-state`.
  'pane-empty-dock': () => {
    backdrop({ left: { state: shown(), panes: [], active: null } });
  },
  stress,
};
