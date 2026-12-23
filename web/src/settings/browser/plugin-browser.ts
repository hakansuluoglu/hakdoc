import type * as O from 'obsidian';
import { apiVersion } from '../../obsidian/base/api-version';
import type * as I from '../../obsidian/internal';
import type { PluginManager } from '../../obsidian/plugin/plugin-manager';
import {
  compareVersions,
  fetchHeadManifest,
  fetchPluginList,
  fetchPluginStats,
  rawUrl,
  resolveVersion,
  type RegistryPlugin,
  type RegistryPluginStats,
} from '../../obsidian/plugin/registry';
import { Notice } from '../../obsidian/ui/notice';
import { t } from '../strings';
import { confirm } from '../tabs/base';
import { actionButton, BrowserModal, type SortOption } from './browser-modal';

const numberFormat = new Intl.NumberFormat('en');

/** Browser over the public plugin registry (vault-format §5.1-5.2). */
export class PluginBrowserModal extends BrowserModal<RegistryPlugin> {
  stats: Record<string, RegistryPluginStats> = {};

  private get manager(): PluginManager {
    return this.app.plugins as PluginManager;
  }

  title(): string {
    return t('browser.title.plugins');
  }

  searchPlaceholder(): string {
    return t('browser.search.plugins');
  }

  async load(): Promise<RegistryPlugin[]> {
    const [list, stats] = await Promise.all([fetchPluginList(), fetchPluginStats()]);
    this.stats = stats;
    return list;
  }

  key(item: RegistryPlugin): string {
    return item.id;
  }

  repo(item: RegistryPlugin): string {
    return item.repo;
  }

  searchText(item: RegistryPlugin): string {
    return `${item.name} ${item.author} ${item.description} ${item.id}`;
  }

  isInstalled(item: RegistryPlugin): boolean {
    return !!this.manager.getPluginManifest(item.id);
  }

  sortOptions(): SortOption<RegistryPlugin>[] {
    const downloads = (item: RegistryPlugin): number => this.stats[item.id]?.downloads ?? 0;
    const updated = (item: RegistryPlugin): number => this.stats[item.id]?.updated ?? 0;
    return [
      { id: 'downloads', label: t('browser.sort.downloads'), compare: (a, b) => downloads(b) - downloads(a) || a.name.localeCompare(b.name) },
      { id: 'updated', label: t('browser.sort.updated'), compare: (a, b) => updated(b) - updated(a) || a.name.localeCompare(b.name) },
      { id: 'name', label: t('browser.sort.name'), compare: (a, b) => a.name.localeCompare(b.name) },
    ];
  }

  renderCard(el: HTMLElement, item: RegistryPlugin): void {
    el.createDiv({ cls: 'community-item-name', text: item.name });
    el.createDiv({ cls: 'community-item-author', text: t('community.author', { author: item.author }) });
    const downloads = this.stats[item.id]?.downloads;
    if (downloads) el.createDiv({ cls: 'community-item-downloads', text: t('browser.downloads', { count: numberFormat.format(downloads) }) });
    el.createDiv({ cls: 'community-item-desc', text: item.description });
  }

  async renderInfo(el: HTMLElement, item: RegistryPlugin, rerender: () => void): Promise<void> {
    const manager = this.manager;
    el.createDiv({ cls: 'community-modal-info-name', text: item.name });
    el.createDiv({ cls: 'community-modal-info-author', text: t('community.author', { author: item.author }) });
    const versionEl = el.createDiv({ cls: 'community-modal-info-version' });
    el.createDiv({ cls: 'community-modal-info-desc', text: item.description });
    const repoEl = el.createDiv({ cls: 'community-modal-info-repo' });
    repoEl.appendText(`${t('browser.repo')}: `);
    repoEl.createEl('a', { text: item.repo, href: `https://github.com/${item.repo}`, attr: { target: '_blank', rel: 'noopener noreferrer' } });
    const buttons = el.createDiv('community-modal-button-container');
    const notes = el.createDiv('community-modal-info-notes');

    const installed = manager.getPluginManifest(item.id);
    if (installed) versionEl.setText(t('community.version', { version: installed.version ?? '?' }));

    // The manifest at the repository head decides what can be installed; no file of the plugin is
    // fetched before the user asks for it.
    let head: O.PluginManifest | null = null;
    let version: string | null = null;
    try {
      head = await fetchHeadManifest(item.repo);
      if (!head || head.id !== item.id) throw new Error(`manifest at ${rawUrl(item.repo, 'manifest.json')} does not describe “${item.id}”`);
      version = await resolveVersion(item.repo, head, apiVersion);
    } catch (error) {
      notes.createDiv({ cls: 'mod-warning', text: t('browser.failed', { reason: error instanceof Error ? error.message : String(error) }) });
    }
    if (!installed && version) versionEl.setText(t('community.version', { version }));

    const unsupported = !!(head?.isDesktopOnly ?? installed?.isDesktopOnly);
    if (unsupported) notes.createDiv({ cls: 'mod-warning', text: t('browser.unsupported') });
    if (head && !version) notes.createDiv({ cls: 'mod-warning', text: t('browser.no-version') });
    if (!manager.isEnabled()) notes.createDiv({ cls: 'mod-warning', text: t('browser.restricted') });

    const install = async (button: HTMLButtonElement, target: string): Promise<void> => {
      if (!head) return;
      button.disabled = true;
      button.setText(t('browser.installing'));
      try {
        await manager.installPlugin(item.repo, target, head);
      } catch (error) {
        console.error(error);
        new Notice(`${item.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      rerender();
    };

    if (!installed) {
      const button = actionButton(buttons, t('browser.install'), (el2) => install(el2, version as string), 'mod-cta');
      // A desktop-only plugin is shown, with the reason, but cannot be installed here.
      button.disabled = !head || !version || unsupported || !manager.isEnabled();
      return;
    }
    if (version && compareVersions(version, installed.version ?? '0') > 0) {
      actionButton(buttons, t('browser.update', { version }), (button) => install(button, version as string), 'mod-cta');
    }
    const wanted = manager.enabledPlugins.has(item.id);
    if (!wanted) {
      const enable = actionButton(
        buttons,
        t('browser.enable'),
        async () => {
          await manager.enablePluginAndSave(item.id);
          rerender();
        },
        'mod-cta',
      );
      enable.disabled = unsupported || !manager.isEnabled();
    } else {
      if (manager.getPlugin(item.id) && this.app.setting.pluginTabs.some((tab) => (tab as { id?: string }).id === item.id)) {
        actionButton(buttons, t('browser.options'), () => {
          this.close();
          this.app.setting.open();
          this.app.setting.openTabById(item.id);
        });
      }
      actionButton(buttons, t('browser.disable'), async () => {
        await manager.disablePluginAndSave(item.id);
        rerender();
      });
    }
    actionButton(
      buttons,
      t('browser.uninstall'),
      async () => {
        const yes = await confirm(this.app, {
          title: t('community.uninstall'),
          message: t('community.uninstall.confirm', { name: item.name }),
          confirm: t('community.uninstall'),
          warning: true,
        });
        if (!yes) return;
        await manager.uninstallPlugin(item.id);
        rerender();
      },
      'mod-warning',
    );
    const problem = manager.loadErrors[item.id];
    if (problem) notes.createDiv({ cls: 'mod-warning', text: t('community.failed', { reason: problem }) });
  }
}

/** Opens the plugin browser, optionally straight on one plugin (`obsidian://show-plugin?id=…`). */
export function openPluginBrowser(app: I.AppInternal, id?: string): PluginBrowserModal {
  const modal = new PluginBrowserModal(app, id ?? null);
  modal.open();
  return modal;
}
