import type { App, PluginManifest, SettingDefinitionItem } from 'obsidian';
import { Plugin, PluginSettingTab } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { QuickSwitcherModal, type SwitcherOptions } from './modal';
import { t } from './strings';

type OptionKey = keyof SwitcherOptions;

const DEFAULTS: Required<SwitcherOptions> = { showExistingOnly: false, showAttachments: true, showAllFileTypes: false };

export class SwitcherPlugin extends Plugin {
  /** The parsed `switcher.json`; the manager assigns it before `onload`. */
  declare options: SwitcherOptions;

  async onload(): Promise<void> {
    this.addCommand({
      id: 'open',
      name: t('commandOpen'),
      icon: 'lucide-navigation',
      hotkeys: [{ modifiers: ['Mod'], key: 'o' }],
      callback: () => this.open(),
    });
    this.addRibbonIcon('lucide-navigation', t('commandOpen'), () => this.open());
    this.addSettingTab(new SwitcherSettingTab(this.app, this));
  }

  /**
   * Synchronous on purpose: the modal must take the focus inside the tap that asked for it, or a
   * phone does not raise its keyboard.
   */
  open(): void {
    new QuickSwitcherModal(this.app, { ...DEFAULTS, ...(this.options ?? {}) }).open();
  }
}

class SwitcherSettingTab extends PluginSettingTab {
  declare plugin: SwitcherPlugin;

  constructor(app: App, plugin: SwitcherPlugin) {
    super(app, plugin);
    this.icon = 'lucide-navigation';
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      { name: t('settingExistingOnly'), desc: t('settingExistingOnlyDesc'), control: { type: 'toggle', key: 'showExistingOnly', defaultValue: DEFAULTS.showExistingOnly } },
      { name: t('settingAttachments'), desc: t('settingAttachmentsDesc'), control: { type: 'toggle', key: 'showAttachments', defaultValue: DEFAULTS.showAttachments } },
      { name: t('settingAllTypes'), desc: t('settingAllTypesDesc'), control: { type: 'toggle', key: 'showAllFileTypes', defaultValue: DEFAULTS.showAllFileTypes } },
    ];
  }

  getControlValue(key: string): unknown {
    return (this.plugin.options ?? {})[key as OptionKey] ?? DEFAULTS[key as OptionKey];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    this.plugin.options = { ...(this.plugin.options ?? {}), [key]: value === true };
    await this.plugin.saveData(this.plugin.options);
  }
}

const definition: InternalPluginDefinition = {
  id: 'switcher',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app: App, manifest: PluginManifest) => new SwitcherPlugin(app, manifest),
};

export default definition;
