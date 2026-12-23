import type * as O from 'obsidian';
import type * as I from '../../obsidian/internal';
import { t } from '../strings';
import { BuiltinSettingTab } from './base';

type Item = O.SettingDefinition;

const toggle = (key: string, name: Parameters<typeof t>[0], desc: Parameters<typeof t>[0]): Item => ({
  name: t(name),
  desc: t(desc),
  control: { type: 'toggle', key },
});

/** The "Editor" tab: every control is bound to a key of the vault config (vault-format §1.2). */
export class EditorSettingTab extends BuiltinSettingTab {
  constructor(app: I.AppInternal) {
    super(app, 'editor', t('tab.editor'), 'lucide-pencil-line');
  }

  getSettingDefinitions(): O.SettingDefinitionItem[] {
    return [
      {
        type: 'group',
        heading: t('editor.group.behavior'),
        items: [
          {
            name: t('editor.defaultViewMode'),
            desc: t('editor.defaultViewMode.desc'),
            control: { type: 'dropdown', key: 'defaultViewMode', options: { source: t('editor.defaultViewMode.source'), preview: t('editor.defaultViewMode.preview') } },
          },
          {
            name: t('editor.livePreview'),
            desc: t('editor.livePreview.desc'),
            control: { type: 'dropdown', key: 'livePreview', options: { on: t('editor.livePreview.on'), off: t('editor.livePreview.off') } },
          },
          toggle('focusNewTab', 'editor.focusNewTab', 'editor.focusNewTab.desc'),
        ],
      },
      {
        type: 'group',
        heading: t('editor.group.display'),
        items: [
          toggle('readableLineLength', 'editor.readableLineLength', 'editor.readableLineLength.desc'),
          toggle('strictLineBreaks', 'editor.strictLineBreaks', 'editor.strictLineBreaks.desc'),
          {
            name: t('editor.propertiesInDocument'),
            desc: t('editor.propertiesInDocument.desc'),
            control: {
              type: 'dropdown',
              key: 'propertiesInDocument',
              options: {
                visible: t('editor.propertiesInDocument.visible'),
                hidden: t('editor.propertiesInDocument.hidden'),
                source: t('editor.propertiesInDocument.source'),
              },
            },
          },
          toggle('showInlineTitle', 'editor.showInlineTitle', 'editor.showInlineTitle.desc'),
          toggle('foldHeading', 'editor.foldHeading', 'editor.foldHeading.desc'),
          toggle('foldIndent', 'editor.foldIndent', 'editor.foldIndent.desc'),
          toggle('showLineNumber', 'editor.showLineNumber', 'editor.showLineNumber.desc'),
          toggle('showIndentGuide', 'editor.showIndentGuide', 'editor.showIndentGuide.desc'),
          toggle('rightToLeft', 'editor.rightToLeft', 'editor.rightToLeft.desc'),
        ],
      },
      {
        type: 'group',
        heading: t('editor.group.editing'),
        items: [
          toggle('spellcheck', 'editor.spellcheck', 'editor.spellcheck.desc'),
          toggle('autoPairBrackets', 'editor.autoPairBrackets', 'editor.autoPairBrackets.desc'),
          toggle('autoPairMarkdown', 'editor.autoPairMarkdown', 'editor.autoPairMarkdown.desc'),
          toggle('smartIndentList', 'editor.smartIndentList', 'editor.smartIndentList.desc'),
          toggle('useTab', 'editor.useTab', 'editor.useTab.desc'),
          {
            name: t('editor.tabSize'),
            desc: t('editor.tabSize.desc'),
            control: { type: 'slider', key: 'tabSize', min: 2, max: 8, step: 1 },
          },
        ],
      },
      {
        type: 'group',
        heading: t('editor.group.advanced'),
        items: [toggle('autoConvertHtml', 'editor.autoConvertHtml', 'editor.autoConvertHtml.desc'), toggle('vimMode', 'editor.vimMode', 'editor.vimMode.desc')],
      },
    ];
  }

  // `livePreview` is a boolean in the config and a two-way choice on screen.
  getControlValue(key: string): unknown {
    const value = super.getControlValue(key);
    if (key === 'livePreview') return value ? 'on' : 'off';
    return value;
  }

  setControlValue(key: string, value: unknown): void | Promise<void> {
    return super.setControlValue(key, key === 'livePreview' ? value === 'on' : value);
  }
}
