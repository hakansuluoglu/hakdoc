import type * as I from '../../obsidian/internal';
import type { InternalPluginManager } from '../../obsidian/plugin/internal-plugins';
import { Setting } from '../../obsidian/ui/setting';
import { t } from '../strings';
import { BuiltinSettingTab } from './base';

/** The "Core plugins" tab: one switch per built-in feature. */
export class CorePluginsSettingTab extends BuiltinSettingTab {
  constructor(app: I.AppInternal) {
    super(app, 'plugins', t('tab.plugins'), 'lucide-blocks');
  }

  display(): void {
    const { app, containerEl } = this;
    const manager = app.internalPlugins as InternalPluginManager;
    containerEl.empty();
    containerEl.createDiv({ cls: 'setting-item-description', text: t('core.desc') });
    const wrappers = Object.values(manager.plugins).sort((a, b) => a.instance.name.localeCompare(b.instance.name));
    if (wrappers.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description', text: t('core.empty') });
      return;
    }
    for (const wrapper of wrappers) {
      const { id, name, description } = wrapper.instance;
      const setting = new Setting(containerEl).setName(name).setDesc(description ?? '');
      const hasOptions = wrapper.enabled && app.setting.pluginTabs.some((tab) => (tab as { id?: string }).id === id);
      if (hasOptions) {
        setting.addExtraButton((button) =>
          button
            .setIcon('lucide-settings')
            .setTooltip(t('core.options', { name }))
            .onClick(() => void app.setting.openTabById(id)),
        );
      }
      setting.addToggle((control) =>
        control.setValue(wrapper.enabled).onChange(async (value) => {
          await manager.setPluginEnabled(id, value);
          this.display();
        }),
      );
    }
  }
}
