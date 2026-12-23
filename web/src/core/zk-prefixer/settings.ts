import { moment, PluginSettingTab, TFile, TFolder } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { App, SettingDefinitionItem } from 'obsidian';
import { addFormatField, addPathField } from '../templates/setting-rows';
import { templatePath } from '../templates/variables';
import type { UniqueNotePlugin } from './index';
import { DEFAULT_FORMAT } from './naming';
import { t } from './strings';

export class UniqueNoteSettingTab extends PluginSettingTab {
  declare plugin: UniqueNotePlugin;
  icon = 'lucide-file-plus-2';

  constructor(app: App, plugin: UniqueNotePlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const plugin = this.plugin;
    const vault = asInternal(this.app).vault;
    return [
      {
        name: t('setting.format'),
        desc: t('setting.format.desc'),
        aliases: ['moment', 'zettelkasten', 'name'],
        render: (setting) =>
          addFormatField(setting, {
            defaultFormat: DEFAULT_FORMAT,
            value: plugin.options.format ?? '',
            sampleLabel: t('setting.format.sample'),
            onChange: (value) => plugin.setOption('format', value),
            validate: (value) => {
              const name = moment().format(value.trim() === '' ? DEFAULT_FORMAT : value).trim();
              try {
                if (name === '' || name.split('/').some((part) => part.trim() === '')) return t('setting.format.invalid');
                vault.checkPath(`${name}.md`);
                return null;
              } catch {
                return t('setting.format.invalid');
              }
            },
          }),
      },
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
              const path = value.trim().replace(/^\/+|\/+$/g, '');
              return path === '' || vault.getAbstractFileByPathInsensitive(path) instanceof TFolder ? null : t('setting.folder.missing');
            },
          }),
      },
      {
        name: t('setting.template'),
        desc: t('setting.template.desc'),
        render: (setting) =>
          addPathField(this.app, setting, {
            kind: 'file',
            extensions: ['md'],
            placeholder: t('setting.template.placeholder'),
            value: plugin.options.template ?? '',
            onChange: (value) => plugin.setOption('template', value.trim()),
            validate: (value) => {
              const path = templatePath(value);
              return path === '' || vault.getAbstractFileByPathInsensitive(path) instanceof TFile ? null : t('setting.template.missing');
            },
          }),
      },
    ];
  }
}
