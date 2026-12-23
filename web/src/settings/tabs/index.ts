import type * as I from '../../obsidian/internal';
import { AboutSettingTab } from './about';
import { AppearanceSettingTab } from './appearance';
import { CommunityPluginsSettingTab } from './community-plugins';
import { CorePluginsSettingTab } from './core-plugins';
import { EditorSettingTab } from './editor';
import { FileSettingTab } from './files';
import { HotkeysSettingTab } from './hotkeys';

/** Adds HakDoc's own tabs to the settings modal, in sidebar order. */
export function registerBuiltinSettingTabs(app: I.AppInternal): void {
  const tabs = [
    new EditorSettingTab(app),
    new FileSettingTab(app),
    new AppearanceSettingTab(app),
    new HotkeysSettingTab(app),
    new CorePluginsSettingTab(app),
    new CommunityPluginsSettingTab(app),
    new AboutSettingTab(app),
  ];
  for (const tab of tabs) app.setting.addSettingTab(tab);
}
