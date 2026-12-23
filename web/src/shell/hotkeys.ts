// Shortcuts a browser keeps for itself in a tab. The reference shortcuts for tabs and new notes
// (Mod+T, Mod+W, Mod+N, Mod+1..9, Mod+Shift+T, Ctrl+Tab) never reach a page in a browser tab: the
// browser opens, closes and switches its own tabs. In an installed app window there are no browser
// tabs and most of them arrive (see design/manual-checklist.md for the ones that do not).
//
// Every such command therefore gets a second default shortcut that no browser reserves:
// Ctrl+Alt (Control+Option on a Mac) with the same key. In a tab the reachable one is listed
// first, so menus, tooltips and the command palette show the shortcut that works where the user is.
import type * as O from 'obsidian';
import type { AppInternal } from '../obsidian/internal';

type Hotkey = O.Hotkey;

const alt = (key: string, ...extra: O.Modifier[]): Hotkey => ({ modifiers: ['Ctrl', 'Alt', ...extra], key });

/** Command id -> the shortcut that also works in a browser tab. */
export const TAB_SAFE_HOTKEYS: Record<string, Hotkey> = {
  'workspace:new-tab': alt('T'),
  'workspace:close': alt('W'),
  'workspace:undo-close-pane': alt('T', 'Shift'),
  // Not the arrow keys: Ctrl+Alt+Arrow is "go back / forward" where Mod is Ctrl.
  'workspace:next-tab': alt('PageDown'),
  'workspace:previous-tab': alt('PageUp'),
  'workspace:goto-last-tab': alt('9'),
  'file-explorer:new-file': alt('N'),
  ...Object.fromEntries(Array.from({ length: 8 }, (_unused, index) => [`workspace:goto-tab-${index + 1}`, alt(String(index + 1))])),
};

function same(a: Hotkey, b: Hotkey): boolean {
  return a.key.toLowerCase() === b.key.toLowerCase() && [...a.modifiers].sort().join() === [...b.modifiers].sort().join();
}

/**
 * Gives each command of `TAB_SAFE_HOTKEYS` that exists its second default shortcut, ordered for
 * the display mode. Safe to call again (after plugins registered more commands, or when the display
 * mode changed): it only reorders what it added before.
 */
export function applyTabSafeHotkeys(app: AppInternal, standalone: boolean): void {
  const manager = app.hotkeyManager;
  for (const [id, extra] of Object.entries(TAB_SAFE_HOTKEYS)) {
    if (!app.commands.findCommand(id)) continue;
    const reference = (manager.getDefaultHotkeys(id) ?? []).filter((hotkey) => !same(hotkey, extra));
    // A command without any default shortcut keeps none: the owner decided it has no shortcut.
    if (reference.length === 0) continue;
    manager.addDefaultHotkeys(id, standalone ? [...reference, extra] : [extra, ...reference]);
  }
}
