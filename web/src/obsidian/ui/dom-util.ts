// Small DOM helpers shared by the overlays and components of ui/.
import type * as O from 'obsidian';
import type { KeymapInternal } from '../internal';
import { Platform } from '../base/platform';

/** Adds every class of a space-separated list; a raw `classList.add('a b')` would throw. */
export function addClassList(el: Element, classes: string): void {
  for (const cls of classes.split(/\s+/)) if (cls) el.classList.add(cls);
}

/** Replaces the content of `el` with a string (as text) or a fragment (as is). */
export function setContent(el: HTMLElement, content: string | DocumentFragment | null | undefined): void {
  el.empty();
  if (content === null || content === undefined) return;
  if (typeof content === 'string') el.appendText(content);
  else el.appendChild(content);
}

/** The phone profile is re-evaluated when the viewport changes, so this is read at show time. */
export function isPhone(): boolean {
  return Platform.isMobile && Platform.isPhone;
}

/** The document new overlays attach to. */
export function overlayDocument(): Document {
  return typeof activeDocument !== 'undefined' && activeDocument ? activeDocument : document;
}

/** The keymap of the given app, or of the global `app` for the classes that are not handed one (`Menu`). */
export function keymapOf(app?: O.App | null): KeymapInternal | null {
  const source = app ?? (globalThis as { app?: O.App }).app;
  const keymap = (source as { keymap?: KeymapInternal } | undefined)?.keymap;
  return keymap && typeof keymap.pushScope === 'function' ? keymap : null;
}

/** Makes a non-button element act as a button for keyboard users: focusable, Enter and Space click it. */
export function makeButtonLike(el: HTMLElement): void {
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
  if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
  el.addEventListener('keydown', (evt) => {
    if (evt.target !== el || evt.isComposing) return;
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      el.click();
    }
  });
}

/** Whether the user asked the system for reduced motion. */
export function prefersReducedMotion(win: Window = window): boolean {
  return typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
