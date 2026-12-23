// The composition module: the one place that knows every owner's classes and hands them to `App`
// (design/seams.md §2.5). Nothing else imports across owner folders.
import { RenderContext } from './obsidian/bases/bases';
import { Keymap, Scope } from './obsidian/base/keymap';
import type * as I from './obsidian/internal';
import { EmbedRegistry } from './obsidian/markdown/embed-registry';
import { registerBuiltins as registerMarkdownBuiltins } from './obsidian/markdown/builtins';
import { MetadataCache } from './obsidian/metadata/metadata-cache';
import { MetadataTypeManager } from './obsidian/metadata/metadata-type-manager';
import { AppCli } from './obsidian/plugin/cli';
import { registerBuiltins as registerPluginBuiltins } from './obsidian/plugin/builtins';
import { CommandManager } from './obsidian/plugin/commands';
import { CustomCss } from './obsidian/plugin/custom-css';
import { HotkeyManager } from './obsidian/plugin/hotkeys';
import { InternalPluginManager } from './obsidian/plugin/internal-plugins';
import { PluginManager } from './obsidian/plugin/plugin-manager';
import { SecretStorage } from './obsidian/plugin/secret-storage';
import { registerBuiltins as registerUiBuiltins } from './obsidian/ui/builtins';
import { FileManager } from './obsidian/vault/file-manager';
import { HttpAdapter } from './obsidian/vault/http-adapter';
import { Vault } from './obsidian/vault/vault';
import { registerBuiltins as registerWorkspaceBuiltins } from './obsidian/workspace/builtins';
import { DragManager } from './obsidian/workspace/drag-manager';
import { MobileNavbar, MobileQuickActions, MobileTabSwitcher } from './obsidian/workspace/mobile';
import { StatusBar } from './obsidian/workspace/status-bar';
import { ViewRegistry } from './obsidian/workspace/view-registry';
import { Workspace } from './obsidian/workspace/workspace';
import { SettingModal } from './settings/setting-modal';
import { editorParts } from './compose-editor';

// Each class is checked against its seam type where it is written; the casts here only bridge the
// official constructor signatures of the typings, which differ from the ones `App` uses.
const constructors = {
  EmbedRegistry,
  ViewRegistry,
  Scope,
  Keymap,
  CommandManager,
  HotkeyManager,
  DragManager,
  CustomCss,
  RenderContext,
  SecretStorage,
  AppCli,
  HttpAdapter,
  Vault,
  EditorSuggestManager: editorParts.EditorSuggestManager,
  Workspace,
  FileManager,
  StatusBar,
  MetadataCache,
  MetadataTypeManager,
  FoldManager: editorParts.FoldManager,
  InternalPluginManager,
  PluginManager,
  SettingModal,
  MobileToolbar: editorParts.MobileToolbar,
  MobileNavbar,
  MobileTabSwitcher,
  MobileQuickActions,
} as unknown as I.AppConstructors;

const coreModules = import.meta.glob<{ default: I.InternalPluginDefinition }>('./core/*/index.ts', { eager: true });

export const appParts: I.AppParts = {
  constructors,
  builtins: {
    ui: registerUiBuiltins as I.BuiltinRegistrar,
    workspace: registerWorkspaceBuiltins as I.BuiltinRegistrar,
    markdown: registerMarkdownBuiltins as I.BuiltinRegistrar,
    editor: editorParts.registerBuiltins,
    plugin: registerPluginBuiltins as I.BuiltinRegistrar,
  },
  corePlugins: Object.values(coreModules)
    .map((module) => module.default)
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id)),
};

/** Runs before `boot()`: what must exist before any plugin script is evaluated. */
export function prepareHost(win: Window): void {
  editorParts.prepareHost(win);
}
