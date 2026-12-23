// workspace/'s built-in registrar (seams §2.4): the view types `empty`, `image`, `audio`, `video`,
// `pdf` with their extensions, the tab and pane commands with the reference's ids and default
// hotkeys, and the protocol actions `open` and `new` (vault-format §5.7).
import type * as O from 'obsidian';
import { parseLinktext } from '../base/links';
import { Platform } from '../base/platform';
import { normalizePath } from '../base/util';
import { anyPhase, type AppInternal } from '../internal';
import { TFile } from '../vault/files';
import { EMPTY_VIEW_TYPE, EmptyView } from './empty-view';
import { WorkspaceTabs, type WorkspaceMobileDrawer } from './items';
import type { WorkspaceLeaf } from './leaf';
import { AUDIO_EXTENSIONS, AudioView, IMAGE_EXTENSIONS, ImageView, PDF_EXTENSIONS, PdfView, VIDEO_EXTENSIONS, VideoView } from './media-views';
import { parseProtocolUrl, safeNotice } from './protocol-handler';
import { t, type StringKey } from './strings';
import { FileView } from './views';
import type { Workspace } from './workspace';

type Hotkey = O.Hotkey;

export function registerBuiltins(app: AppInternal): void {
  registerViews(app);
  registerCommands(app);
  registerProtocolActions(app);
}

function registerViews(app: AppInternal): void {
  const registry = app.viewRegistry;
  const asView = <T>(view: T): O.View => view as unknown as O.View;
  registry.registerView(EMPTY_VIEW_TYPE, (leaf) => asView(new EmptyView(leaf)));
  registry.registerViewWithExtensions(IMAGE_EXTENSIONS, 'image', (leaf) => asView(new ImageView(leaf)));
  registry.registerViewWithExtensions(AUDIO_EXTENSIONS, 'audio', (leaf) => asView(new AudioView(leaf)));
  registry.registerViewWithExtensions(VIDEO_EXTENSIONS, 'video', (leaf) => asView(new VideoView(leaf)));
  registry.registerViewWithExtensions(PDF_EXTENSIONS, 'pdf', (leaf) => asView(new PdfView(leaf)));
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

function workspaceOf(app: AppInternal): Workspace {
  return app.workspace as unknown as Workspace;
}

/** The tab a tab command acts on: the active one when it is in the main area, else the main area's most recent. */
function targetLeaf(app: AppInternal): WorkspaceLeaf | null {
  const workspace = workspaceOf(app);
  if (!anyPhase(workspace).rootSplit) return null;
  const active = workspace.activeLeaf;
  if (active && active.parent) return active;
  return workspace.getMostRecentLeaf();
}

function rootLeaf(app: AppInternal): WorkspaceLeaf | null {
  const workspace = workspaceOf(app);
  if (!anyPhase(workspace).rootSplit) return null;
  const active = workspace.activeLeaf;
  return active && active.getRoot() === workspace.rootSplit ? active : workspace.getMostRecentLeaf();
}

function activeFile(app: AppInternal): O.TFile | null {
  const view: unknown = rootLeaf(app)?.view;
  return view instanceof FileView ? view.file : null;
}

function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).then(
    () => safeNotice(t('notice.copied')),
    (error) => console.error(error),
  );
}

function cycleTab(app: AppInternal, delta: number): void {
  const leaf = targetLeaf(app);
  const group = leaf?.parent;
  if (!leaf || !group || group.children.length < 2) return;
  const count = group.children.length;
  const next = group.children[(group.children.indexOf(leaf) + delta + count) % count];
  if (next) workspaceOf(app).setActiveLeaf(next, { focus: true });
}

function gotoTab(app: AppInternal, index: number): void {
  const group = rootLeaf(app)?.parent;
  if (!group) return;
  const leaf = index < 0 ? group.children[group.children.length - 1] : group.children[index];
  if (leaf) workspaceOf(app).setActiveLeaf(leaf, { focus: true });
}

/** Moves the focus to the nearest tab group that lies in the given direction on screen. */
function focusDirection(app: AppInternal, dx: number, dy: number): void {
  const workspace = workspaceOf(app);
  const from = rootLeaf(app)?.parent;
  if (!(from instanceof WorkspaceTabs)) return;
  const origin = from.containerEl.getBoundingClientRect();
  const cx = origin.left + origin.width / 2;
  const cy = origin.top + origin.height / 2;
  let best: WorkspaceTabs | null = null;
  let bestDistance = Infinity;
  for (const group of workspace.getRootTabGroups()) {
    if (group === from) continue;
    const rect = group.containerEl.getBoundingClientRect();
    const ox = rect.left + rect.width / 2 - cx;
    const oy = rect.top + rect.height / 2 - cy;
    const along = ox * dx + oy * dy;
    if (along <= 0) continue;
    const distance = along + Math.abs(ox * dy + oy * dx) * 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = group;
    }
  }
  const leaf = (best as WorkspaceTabs | null)?.children[(best as WorkspaceTabs | null)?.currentTab ?? 0];
  if (leaf) workspace.setActiveLeaf(leaf, { focus: true });
}

function toggleDrawer(app: AppInternal, side: 'left' | 'right'): void {
  const workspace = anyPhase(app.workspace);
  const drawer = (side === 'left' ? workspace.leftSplit : workspace.rightSplit) as WorkspaceMobileDrawer | null;
  drawer?.toggle();
}

function registerCommands(app: AppInternal): void {
  const workspace = workspaceOf(app);
  const mod = (key: string, ...extra: O.Modifier[]): Hotkey[] => [{ modifiers: ['Mod', ...extra], key }];
  const add = (id: string, name: StringKey, icon: string, run: () => unknown, options: { hotkeys?: Hotkey[]; when?: () => boolean; vars?: Record<string, string | number> } = {}): void => {
    const command: O.Command = { id, name: t(name, options.vars), icon };
    if (options.hotkeys) command.hotkeys = options.hotkeys;
    command.checkCallback = (checking: boolean) => {
      // Nothing here makes sense before there is a layout.
      if (!anyPhase(workspace).rootSplit || (options.when && !options.when())) return false;
      if (!checking) run();
      return true;
    };
    app.commands.addCommand(command);
  };

  add(
    'workspace:new-tab',
    'command.new-tab',
    'lucide-plus',
    () => workspace.setActiveLeaf(workspace.getLeaf('tab'), { focus: true }),
    { hotkeys: mod('T') },
  );
  add('workspace:close', 'command.close', 'lucide-x', () => targetLeaf(app)?.detach(), {
    hotkeys: mod('W'),
    when: () => {
      const leaf = targetLeaf(app);
      return !!leaf && !leaf.pinned;
    },
  });
  add('workspace:close-others', 'command.close-others', 'lucide-x', () => {
    const keep = rootLeaf(app);
    const leaves: WorkspaceLeaf[] = [];
    workspace.iterateRootLeaves((leaf) => leaves.push(leaf as WorkspaceLeaf));
    for (const leaf of leaves) if (leaf !== keep && !leaf.pinned) leaf.detach();
  });
  add('workspace:close-tab-group', 'command.close-tab-group', 'lucide-x', () => {
    const group = rootLeaf(app)?.parent;
    if (group) for (const leaf of group.children.slice()) if (!leaf.pinned) leaf.detach();
  });
  add('workspace:close-others-tab-group', 'command.close-others-tab-group', 'lucide-x', () => {
    const leaf = rootLeaf(app);
    if (leaf) workspace.closeOthers(leaf);
  });
  add('workspace:undo-close-pane', 'command.undo-close', 'lucide-undo-2', () => void workspace.undoCloseTab(), {
    hotkeys: mod('T', 'Shift'),
    when: () => workspace.undoHistory.length > 0,
  });

  const split = (direction: O.SplitDirection) => (): void => {
    const leaf = rootLeaf(app);
    if (leaf) void workspace.duplicateLeaf(leaf, 'split', direction);
  };
  add('workspace:split-vertical', 'command.split-vertical', 'lucide-separator-vertical', split('vertical'), { when: () => Platform.canSplit });
  add('workspace:split-horizontal', 'command.split-horizontal', 'lucide-separator-horizontal', split('horizontal'), { when: () => Platform.canSplit });

  add('workspace:next-tab', 'command.next-tab', 'lucide-arrow-right', () => cycleTab(app, 1), { hotkeys: [{ modifiers: ['Ctrl'], key: 'Tab' }] });
  add('workspace:previous-tab', 'command.previous-tab', 'lucide-arrow-left', () => cycleTab(app, -1), {
    hotkeys: [{ modifiers: ['Ctrl', 'Shift'], key: 'Tab' }],
  });
  for (let n = 1; n <= 8; n++) {
    add(`workspace:goto-tab-${n}`, 'command.goto-tab', 'lucide-hash', () => gotoTab(app, n - 1), { hotkeys: mod(String(n)), vars: { n } });
  }
  add('workspace:goto-last-tab', 'command.goto-last-tab', 'lucide-hash', () => gotoTab(app, -1), { hotkeys: mod('9') });

  add('workspace:toggle-pin', 'command.toggle-pin', 'lucide-pin', () => targetLeaf(app)?.togglePinned());
  add(
    'workspace:edit-file-title',
    'command.edit-title',
    'lucide-pencil',
    () => {
      const view = rootLeaf(app)?.view as unknown as { titleEl?: HTMLElement };
      const titleEl = view?.titleEl;
      if (!titleEl) return;
      titleEl.focus();
      const selection = titleEl.ownerDocument.getSelection();
      selection?.selectAllChildren(titleEl);
    },
    { hotkeys: [{ modifiers: [], key: 'F2' }], when: () => !!activeFile(app) },
  );
  add(
    'workspace:copy-path',
    'command.copy-path',
    'lucide-copy',
    () => {
      const file = activeFile(app);
      if (file) copyText(file.path);
    },
    { when: () => !!activeFile(app) },
  );
  add(
    'workspace:copy-url',
    'command.copy-url',
    'lucide-link',
    () => {
      const file = activeFile(app);
      if (file) copyText(app.getObsidianUrl(file));
    },
    { when: () => !!activeFile(app) && typeof app.getObsidianUrl === 'function' },
  );

  add('workspace:focus-left', 'command.focus-left', 'lucide-arrow-left', () => focusDirection(app, -1, 0));
  add('workspace:focus-right', 'command.focus-right', 'lucide-arrow-right', () => focusDirection(app, 1, 0));
  add('workspace:focus-top', 'command.focus-top', 'lucide-arrow-up', () => focusDirection(app, 0, -1));
  add('workspace:focus-bottom', 'command.focus-bottom', 'lucide-arrow-down', () => focusDirection(app, 0, 1));

  // These four carry `app:` ids in the reference; they are workspace behaviour, so they live here.
  add('app:toggle-left-sidebar', 'command.toggle-left', 'sidebar-left', () => toggleDrawer(app, 'left'));
  add('app:toggle-right-sidebar', 'command.toggle-right', 'sidebar-right', () => toggleDrawer(app, 'right'));
  add('app:go-back', 'command.go-back', 'lucide-arrow-left', () => void rootLeaf(app)?.history.back(), {
    hotkeys: mod('ArrowLeft', 'Alt'),
    when: () => !!rootLeaf(app)?.history.canGoBack(),
  });
  add('app:go-forward', 'command.go-forward', 'lucide-arrow-right', () => void rootLeaf(app)?.history.forward(), {
    hotkeys: mod('ArrowRight', 'Alt'),
    when: () => !!rootLeaf(app)?.history.canGoForward(),
  });
}

// ---------------------------------------------------------------------------------------------
// Protocol actions
// ---------------------------------------------------------------------------------------------

function paneType(value: unknown): O.PaneType | false {
  return value === 'tab' || value === 'split' || value === 'window' ? value : false;
}

function isTrue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== 'false' && value !== '0';
}

/** `open`: resolve `file` like a link and show it, scrolled to its subpath (VF §5.7). */
export async function openAction(app: AppInternal, params: O.ObsidianProtocolData): Promise<void> {
  const target = typeof params.file === 'string' ? params.file : typeof params.path === 'string' ? params.path : '';
  // Without a target the action only brings the app to the front, which a browser tab cannot do for itself.
  if (!target) return;
  const { path, subpath } = parseLinktext(target);
  const file = app.metadataCache.getFirstLinkpathDest(normalizePath(path), '');
  if (!file) {
    safeNotice(t('notice.file-not-found', { file: target }));
    return;
  }
  const workspace = workspaceOf(app);
  const leaf = workspace.getLeaf(paneType(params.paneType));
  const hash = typeof params.hash === 'string' && params.hash ? `#${params.hash}` : '';
  const eState: Record<string, unknown> = {};
  if (subpath || hash) eState.subpath = subpath || hash;
  await leaf.openFile(file, { active: true, eState });
}

async function ensureFolder(app: AppInternal, path: string): Promise<void> {
  const slash = path.lastIndexOf('/');
  if (slash <= 0) return;
  const folder = path.slice(0, slash);
  if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder).catch(() => undefined);
}

function joinContent(existing: string, addition: string, where: 'append' | 'prepend', spacing: unknown): string {
  if (!addition) return existing;
  if (where === 'append') {
    if (spacing === 'inline' || existing === '') return existing + addition;
    return existing + (existing.endsWith('\n') ? '' : '\n') + addition;
  }
  // Prepended text goes below a frontmatter block, never above it.
  const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(existing);
  const head = frontmatter ? frontmatter[0] : '';
  const body = existing.slice(head.length);
  const gap = spacing === 'inline' || body === '' ? '' : '\n';
  return head + (head && !head.endsWith('\n') ? '\n' : '') + addition + gap + body;
}

/** `new`: create a note (or reuse one with `append` / `prepend` / `overwrite`), insert content, open it (VF §5.7). */
export async function newAction(app: AppInternal, params: O.ObsidianProtocolData): Promise<void> {
  const workspace = workspaceOf(app);
  let content = typeof params.content === 'string' ? params.content : '';
  if (isTrue(params.clipboard)) {
    try {
      content = await navigator.clipboard.readText();
    } catch (error) {
      console.error(error);
    }
  }

  let path = '';
  if (typeof params.file === 'string' && params.file) {
    path = normalizePath(params.file);
    if (path.split('/').some((segment) => segment === '..' || segment === '.')) {
      safeNotice(t('notice.bad-path', { file: params.file }));
      return;
    }
  } else if (typeof params.name === 'string' && params.name) {
    const name = params.name.replace(/[\\/]/g, ' ').trim();
    const parent = app.fileManager.getNewFileParent(workspace.getActiveFile()?.path ?? '', `${name}.md`);
    path = normalizePath(`${parent.path === '/' ? '' : `${parent.path}/`}${name}`);
  }

  let file: O.TFile | null = null;
  if (!path) {
    file = await app.fileManager.createNewNote({ sourcePath: workspace.getActiveFile()?.path ?? '' });
    if (content) await app.vault.modify(file, content);
  } else {
    if (!/\.[^./]+$/.test(path)) path += '.md';
    const existing = app.vault.getAbstractFileByPath(path);
    const reuse = isTrue(params.append) || isTrue(params.prepend) || isTrue(params.overwrite);
    if (existing instanceof TFile && reuse) {
      file = existing;
      if (isTrue(params.overwrite)) await app.vault.modify(file, content);
      else await app.vault.process(file, (data) => joinContent(data, content, isTrue(params.append) ? 'append' : 'prepend', params.spacing));
    } else {
      if (existing) {
        // Taken, and nothing says to reuse it: the new note gets the next free name.
        const dot = path.lastIndexOf('.');
        path = app.vault.getAvailablePath(path.slice(0, dot), path.slice(dot + 1));
      }
      await ensureFolder(app, path);
      file = await app.vault.create(path, content);
    }
  }
  if (!file || isTrue(params.silent)) return;
  await workspace.getLeaf(paneType(params.paneType)).openFile(file, { active: true });
}

function registerProtocolActions(app: AppInternal): void {
  const handler = app.workspace.protocolHandler;
  handler.register('open', (params) => void openAction(app, params).catch((error) => console.error(error)));
  handler.register('new', (params) => void newAction(app, params).catch((error) => console.error(error)));

  // A browser tab is not the system's handler for `obsidian://`. Links of that scheme that are
  // clicked inside the app go to the same action table instead (VF §5.7).
  document.addEventListener('click', (evt) => {
    if (evt.defaultPrevented || evt.button !== 0) return;
    const link = (evt.target as Element | null)?.closest?.('a[href]');
    const href = link?.getAttribute('href') ?? '';
    if (!/^obsidian:\/\//i.test(href)) return;
    const params = parseProtocolUrl(href);
    if (!params) return;
    evt.preventDefault();
    handler.dispatch(params);
  });
}
