import type * as I from '../../obsidian/internal';
import { fetchThemeList, themeScreenshotUrl, type RegistryTheme } from '../../obsidian/plugin/registry';
import { Notice } from '../../obsidian/ui/notice';
import { t } from '../strings';
import { confirm } from '../tabs/base';
import { actionButton, BrowserModal, type SortOption } from './browser-modal';

/** Browser over the public theme registry (vault-format §5.1, §5.5). */
export class ThemeBrowserModal extends BrowserModal<RegistryTheme> {
  /** Position of each entry in the registry file. */
  order = new Map<RegistryTheme, number>();

  title(): string {
    return t('browser.title.themes');
  }

  searchPlaceholder(): string {
    return t('browser.search.themes');
  }

  async load(): Promise<RegistryTheme[]> {
    const list = await fetchThemeList();
    this.order = new Map(list.map((item, index) => [item, index]));
    return list.slice();
  }

  key(item: RegistryTheme): string {
    return item.name;
  }

  repo(item: RegistryTheme): string {
    return item.repo;
  }

  searchText(item: RegistryTheme): string {
    return `${item.name} ${item.author} ${(item.modes ?? []).join(' ')}`;
  }

  isInstalled(item: RegistryTheme): boolean {
    return this.app.customCss.isThemeInstalled(item.name);
  }

  sortOptions(): SortOption<RegistryTheme>[] {
    // The registry lists themes in the order they were added; download counts live on a service
    // HakDoc does not talk to.
    return [
      { id: 'name', label: t('browser.sort.name'), compare: (a, b) => a.name.localeCompare(b.name) },
      { id: 'newest', label: t('browser.sort.updated'), compare: (a, b) => (this.order.get(b) ?? 0) - (this.order.get(a) ?? 0) },
    ];
  }

  private screenshot(parent: HTMLElement, item: RegistryTheme, cls: string): void {
    const url = themeScreenshotUrl(item);
    if (!url) return;
    parent.createEl('img', { cls, attr: { src: url, alt: t('browser.theme.screenshot', { name: item.name }), loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' } });
  }

  private modes(parent: HTMLElement, item: RegistryTheme): void {
    for (const mode of item.modes ?? []) {
      parent.createSpan({ cls: 'community-item-badge flair', text: t(mode === 'dark' ? 'browser.theme.modes.dark' : 'browser.theme.modes.light') });
    }
  }

  renderCard(el: HTMLElement, item: RegistryTheme): void {
    el.addClass('mod-theme');
    this.screenshot(el, item, 'community-item-screenshot');
    el.createDiv({ cls: 'community-item-name', text: item.name });
    el.createDiv({ cls: 'community-item-author', text: t('community.author', { author: item.author }) });
    this.modes(el.createDiv('community-item-modes'), item);
  }

  renderInfo(el: HTMLElement, item: RegistryTheme, rerender: () => void): void {
    const customCss = this.app.customCss;
    el.createDiv({ cls: 'community-modal-info-name', text: item.name });
    el.createDiv({ cls: 'community-modal-info-author', text: t('community.author', { author: item.author }) });
    this.modes(el.createDiv('community-item-modes'), item);
    const repoEl = el.createDiv({ cls: 'community-modal-info-repo' });
    repoEl.appendText(`${t('browser.repo')}: `);
    repoEl.createEl('a', { text: item.repo, href: `https://github.com/${item.repo}`, attr: { target: '_blank', rel: 'noopener noreferrer' } });
    const buttons = el.createDiv('community-modal-button-container');
    this.screenshot(el, item, 'community-modal-screenshot');

    const install = async (button: HTMLButtonElement, use: boolean): Promise<void> => {
      button.disabled = true;
      button.setText(t('browser.installing'));
      try {
        await customCss.installTheme(item, use);
      } catch (error) {
        console.error(error);
        new Notice(`${item.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      rerender();
    };

    if (!customCss.isThemeInstalled(item.name)) {
      actionButton(buttons, t('browser.theme.install-use'), (button) => install(button, true), 'mod-cta');
      actionButton(buttons, t('browser.install'), (button) => install(button, false));
      return;
    }
    if (customCss.theme === item.name) {
      const inUse = actionButton(buttons, t('browser.theme.in-use'), () => {});
      inUse.disabled = true;
    } else {
      actionButton(
        buttons,
        t('browser.theme.use'),
        () => {
          customCss.setTheme(item.name);
          rerender();
        },
        'mod-cta',
      );
    }
    // Installing again fetches the current release: that is how a theme is updated.
    actionButton(buttons, t('browser.theme.update'), (button) => install(button, false));
    actionButton(
      buttons,
      t('browser.uninstall'),
      async () => {
        const yes = await confirm(this.app, { title: t('browser.uninstall'), message: item.name, confirm: t('browser.uninstall'), warning: true });
        if (!yes) return;
        await customCss.removeTheme(item.name);
        rerender();
      },
      'mod-warning',
    );
  }
}

/** Opens the theme browser, optionally straight on one theme (`obsidian://show-theme?name=…`). */
export function openThemeBrowser(app: I.AppInternal, name?: string): ThemeBrowserModal {
  const modal = new ThemeBrowserModal(app, name ?? null);
  modal.open();
  return modal;
}
