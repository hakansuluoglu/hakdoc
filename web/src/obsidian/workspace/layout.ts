// The layout file (vault-format §1.6): which file, the default layout, and reading a desktop layout.
// HakDoc presents the mobile profile on every device, so it reads and writes the mobile file only.
import type { LayoutNode } from './items';

/** Config-file name (without `.json`) of the layout HakDoc owns. */
export const MOBILE_LAYOUT_NAME = 'workspace-mobile';
/** The desktop app's layout: imported once when there is no mobile file, never written. */
export const DESKTOP_LAYOUT_NAME = 'workspace';

/** Top level of a layout file. Unknown keys are carried along. */
export interface LayoutData {
  main?: LayoutNode;
  left?: LayoutNode;
  right?: LayoutNode;
  'left-ribbon'?: { hiddenItems?: Record<string, boolean> };
  floating?: unknown;
  active?: string;
  lastOpenFiles?: string[];
  [key: string]: unknown;
}

// Default mobile layout of the reference (VF §1.6): which panes sit in which drawer.
const DEFAULT_LEFT = ['file-explorer', 'search', 'tag', 'all-properties', 'bookmarks'];
const DEFAULT_RIGHT = ['backlink', 'outgoing-link', 'outline'];

/** Whether a parsed file looks like a layout at all. */
export function isLayoutData(value: unknown): value is LayoutData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  for (const key of ['main', 'left', 'right']) {
    const node = data[key];
    if (node !== undefined && (node === null || typeof node !== 'object' || Array.isArray(node))) return false;
  }
  return true;
}

function leafNode(type: string): LayoutNode {
  return { type: 'leaf', state: { type, state: {} } };
}

/**
 * The layout of a vault that has none: an empty tab in the main area, the reference's default panes
 * in the drawers. Only view types that are registered get a tab, so a pane whose core plugin is off
 * (or not written yet) does not show up as a placeholder. Both drawers are docked on wide screens,
 * the right one closed, as on the desktop.
 */
export function defaultLayout(isRegistered: (type: string) => boolean): LayoutData {
  const drawer = (types: string[], collapsed: boolean): LayoutNode => {
    const node: LayoutNode = { type: 'mobile-drawer', children: types.filter(isRegistered).map(leafNode), currentTab: 0, pinned: true };
    if (collapsed) node.collapsed = true;
    return node;
  };
  return {
    main: { type: 'split', direction: 'vertical', children: [{ type: 'tabs', children: [leafNode('empty')] }] },
    left: drawer(DEFAULT_LEFT, false),
    right: drawer(DEFAULT_RIGHT, true),
    'left-ribbon': { hiddenItems: {} },
  };
}

function collectLeaves(node: unknown, into: LayoutNode[]): void {
  if (!node || typeof node !== 'object') return;
  const item = node as LayoutNode;
  if (item.type === 'leaf') {
    into.push(item);
    return;
  }
  if (Array.isArray(item.children)) for (const child of item.children) collectLeaves(child, into);
}

function drawerFromSidedock(node: LayoutNode | undefined): LayoutNode {
  const leaves: LayoutNode[] = [];
  collectLeaves(node, leaves);
  let currentTab = 0;
  // The tab on show in the first tab group stays on show.
  const firstTabs = Array.isArray(node?.children) ? (node.children as LayoutNode[]).find((child) => child?.type === 'tabs') : undefined;
  if (firstTabs && Array.isArray(firstTabs.children)) {
    const current = (firstTabs.children as LayoutNode[])[typeof firstTabs.currentTab === 'number' ? firstTabs.currentTab : 0];
    const index = current ? leaves.indexOf(current) : -1;
    if (index > 0) currentTab = index;
  }
  const drawer: LayoutNode = { type: 'mobile-drawer', children: leaves, currentTab, pinned: true };
  if (typeof node?.id === 'string') drawer.id = node.id;
  if (typeof node?.width === 'number') drawer.pinnedSize = node.width;
  if (node?.collapsed === true) drawer.collapsed = true;
  return drawer;
}

/**
 * Maps a desktop layout (`workspace.json`) onto the mobile shape: the main area is taken as it is, a
 * sidebar's tab groups are flattened into one drawer (docked, with the sidebar's width), pop-out
 * windows are dropped.
 */
export function importDesktopLayout(desktop: LayoutData): LayoutData {
  const layout: LayoutData = {};
  if (desktop.main) layout.main = desktop.main;
  layout.left = drawerFromSidedock(desktop.left);
  layout.right = drawerFromSidedock(desktop.right);
  if (desktop['left-ribbon']) layout['left-ribbon'] = desktop['left-ribbon'];
  if (typeof desktop.active === 'string') layout.active = desktop.active;
  if (Array.isArray(desktop.lastOpenFiles)) layout.lastOpenFiles = desktop.lastOpenFiles.slice();
  return layout;
}

// Caps of the recent-file list per kind (VF §1.6).
const RECENT_CAPS = { markdown: 25, canvas: 10, image: 10, other: 10 } as const;
const IMAGE_EXTENSIONS = new Set(['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif']);

function recentKind(path: string): keyof typeof RECENT_CAPS {
  const dot = path.lastIndexOf('.');
  const extension = dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
  if (extension === 'md') return 'markdown';
  if (extension === 'canvas') return 'canvas';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  return 'other';
}

/** `workspace.recentFileTracker`: recently opened paths, most recent first (the file's `lastOpenFiles`). */
export class RecentFileTracker {
  lastOpenFiles: string[];

  constructor() {
    this.lastOpenFiles = [];
  }

  load(paths: unknown): void {
    this.lastOpenFiles = Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : [];
  }

  serialize(): string[] {
    return this.lastOpenFiles.slice();
  }

  add(path: string): void {
    const rest = this.lastOpenFiles.filter((other) => other !== path);
    rest.unshift(path);
    const seen: Record<string, number> = {};
    this.lastOpenFiles = rest.filter((other) => {
      const kind = recentKind(other);
      seen[kind] = (seen[kind] ?? 0) + 1;
      return (seen[kind] as number) <= RECENT_CAPS[kind];
    });
  }

  rename(oldPath: string, newPath: string): void {
    this.lastOpenFiles = this.lastOpenFiles.map((path) => {
      if (path === oldPath) return newPath;
      return path.startsWith(`${oldPath}/`) ? newPath + path.slice(oldPath.length) : path;
    });
  }

  remove(path: string): void {
    this.lastOpenFiles = this.lastOpenFiles.filter((other) => other !== path && !other.startsWith(`${path}/`));
  }
}
