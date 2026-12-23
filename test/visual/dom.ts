// Small wrappers over the real global DOM helpers (`createEl` and friends, installed in setup.ts)
// so the builders read as trees. Every icon goes through `icon()` so unknown ids are recorded.
import { getIcon, setIcon } from '../../web/src/obsidian/icons/icons';

export type Attrs = Record<string, string | number | boolean | null>;
export type Part = string | Node;

/** Icon ids that resolved to nothing; exposed as `window.galleryMissingIcons`. */
export const missingIcons = new Set<string>();

/** Work that needs layout (positions that the app measures), run once fonts are in. */
export const afterLayout: Array<() => void> = [];

export function el<K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, cls = '', text?: string, attr?: Attrs): HTMLElementTagNameMap[K] {
  return parent.createEl(tag, { cls: cls === '' ? undefined : cls, text, attr });
}

export function div(parent: Node, cls = '', text?: string, attr?: Attrs): HTMLDivElement {
  return el(parent, 'div', cls, text, attr);
}

export function span(parent: Node, cls = '', text?: string, attr?: Attrs): HTMLSpanElement {
  return el(parent, 'span', cls, text, attr);
}

/** Appends text and nodes in order. */
export function add<T extends Node>(parent: T, ...parts: Part[]): T {
  for (const part of parts) parent.appendChild(typeof part === 'string' ? document.createTextNode(part) : part);
  return parent;
}

/** Detached element with inline content, for use as a `Part`. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parts: Part[] = [], attr?: Attrs): HTMLElementTagNameMap[K] {
  const node = createEl(tag, { cls: cls === '' ? undefined : cls, attr });
  add(node, ...parts);
  return node;
}

/**
 * Adds the icon as the last child. `setIcon` replaces a first child, so it is used only on an
 * empty parent; next to existing children the icon from `getIcon` is appended.
 */
export function icon<T extends HTMLElement>(parent: T, id: string): T {
  const before = parent.childNodes.length;
  if (before === 0) {
    setIcon(parent, id);
  } else {
    const svg = getIcon(id);
    if (svg) parent.appendChild(svg);
  }
  if (parent.childNodes.length === before) missingIcons.add(id);
  return parent;
}

/** `<tag>.clickable-icon` with one icon: the shared icon button of dom-and-css §6. */
export function iconButton<K extends 'div' | 'span' | 'button'>(parent: Node, tag: K, cls: string, iconId: string, label?: string, attr?: Attrs): HTMLElementTagNameMap[K] {
  const all: Attrs = { ...(label === undefined ? {} : { 'aria-label': label }), ...attr };
  return icon(el(parent, tag, `clickable-icon${cls === '' ? '' : ` ${cls}`}`, undefined, all), iconId);
}

export function hide<T extends HTMLElement>(node: T): T {
  node.style.display = 'none';
  return node;
}

export function resizeHandle(parent: Node, attr?: Attrs): HTMLHRElement {
  return el(parent, 'hr', 'workspace-leaf-resize-handle tappable', undefined, attr);
}

/** `.collapse-icon` fold arrow (dom-and-css §6); `extra` adds the role classes of the host tree. */
export function collapseIcon<K extends 'div' | 'span'>(parent: Node, tag: K, extra: string, collapsed = false): HTMLElementTagNameMap[K] {
  return icon(el(parent, tag, `${extra} collapse-icon${collapsed ? ' is-collapsed' : ''}`.trim()), 'right-triangle');
}

/** Position of `target` inside `origin`'s scrolled content, as the app would measure it. */
export function offsetIn(target: Element | Range, origin: HTMLElement): { left: number; top: number; width: number; height: number } {
  const a = target.getBoundingClientRect();
  const b = origin.getBoundingClientRect();
  return { left: a.left - b.left + origin.scrollLeft, top: a.top - b.top + origin.scrollTop, width: a.width, height: a.height };
}
