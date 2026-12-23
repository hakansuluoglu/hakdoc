// The editor owner's parts of the composition.
import { registerBuiltins } from './obsidian/editor/builtins';
import { codemirrorModules } from './obsidian/editor/cm-modules';
import { installCodeMirrorGlobal } from './obsidian/editor/cm5-global';
import { EditorSuggestManager } from './obsidian/editor/editor-suggest-manager';
import { FoldManager } from './obsidian/editor/fold-manager';
import { MobileToolbar } from './obsidian/editor/mobile-toolbar';
import type * as I from './obsidian/internal';
import { registerPluginModules } from './obsidian/plugin/module-registry';

export const editorParts = {
  EditorSuggestManager: EditorSuggestManager as unknown as I.AppConstructors['EditorSuggestManager'],
  FoldManager: FoldManager as unknown as I.AppConstructors['FoldManager'],
  MobileToolbar: MobileToolbar as unknown as I.AppConstructors['MobileToolbar'],
  registerBuiltins: registerBuiltins as I.BuiltinRegistrar | undefined,
  /** What must exist before any plugin script is evaluated (editor.md §1.4, plugin-loader §3.3). */
  prepareHost(win: Window): void {
    installCodeMirrorGlobal(win as Window & typeof globalThis);
    registerPluginModules(codemirrorModules);
  },
};
