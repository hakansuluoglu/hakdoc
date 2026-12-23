// Getting a sidebar pane on screen.
import type * as O from 'obsidian';

function seededKey(app: O.App, type: string): string {
  return `hakdoc-pane-seeded-${(app as O.App & { appId?: string }).appId ?? ''}-${type}`;
}

/**
 * Gives the pane a tab once per device, without opening the drawer or taking the focus. A layout
 * saved before the pane's plugin existed has no tab for it, and the default layout is only used
 * for a vault without any layout. Once, so that a pane the user closed stays closed.
 */
export async function ensurePane(app: O.App, type: string, side: O.Side): Promise<void> {
  const key = seededKey(app, type);
  let seeded = false;
  try {
    seeded = localStorage.getItem(key) === '1';
    localStorage.setItem(key, '1');
  } catch {
    // Storage is unavailable (private mode): fall through and add the pane when it is missing.
  }
  if (seeded || app.workspace.getLeavesOfType(type).length > 0 || typeof app.workspace.ensureSideLeaf !== 'function') return;
  try {
    await app.workspace.ensureSideLeaf(type, side, { active: false, reveal: false });
  } catch (error) {
    console.error(error);
  }
}

/** Shows the pane: opens its drawer, selects its tab and gives it the focus. */
export async function revealPane(app: O.App, type: string, side: O.Side): Promise<O.WorkspaceLeaf | null> {
  try {
    return await app.workspace.ensureSideLeaf(type, side, { active: true, reveal: true });
  } catch (error) {
    console.error(error);
    return null;
  }
}

/**
 * Registers a sidebar pane for a core plugin: the view type, and a tab for it in the drawer on
 * `side` the first time the layout is ready with the plugin on. Switching the plugin off in the
 * settings removes its tabs, so the next switch-on seeds a tab again.
 */
export function registerPane(plugin: O.Plugin, type: string, side: O.Side, create: (leaf: O.WorkspaceLeaf) => unknown): void {
  const { app } = plugin;
  plugin.registerView(type, (leaf) => create(leaf) as O.View);
  plugin.register(() => {
    if (!(plugin as O.Plugin & { _userDisabled?: boolean })._userDisabled) return;
    try {
      localStorage.removeItem(seededKey(app, type));
    } catch {
      // Nothing to forget without storage.
    }
  });
  app.workspace.onLayoutReady(() => void ensurePane(app, type, side));
}
