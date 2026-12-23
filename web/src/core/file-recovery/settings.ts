import { ConfirmationModal, PluginSettingTab } from '@obsidian';
import type { App, SettingDefinitionItem } from 'obsidian';
import { labelByName } from '../templates/setting-rows';
import { DEFAULT_INTERVAL_MINUTES, DEFAULT_KEEP_DAYS, type FileRecoveryPlugin } from './index';
import { t } from './strings';

export class FileRecoverySettingTab extends PluginSettingTab {
  declare plugin: FileRecoveryPlugin;
  icon = 'lucide-history';

  constructor(app: App, plugin: FileRecoveryPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const plugin = this.plugin;
    const numberRow = (name: string, desc: string, key: 'intervalMinutes' | 'keepDays', fallback: number): SettingDefinitionItem => ({
      name,
      desc,
      render: (setting) => {
        setting.addText((text) => {
          text.inputEl.type = 'number';
          text.inputEl.min = '1';
          text.inputEl.step = '1';
          text.inputEl.inputMode = 'numeric';
          labelByName(setting, text.inputEl);
          text.setPlaceholder(String(fallback));
          text.setValue(plugin.options[key] === undefined ? '' : String(plugin.options[key]));
          text.onChange((value) => {
            const number = Math.floor(Number(value));
            if (value.trim() !== '' && Number.isFinite(number) && number >= 1) plugin.setOption(key, number);
          });
        });
      },
    });
    return [
      numberRow(t('setting.interval'), t('setting.interval.desc'), 'intervalMinutes', DEFAULT_INTERVAL_MINUTES),
      numberRow(t('setting.keep'), t('setting.keep.desc'), 'keepDays', DEFAULT_KEEP_DAYS),
      {
        name: t('setting.view'),
        desc: t('setting.view.desc'),
        render: (setting) => {
          setting.addButton((button) => button.setButtonText(t('setting.view.button')).onClick(() => plugin.openSnapshots()));
        },
      },
      {
        name: t('setting.clear'),
        desc: t('setting.clear.desc'),
        render: (setting) => {
          setting.addButton((button) =>
            button
              .setButtonText(t('setting.clear.button'))
              .setWarning()
              .onClick(() => {
                const modal = new ConfirmationModal(this.app);
                modal.setTitle(t('clear.title'));
                modal.setContent(t('clear.message'));
                modal.addCancelButton(t('clear.cancel'));
                modal.addButton((confirm) => confirm.setButtonText(t('clear.confirm')).setWarning().onClick(() => void plugin.clearHistory()));
                modal.open();
              }),
          );
        },
      },
    ];
  }
}
