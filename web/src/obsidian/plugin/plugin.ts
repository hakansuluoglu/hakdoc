// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import type { Extension } from '@codemirror/state';
import { Component } from '../base/component';
import { notImplemented } from '../not-implemented';

export abstract class Plugin extends Component implements O.Plugin {
  app!: O.App;
  manifest!: O.PluginManifest;
  settings?: unknown;
  constructor(app: O.App, manifest: O.PluginManifest) {
    super();
  }
  onload(): Promise<void> | void {
    throw notImplemented('Plugin.onload');
  }
  addRibbonIcon(icon: O.IconName, title: string, callback: (evt: MouseEvent) => any): HTMLElement {
    throw notImplemented('Plugin.addRibbonIcon');
  }
  addStatusBarItem(): HTMLElement {
    throw notImplemented('Plugin.addStatusBarItem');
  }
  addCommand(command: O.Command): O.Command {
    throw notImplemented('Plugin.addCommand');
  }
  removeCommand(commandId: string): void {
    throw notImplemented('Plugin.removeCommand');
  }
  addSettingTab(settingTab: O.PluginSettingTab): void {
    throw notImplemented('Plugin.addSettingTab');
  }
  registerView(type: string, viewCreator: O.ViewCreator): void {
    throw notImplemented('Plugin.registerView');
  }
  registerHoverLinkSource(id: string, info: O.HoverLinkSource): void {
    throw notImplemented('Plugin.registerHoverLinkSource');
  }
  registerExtensions(extensions: string[], viewType: string): void {
    throw notImplemented('Plugin.registerExtensions');
  }
  registerPropertyType(name: string, type: string): void {
    throw notImplemented('Plugin.registerPropertyType');
  }
  registerMarkdownPostProcessor(postProcessor: O.MarkdownPostProcessor, sortOrder?: number): O.MarkdownPostProcessor {
    throw notImplemented('Plugin.registerMarkdownPostProcessor');
  }
  registerMarkdownCodeBlockProcessor(language: string, handler: (source: string, el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => Promise<any> | void, sortOrder?: number): O.MarkdownPostProcessor {
    throw notImplemented('Plugin.registerMarkdownCodeBlockProcessor');
  }
  registerBasesView(viewId: string, registration: O.BasesViewRegistration): boolean {
    throw notImplemented('Plugin.registerBasesView');
  }
  registerEditorExtension(extension: Extension): void {
    throw notImplemented('Plugin.registerEditorExtension');
  }
  registerObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void {
    throw notImplemented('Plugin.registerObsidianProtocolHandler');
  }
  registerEditorSuggest(editorSuggest: O.EditorSuggest<any>): void {
    throw notImplemented('Plugin.registerEditorSuggest');
  }
  registerCliHandler(command: string, description: string, flags: O.CliFlags | null, handler: O.CliHandler): void {
    throw notImplemented('Plugin.registerCliHandler');
  }
  loadData(): Promise<any> {
    throw notImplemented('Plugin.loadData');
  }
  saveData(data: any): Promise<void> {
    throw notImplemented('Plugin.saveData');
  }
  onUserEnable(): void {
    throw notImplemented('Plugin.onUserEnable');
  }
  onExternalSettingsChange?(): any;
}
