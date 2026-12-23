import { apiVersion } from '../../obsidian/base/api-version';
import type * as I from '../../obsidian/internal';
import { Setting } from '../../obsidian/ui/setting';
import { t } from '../strings';
import { BuiltinSettingTab } from './base';

/** The "About" tab: what is running, where the server is, which vault is open. */
export class AboutSettingTab extends BuiltinSettingTab {
  constructor(app: I.AppInternal) {
    super(app, 'about', t('tab.about'), 'lucide-info');
    this.searchTerms = [t('about.version'), t('about.server'), t('about.vault'), t('about.reload')];
  }

  display(): void {
    const { app, containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName(t('about.app')).setHeading();
    const version = new Setting(containerEl).setName(t('about.version'));
    const versionEl = version.controlEl.createSpan({ cls: 'setting-item-display-value', text: '…' });
    // The server reports the build it serves; the page asks instead of baking a number in.
    app.api
      .health()
      .then((health) => versionEl.setText(health.version || t('about.unknown')))
      .catch(() => versionEl.setText(t('about.unknown')));
    new Setting(containerEl)
      .setName(t('about.api-version'))
      .setDesc(t('about.api-version.desc'))
      .then((setting) => setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: apiVersion }));
    new Setting(containerEl).setName(t('about.server')).then((setting) => setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: window.location.origin }));

    new Setting(containerEl).setName(t('about.vault')).setHeading();
    new Setting(containerEl).setName(t('about.vault')).then((setting) => setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: app.vault.getName() }));
    new Setting(containerEl)
      .setName(t('about.vault-id'))
      .setDesc(t('about.vault-id.desc'))
      .then((setting) => setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: app.appId }));

    new Setting(containerEl)
      .setName(t('about.reload'))
      .setDesc(t('about.reload.desc'))
      .addButton((button) => button.setButtonText(t('about.reload.button')).onClick(() => window.location.reload()));
  }
}
