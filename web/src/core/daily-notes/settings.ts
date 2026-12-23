import { moment, PluginSettingTab, TFile, TFolder } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { App, SettingDefinitionItem } from 'obsidian';
import { addFormatField, addPathField } from '../templates/setting-rows';
import { templatePath } from '../templates/variables';
import { DEFAULT_FORMAT, folderOf, formatOf, noteName } from './dates';
import type { DailyNotesPlugin } from './index';
import { t } from './strings';

export class DailyNotesSettingTab extends PluginSettingTab {
  declare plugin: DailyNotesPlugin;
  icon = 'lucide-calendar-days';

  constructor(app: App, plugin: DailyNotesPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const plugin = this.plugin;
    const vault = asInternal(this.app).vault;
    return [
      {
        name: t('setting.format'),
        desc: t('setting.format.desc'),
        aliases: ['moment', 'name'],
        render: (setting) =>
          addFormatField(setting, {
            defaultFormat: DEFAULT_FORMAT,
            value: plugin.options.format ?? '',
            sampleLabel: t('setting.format.sample'),
            onChange: (value) => plugin.setOption('format', value),
            validate: (value) => {
              const name = noteName(moment(), formatOf(value));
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
        aliases: ['folder'],
        render: (setting) =>
          addPathField(this.app, setting, {
            kind: 'folder',
            placeholder: t('setting.folder.placeholder'),
            value: plugin.options.folder ?? '',
            onChange: (value) => plugin.setOption('folder', value.trim()),
            validate: (value) => {
              const path = folderOf(value);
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
      {
        name: t('setting.autorun'),
        desc: t('setting.autorun.desc'),
        control: { type: 'toggle', key: 'autorun' },
      },
    ];
  }

  // "Open on startup" lives in the vault's `openBehavior`, where app start-up reads it.
  getControlValue(key: string): unknown {
    if (key === 'autorun') return asInternal(this.app).vault.getConfig('openBehavior') === 'daily';
    return (this.plugin.options as Record<string, unknown>)[key];
  }

  setControlValue(key: string, value: unknown): void {
    if (key !== 'autorun') return;
    const vault = asInternal(this.app).vault;
    if (value) vault.setConfig('openBehavior', 'daily');
    else if (vault.getConfig('openBehavior') === 'daily') vault.setConfig('openBehavior', '');
  }
}
