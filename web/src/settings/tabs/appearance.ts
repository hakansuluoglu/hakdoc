import type * as I from '../../obsidian/internal';
import { Setting } from '../../obsidian/ui/setting';
import { openThemeBrowser } from '../browser/theme-browser';
import { t } from '../strings';
import { BuiltinSettingTab, debounced } from './base';

const DEFAULT_FONT_SIZE = 16;

/** The "Appearance" tab: colour scheme, accent, community theme, fonts, interface switches, CSS snippets. */
export class AppearanceSettingTab extends BuiltinSettingTab {
  constructor(app: I.AppInternal) {
    super(app, 'appearance', t('tab.appearance'), 'lucide-palette');
    this.searchTerms = [
      t('appearance.theme'),
      t('appearance.accent'),
      t('appearance.cssTheme'),
      t('appearance.interfaceFont'),
      t('appearance.textFont'),
      t('appearance.monospaceFont'),
      t('appearance.fontSize'),
      t('appearance.showViewHeader'),
      t('appearance.showRibbon'),
      t('appearance.group.snippets'),
      'dark light css',
    ];
  }

  display(): void {
    const { app, containerEl } = this;
    const vault = app.vault;
    containerEl.empty();

    new Setting(containerEl).setName(t('appearance.group.colors')).setHeading();
    new Setting(containerEl)
      .setName(t('appearance.theme'))
      .setDesc(t('appearance.theme.desc'))
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ system: t('appearance.theme.system'), moonstone: t('appearance.theme.moonstone'), obsidian: t('appearance.theme.obsidian') })
          .setValue(String(vault.getConfig('theme') ?? 'system'))
          .onChange((value) => app.changeTheme(value)),
      );
    new Setting(containerEl)
      .setName(t('appearance.accent'))
      .setDesc(t('appearance.accent.desc'))
      .addExtraButton((button) =>
        button
          .setIcon('lucide-rotate-ccw')
          .setTooltip(t('appearance.accent.reset'))
          .onClick(() => {
            app.setAccentColor('');
            this.display();
          }),
      )
      .addColorPicker((picker) => {
        // Without a configured accent the swatch shows the one in use, not the picker's black.
        const accent = String(vault.getConfig('accentColor') ?? '') || accentInUse();
        if (/^#[0-9a-f]{6}$/i.test(accent)) picker.setValue(accent);
        picker.onChange((value) => app.setAccentColor(value));
      });

    new Setting(containerEl).setName(t('appearance.group.themes')).setHeading();
    new Setting(containerEl)
      .setName(t('appearance.cssTheme'))
      .setDesc(t('appearance.cssTheme.desc'))
      .addDropdown((dropdown) => {
        dropdown.addOption('', t('appearance.cssTheme.default'));
        for (const name of Object.keys(app.customCss.themes)) dropdown.addOption(name, name);
        for (const name of app.customCss.oldThemes) {
          if (!(name in app.customCss.themes)) dropdown.addOption(name, t('appearance.cssTheme.legacy', { name }));
        }
        dropdown.setValue(app.customCss.theme).onChange((value) => app.customCss.setTheme(value));
      })
      .addButton((button) => button.setButtonText(t('appearance.cssTheme.browse')).onClick(() => openThemeBrowser(app)));

    new Setting(containerEl).setName(t('appearance.group.font')).setHeading();
    const font = (name: Parameters<typeof t>[0], desc: Parameters<typeof t>[0], key: string): void => {
      const write = debounced((value: string) => vault.setConfig(key, value.trim()), 400);
      new Setting(containerEl)
        .setName(t(name))
        .setDesc(t(desc))
        .addText((text) =>
          text
            .setPlaceholder(t('appearance.font.placeholder'))
            .setValue(String(vault.getConfig(key) ?? ''))
            .onChange(write),
        );
    };
    font('appearance.interfaceFont', 'appearance.interfaceFont.desc', 'interfaceFontFamily');
    font('appearance.textFont', 'appearance.textFont.desc', 'textFontFamily');
    font('appearance.monospaceFont', 'appearance.monospaceFont.desc', 'monospaceFontFamily');
    new Setting(containerEl)
      .setName(t('appearance.fontSize'))
      .setDesc(t('appearance.fontSize.desc'))
      .addExtraButton((button) =>
        button
          .setIcon('lucide-rotate-ccw')
          .setTooltip(t('appearance.fontSize.reset'))
          .onClick(() => {
            app.setBaseFontSize(DEFAULT_FONT_SIZE);
            this.display();
          }),
      )
      .addSlider((slider) =>
        slider
          .setLimits(10, 30, 1)
          .setValue(app.getBaseFontSize())
          .setDynamicTooltip()
          .onChange((value) => app.setBaseFontSize(value)),
      );

    new Setting(containerEl).setName(t('appearance.group.interface')).setHeading();
    const toggle = (name: Parameters<typeof t>[0], desc: Parameters<typeof t>[0], key: string): void => {
      new Setting(containerEl)
        .setName(t(name))
        .setDesc(t(desc))
        .addToggle((control) => control.setValue(!!vault.getConfig(key)).onChange((value) => vault.setConfig(key, value)));
    };
    toggle('appearance.showInlineTitle', 'appearance.showInlineTitle.desc', 'showInlineTitle');
    toggle('appearance.showViewHeader', 'appearance.showViewHeader.desc', 'showViewHeader');
    toggle('appearance.showRibbon', 'appearance.showRibbon.desc', 'showRibbon');

    new Setting(containerEl)
      .setName(t('appearance.group.snippets'))
      .setDesc(t('appearance.snippets.folder', { folder: app.customCss.getSnippetsFolder() }))
      .setHeading()
      .addExtraButton((button) =>
        button
          .setIcon('lucide-refresh-cw')
          .setTooltip(t('appearance.snippets.reload'))
          .onClick(async () => {
            await app.customCss.readSnippets(undefined);
            await app.customCss.loadSnippets();
            this.display();
          }),
      );
    if (app.customCss.snippets.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description', text: t('appearance.snippets.empty') });
    }
    for (const snippet of app.customCss.snippets) {
      new Setting(containerEl)
        .setName(snippet)
        .addToggle((control) => control.setValue(app.customCss.enabledSnippets.has(snippet)).onChange((value) => app.customCss.setCssEnabledStatus(snippet, value)));
    }
  }
}

/** `rgb(246, 148, 49)` → `#f69431`; anything else → ``. */
export function rgbToHex(color: string): string {
  const match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(color.trim());
  if (!match) return '';
  return `#${[1, 2, 3].map((i) => Number(match[i]).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The accent the stylesheet resolves to right now, as a hex colour. A custom property only gives
 * back its token text, so the colour is read from an element that uses it.
 */
function accentInUse(): string {
  const probe = document.body.createDiv();
  probe.style.color = 'var(--color-accent)';
  const hex = rgbToHex(getComputedStyle(probe).color);
  probe.remove();
  return hex;
}
