import type * as I from '../../obsidian/internal';
import type { PluginManager } from '../../obsidian/plugin/plugin-manager';
import { Setting } from '../../obsidian/ui/setting';
import { openPluginBrowser } from '../browser/plugin-browser';
import { t } from '../strings';
import { BuiltinSettingTab, confirm } from './base';

/** The "Community plugins" tab: the restricted-mode switch, the registry browser, updates, and the installed list. */
export class CommunityPluginsSettingTab extends BuiltinSettingTab {
  /** Filter typed above the installed list; kept across re-renders. */
  filter: string;
  /** While the tab is shown, a change in the plugin manager redraws it. */
  changeRef: ReturnType<PluginManager['on']> | null;

  constructor(app: I.AppInternal) {
    super(app, 'community-plugins', t('tab.community-plugins'), 'lucide-puzzle');
    this.filter = '';
    this.changeRef = null;
    this.searchTerms = [t('community.restricted'), t('community.browse.button'), t('community.updates.check'), t('community.installed')];
  }

  private get manager(): PluginManager {
    return this.app.plugins as PluginManager;
  }

  hide(): void {
    if (this.changeRef) this.manager.offref(this.changeRef);
    this.changeRef = null;
  }

  display(): void {
    const { app, containerEl } = this;
    const manager = this.manager;
    this.changeRef ??= manager.on('changed', () => this.display());
    containerEl.empty();

    if (!manager.isEnabled()) {
      new Setting(containerEl).setName(t('community.restricted')).setDesc(t('community.restricted.on')).setHeading();
      containerEl.createDiv({ cls: 'setting-item-description mod-warning', text: t('community.restricted.warning') });
      new Setting(containerEl).addButton((button) =>
        button
          .setButtonText(t('community.restricted.turn-off'))
          .setCta()
          .onClick(async () => {
            await manager.setEnable(true);
            this.display();
          }),
      );
      return;
    }

    new Setting(containerEl)
      .setName(t('community.restricted'))
      .setDesc(t('community.restricted.off'))
      .addButton((button) =>
        button.setButtonText(t('community.restricted.turn-on')).onClick(async () => {
          await manager.setEnable(false);
          this.display();
        }),
      );
    new Setting(containerEl)
      .setName(t('community.browse'))
      .setDesc(t('community.browse.desc'))
      .addButton((button) => button.setButtonText(t('community.browse.button')).setCta().onClick(() => openPluginBrowser(app)));
    const installed = Object.values(manager.manifests).sort((a, b) => a.name.localeCompare(b.name));
    new Setting(containerEl)
      .setName(t('community.updates'))
      .setDesc(t('community.updates.desc', { count: installed.length }))
      .addButton((button) =>
        button.setButtonText(t('community.updates.check')).onClick(async () => {
          button.setButtonText(t('community.updates.checking')).setDisabled(true);
          try {
            await manager.checkForUpdates(false);
          } catch (error) {
            console.error(error);
          }
          this.display();
        }),
      );
    new Setting(containerEl)
      .setName(t('community.updates.auto'))
      .setDesc(t('community.updates.auto.desc'))
      .addToggle((control) => control.setValue(manager.autoCheckForUpdates).onChange((value) => manager.setAutomaticUpdateCheck(value)));

    const heading = new Setting(containerEl).setName(t('community.installed')).setHeading();
    heading.addExtraButton((button) =>
      button
        .setIcon('lucide-refresh-cw')
        .setTooltip(t('community.reload'))
        .onClick(async () => {
          await manager.loadManifests();
          this.display();
        }),
    );
    if (installed.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description', text: t('community.installed.empty') });
      return;
    }
    const listEl = createDiv('installed-plugins-container');
    heading.addSearch((search) =>
      search
        .setPlaceholder(t('community.installed.search'))
        .setValue(this.filter)
        .onChange((value) => {
          this.filter = value;
          this.renderInstalled(listEl);
        }),
    );
    containerEl.appendChild(listEl);
    this.renderInstalled(listEl);
  }

  private renderInstalled(listEl: HTMLElement): void {
    const { app } = this;
    const manager = this.manager;
    const query = this.filter.trim().toLowerCase();
    listEl.empty();
    const installed = Object.values(manager.manifests)
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((manifest) => query === '' || `${manifest.name} ${manifest.id} ${manifest.author ?? ''}`.toLowerCase().includes(query));
    for (const manifest of installed) {
      const id = manifest.id;
      const loaded = !!manager.getPlugin(id);
      const wanted = manager.enabledPlugins.has(id);
      const setting = new Setting(listEl).setName(manifest.name);
      const desc = createFragment((fragment) => {
        const meta = [t('community.version', { version: manifest.version ?? '?' })];
        if (manifest.author) meta.push(t('community.author', { author: manifest.author }));
        fragment.createDiv({ cls: 'installed-plugin-meta', text: meta.join(' · ') });
        if (manifest.description) fragment.createDiv({ text: manifest.description });
        const problem = manifest.isDesktopOnly ? t('community.desktop-only') : manager.loadErrors[id] ? t('community.failed', { reason: manager.loadErrors[id] ?? '' }) : '';
        if (problem) fragment.createDiv({ cls: 'mod-warning', text: problem });
      });
      setting.setDesc(desc);

      const update = manager.updates[id];
      if (update) {
        setting.addButton((button) =>
          button
            .setButtonText(t('community.update', { version: update.version }))
            .setCta()
            .onClick(async () => {
              button.setDisabled(true);
              try {
                await manager.installPlugin(update.repo, update.version, update.manifest);
              } catch (error) {
                console.error(error);
              }
              this.display();
            }),
        );
      }
      if (loaded && app.setting.pluginTabs.some((tab) => (tab as { id?: string }).id === id)) {
        setting.addExtraButton((button) =>
          button
            .setIcon('lucide-settings')
            .setTooltip(t('community.options'))
            .onClick(() => void app.setting.openTabById(id)),
        );
      }
      setting.addExtraButton((button) =>
        button
          .setIcon('lucide-trash-2')
          .setTooltip(t('community.uninstall'))
          .onClick(async () => {
            const yes = await confirm(app, {
              title: t('community.uninstall'),
              message: t('community.uninstall.confirm', { name: manifest.name }),
              confirm: t('community.uninstall'),
              warning: true,
            });
            if (!yes) return;
            await manager.uninstallPlugin(id);
            this.display();
          }),
      );
      setting.addToggle((control) =>
        control
          .setValue(wanted)
          .setDisabled(!!manifest.isDesktopOnly)
          .onChange(async (value) => {
            if (value) await manager.enablePluginAndSave(id);
            else await manager.disablePluginAndSave(id);
            this.display();
          }),
      );
    }
  }
}
