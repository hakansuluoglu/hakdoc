// "Back" belongs to the app: the browser's Back button, the back swipe of a phone and the back
// gesture of a trackpad close the topmost overlay, then a drawer, then step back in the note
// history of the current tab. Only when there is nothing left to go back to does the browser get
// its turn (and leaves the app, as on any page).
//
// How: the page keeps one extra history entry (the "guard") in front of its own. Going back lands
// on the page's own entry and fires `popstate`; the app does its step and moves forward onto the
// guard again. No entry is ever added in response to a back navigation, and the guard itself is
// only added from a user gesture: browsers skip entries that a page pushed on its own.
import type { AppInternal } from '../obsidian/internal';
import { anyPhase } from '../obsidian/internal';
import { topOverlay } from '../obsidian/ui/overlay-stack';

const KEY = 'hakdoc';
type Marker = 'base' | 'guard';

function marker(state: unknown): Marker | null {
  const value = state && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : null;
  return value === 'base' || value === 'guard' ? value : null;
}

interface Drawer {
  collapsed: boolean;
  isDocked(): boolean;
  collapse(): void;
}

interface HistoryLeaf {
  getRoot(): unknown;
  history?: { canGoBack(): boolean; back(): Promise<void> };
}

/**
 * One step back inside the app. Returns whether there was something to do: an overlay closed, the
 * tab switcher closed, a drawer that lay over the note closed, or the current tab went back.
 */
export function goBackInApp(app: AppInternal): boolean {
  const overlay = topOverlay();
  if (overlay) {
    overlay.onHistoryBack();
    return true;
  }
  const switcher = app.mobileTabSwitcher as unknown as { isOpen?: boolean; close?: () => void } | undefined;
  if (switcher?.isOpen && typeof switcher.close === 'function') {
    switcher.close();
    return true;
  }
  const workspace = app.workspace ? anyPhase(app.workspace) : null;
  if (!workspace) return false;
  for (const drawer of [workspace.leftSplit, workspace.rightSplit] as unknown as Array<Drawer | null>) {
    if (drawer && typeof drawer.isDocked === 'function' && !drawer.collapsed && !drawer.isDocked()) {
      drawer.collapse();
      return true;
    }
  }
  if (!workspace.rootSplit) return false;
  const active = app.workspace.activeLeaf as unknown as HistoryLeaf | null;
  const leaf = active && active.getRoot() === workspace.rootSplit ? active : (app.workspace.getMostRecentLeaf() as unknown as HistoryLeaf | null);
  if (leaf?.history?.canGoBack()) {
    void leaf.history.back().catch((error: unknown) => console.error(error));
    return true;
  }
  return false;
}

/**
 * Routes history "back" to `goBack`. Returns the function that stops it (the guard entry, if one
 * exists, stays; it is harmless).
 */
export function installHistoryBack(win: Window, goBack: () => boolean): () => void {
  const history = win.history;

  /** Puts the guard in front of the current entry, if it is not there yet. Needs a user gesture. */
  const arm = (): void => {
    if (marker(history.state) === 'guard') return;
    const activation = (win.navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (activation && !activation.isActive) return;
    try {
      const current = history.state && typeof history.state === 'object' ? history.state : {};
      if (marker(history.state) !== 'base') history.replaceState({ ...current, [KEY]: 'base' }, '');
      history.pushState({ [KEY]: 'guard' }, '');
    } catch {
      // History is not writable (sandboxed frame): "back" then simply leaves, as before.
    }
  };

  const onPopState = (evt: PopStateEvent): void => {
    // Arriving on the guard again (our own step forward) needs nothing.
    if (marker(evt.state) !== 'base') return;
    let handled = false;
    try {
      handled = goBack();
    } catch (error) {
      console.error(error);
    }
    // Something was dismissed: stay in the app, with the guard in front again. Nothing to go back
    // to: the user wants out, and the entry before ours is where the browser goes.
    if (handled) history.forward();
    else history.back();
  };

  const gestures = ['pointerup', 'mousedown', 'keydown', 'click'] as const;
  for (const name of gestures) win.addEventListener(name, arm, { capture: true, passive: true });
  win.addEventListener('popstate', onPopState);
  return () => {
    for (const name of gestures) win.removeEventListener(name, arm, { capture: true });
    win.removeEventListener('popstate', onPopState);
  };
}
