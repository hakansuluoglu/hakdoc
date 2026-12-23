import { PluginSettingTab, TFile } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { App, SettingDefinitionItem } from 'obsidian';
import { addPathField } from '../templates/setting-rows';
import { templatePath } from '../templates/variables';
import type { NoteComposerPlugin } from './index';
import { t } from './strings';

export class NoteComposerSettingTab extends PluginSettingTab {
  declare plugin: NoteComposerPlugin;
  icon = 'lucide-git-merge';

  constructor(app: App, plugin: NoteComposerPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const plugin = this.plugin;
    const vault = asInternal(this.app).vault;
    return [
      {
        name: t('setting.replacement'),
        desc: t('setting.replacement.desc'),
        control: {
          type: 'dropdown',
          key: 'replacementText',
          defaultValue: 'link',
          options: { link: t('setting.replacement.link'), embed: t('setting.replacement.embed'), none: t('setting.replacement.none') },
        },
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
        name: t('setting.confirm'),
        desc: t('setting.confirm.desc'),
        control: { type: 'toggle', key: 'askBeforeMerging', defaultValue: true },
      },
    ];
  }

  getControlValue(key: string): unknown {
    return (this.plugin.options as Record<string, unknown>)[key];
  }

  setControlValue(key: string, value: unknown): void {
    this.plugin.setOption(key as 'replacementText' | 'askBeforeMerging', value as never);
  }
}
