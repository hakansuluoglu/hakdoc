// The composition module: the one place that knows every owner's classes and hands them to `App`
// (design/seams.md §2.5).
//
// PLACEHOLDER. On this branch only plugin/ and base/ are implemented, so the other owners' slots
// hold stand-ins that fail with a clear message; the lead replaces this file when the branches
// meet. What the real one must do, besides filling every slot from the table in seams §2.5:
//   - `registerPluginModules(<the editor owner's map of @codemirror/* and @lezer/* modules>)`
//     from './obsidian/plugin/module-registry', before `boot()` runs;
//   - `corePlugins` from `import.meta.glob('./core/*/index.ts', { eager: true })`, sorted by id;
//   - `builtins.plugin` is `registerBuiltins` from './obsidian/plugin/builtins' (already wired here).
import { RenderContext } from './obsidian/bases/bases';
import { Keymap, Scope } from './obsidian/base/keymap';
import type * as I from './obsidian/internal';
import { AppCli } from './obsidian/plugin/cli';
import { registerBuiltins } from './obsidian/plugin/builtins';
import { CommandManager } from './obsidian/plugin/commands';
import { CustomCss } from './obsidian/plugin/custom-css';
import { HotkeyManager } from './obsidian/plugin/hotkeys';
import { InternalPluginManager } from './obsidian/plugin/internal-plugins';
import { PluginManager } from './obsidian/plugin/plugin-manager';
import { SecretStorage } from './obsidian/plugin/secret-storage';
import { SettingModal } from './settings/setting-modal';

/** Stands in for a class another owner delivers; constructing it says which one is missing. */
function notComposed<T>(name: string): T {
  return class {
    constructor() {
      throw new Error(`This build has no ${name} yet: web/src/compose.ts is still the placeholder of the plugin-host branch.`);
    }
  } as unknown as T;
}

const constructors: I.AppConstructors = {
  EmbedRegistry: notComposed('EmbedRegistry (markdown/)'),
  ViewRegistry: notComposed('ViewRegistry (workspace/)'),
  Scope: Scope as unknown as I.ScopeConstructor,
  Keymap: Keymap as unknown as I.KeymapConstructor,
  CommandManager,
  HotkeyManager,
  DragManager: notComposed('DragManager (workspace/)'),
  CustomCss,
  RenderContext,
  SecretStorage,
  AppCli,
  HttpAdapter: notComposed('HttpAdapter (vault/)'),
  Vault: notComposed('Vault (vault/)'),
  EditorSuggestManager: notComposed('EditorSuggestManager (editor/)'),
  Workspace: notComposed('Workspace (workspace/)'),
  FileManager: notComposed('FileManager (vault/)'),
  StatusBar: notComposed('StatusBar (workspace/)'),
  MetadataCache: notComposed('MetadataCache (metadata/)'),
  MetadataTypeManager: notComposed('MetadataTypeManager (metadata/)'),
  FoldManager: notComposed('FoldManager (editor/)'),
  InternalPluginManager,
  PluginManager,
  SettingModal,
  MobileToolbar: notComposed('MobileToolbar (editor/)'),
  MobileNavbar: notComposed('MobileNavbar (workspace/)'),
  MobileTabSwitcher: notComposed('MobileTabSwitcher (workspace/)'),
  MobileQuickActions: notComposed('MobileQuickActions (workspace/)'),
};

export const appParts: I.AppParts = {
  constructors,
  builtins: { plugin: registerBuiltins },
  corePlugins: [],
};
