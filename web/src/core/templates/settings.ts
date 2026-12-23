import { PluginSettingTab, TFolder } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { App, SettingDefinitionItem } from 'obsidian';
import type { TemplatesPlugin } from './index';
import { addFormatField, addPathField } from './setting-rows';
import { t } from './strings';
import { DEFAULT_DATE_FORMAT, DEFAULT_TIME_FORMAT } from './variables';

export class TemplatesSettingTab extends PluginSettingTab {
  declare plugin: TemplatesPlugin;
  icon = 'lucide-layout-template';

  constructor(app: App, plugin: TemplatesPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const plugin = this.plugin;
    const vault = asInternal(this.app).vault;
    return [
      {
        name: t('setting.folder'),
        desc: t('setting.folder.desc'),
        render: (setting) =>
          addPathField(this.app, setting, {
            kind: 'folder',
            placeholder: t('setting.folder.placeholder'),
            value: plugin.options.folder ?? '',
            onChange: (value) => plugin.setOption('folder', value.trim()),
            validate: (value) => {
              const raw = value.trim();
              if (raw === '') return null;
              const path = raw.replace(/^\/+|\/+$/g, '');
              if (path === '') return t('setting.folder.root');
              return vault.getAbstractFileByPathInsensitive(path) instanceof TFolder ? null : t('setting.folder.missing');
            },
          }),
      },
      {
        name: t('setting.dateFormat'),
        desc: t('setting.dateFormat.desc'),
        aliases: ['moment'],
        render: (setting) =>
          addFormatField(setting, {
            defaultFormat: DEFAULT_DATE_FORMAT,
            value: plugin.options.dateFormat ?? '',
            sampleLabel: t('setting.sample'),
            onChange: (value) => plugin.setOption('dateFormat', value),
          }),
      },
      {
        name: t('setting.timeFormat'),
        desc: t('setting.timeFormat.desc'),
        aliases: ['moment'],
        render: (setting) =>
          addFormatField(setting, {
            defaultFormat: DEFAULT_TIME_FORMAT,
            value: plugin.options.timeFormat ?? '',
            sampleLabel: t('setting.sample'),
            onChange: (value) => plugin.setOption('timeFormat', value),
          }),
      },
    ];
  }
}
