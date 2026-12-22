// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export abstract class SettingTab implements O.SettingTab {
  icon!: O.IconName;
  app!: O.App;
  containerEl!: HTMLElement;
  settingItems!: O.SettingDefinitionItem[];
  getSettingDefinitions(): O.SettingDefinitionItem[] {
    throw notImplemented('SettingTab.getSettingDefinitions');
  }
  update(): void {
    throw notImplemented('SettingTab.update');
  }
  getControlValue(key: string): unknown {
    throw notImplemented('SettingTab.getControlValue');
  }
  setControlValue(key: string, value: unknown): void | Promise<void> {
    throw notImplemented('SettingTab.setControlValue');
  }
  refreshDomState(): void {
    throw notImplemented('SettingTab.refreshDomState');
  }
  display(): void {
    throw notImplemented('SettingTab.display');
  }
  hide(): void {
    throw notImplemented('SettingTab.hide');
  }
}

export abstract class PluginSettingTab extends SettingTab implements O.PluginSettingTab {
  constructor(app: O.App, plugin: O.Plugin) {
    super();
  }
  getSettingDefinitions(): O.SettingDefinitionItem[] {
    throw notImplemented('PluginSettingTab.getSettingDefinitions');
  }
  getControlValue(key: string): unknown {
    throw notImplemented('PluginSettingTab.getControlValue');
  }
  setControlValue(key: string, value: unknown): void | Promise<void> {
    throw notImplemented('PluginSettingTab.setControlValue');
  }
}

export abstract class SettingPage implements O.SettingPage {
  rootEl!: HTMLElement;
  titlebarEl!: HTMLElement;
  containerEl!: HTMLElement;
  title!: string;
  constructor() {}
  abstract display(): void;
  hide(): void {
    throw notImplemented('SettingPage.hide');
  }
}
