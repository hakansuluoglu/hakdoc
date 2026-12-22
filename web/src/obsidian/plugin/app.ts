// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class App implements O.App {
  keymap!: O.Keymap;
  scope!: O.Scope;
  workspace!: O.Workspace;
  vault!: O.Vault;
  metadataCache!: O.MetadataCache;
  fileManager!: O.FileManager;
  lastEvent!: O.UserEvent | null;
  renderContext!: O.RenderContext;
  secretStorage!: O.SecretStorage;
  isDarkMode(): boolean {
    throw notImplemented('App.isDarkMode');
  }
  loadLocalStorage(key: string): any | null {
    throw notImplemented('App.loadLocalStorage');
  }
  saveLocalStorage(key: string, data: unknown | null): void {
    throw notImplemented('App.saveLocalStorage');
  }
}
