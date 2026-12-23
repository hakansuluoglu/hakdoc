import type * as O from 'obsidian';
import { openPluginBrowser } from '../../settings/browser/plugin-browser';
import { openThemeBrowser } from '../../settings/browser/theme-browser';
import { registerBuiltinSettingTabs } from '../../settings/tabs';
import type * as I from '../internal';
import { anyPhase } from '../internal';
import { Notice } from '../ui/notice';
import { t } from './strings';

type Side = { toggle?: () => void } | null;

/**
 * plugin/'s built-in registrar (seams §2.4): the `app:*` and `theme:*` commands, HakDoc's own
 * settings tabs, and the protocol actions `show-plugin` and `show-theme`. `App` calls it once in
 * boot step 3.8, after the registrars of the other owners.
 */
export function registerBuiltins(app: I.AppInternal): void {
  // This registrar runs last. A command an earlier registrar already provides is the real one
  // (workspace/ owns the sidebar toggles, for example), and adding it again would replace it.
  const add = (command: O.Command): void => {
    if (!app.commands.findCommand(command.id)) app.commands.addCommand(command);
  };

  add({
    id: 'app:open-settings',
    name: t('cmd.open-settings'),
    icon: 'lucide-settings',
    hotkeys: [{ modifiers: ['Mod'], key: ',' }],
    callback: () => app.setting.open(),
  });
  add({ id: 'app:open-help', name: t('cmd.open-help'), icon: 'lucide-help-circle', callback: () => app.openHelp() });
  add({ id: 'app:reload', name: t('cmd.reload'), icon: 'lucide-rotate-ccw', callback: () => window.location.reload() });
  add({
    id: 'app:toggle-left-sidebar',
    name: t('cmd.toggle-left-sidebar'),
    icon: 'lucide-panel-left',
    // The splits exist only once the layout is loaded.
    checkCallback: (checking) => {
      const side = anyPhase(app.workspace).leftSplit as Side;
      if (!side?.toggle) return false;
      if (!checking) side.toggle();
      return true;
    },
  });
  add({
    id: 'app:toggle-right-sidebar',
    name: t('cmd.toggle-right-sidebar'),
    icon: 'lucide-panel-right',
    checkCallback: (checking) => {
      const side = anyPhase(app.workspace).rightSplit as Side;
      if (!side?.toggle) return false;
      if (!checking) side.toggle();
      return true;
    },
  });
  add({
    id: 'app:toggle-ribbon',
    name: t('cmd.toggle-ribbon'),
    callback: () => app.vault.setConfig('showRibbon', !app.vault.getConfig('showRibbon')),
  });
  add({
    id: 'theme:toggle-light-dark',
    name: t('cmd.theme-toggle'),
    icon: 'lucide-sun-moon',
    callback: () => app.changeTheme(app.isDarkMode() ? 'moonstone' : 'obsidian'),
  });
  add({ id: 'theme:use-dark', name: t('cmd.theme-dark'), icon: 'lucide-moon', callback: () => app.changeTheme('obsidian') });
  add({ id: 'theme:use-light', name: t('cmd.theme-light'), icon: 'lucide-sun', callback: () => app.changeTheme('moonstone') });
  add({ id: 'theme:switch', name: t('cmd.theme-change'), icon: 'lucide-palette', callback: () => void openThemeBrowser(app) });
  add({
    id: 'app:browse-community-plugins',
    name: t('cmd.browse-plugins'),
    icon: 'lucide-puzzle',
    checkCallback: (checking) => {
      if (!app.plugins.isEnabled()) return false;
      if (!checking) openPluginBrowser(app);
      return true;
    },
  });

  registerBuiltinSettingTabs(app);

  const protocol = app.workspace.protocolHandler;
  protocol.register('show-plugin', (params) => {
    const id = String(params.id ?? '');
    if (!app.plugins.isEnabled()) {
      // Nothing can be installed while plugins are off: show where they are switched on instead.
      if (id) new Notice(t('protocol.plugins-restricted', { id }));
      app.setting.open();
      app.setting.openTabById('community-plugins');
      return;
    }
    openPluginBrowser(app, id || undefined);
  });
  protocol.register('show-theme', (params) => {
    openThemeBrowser(app, String(params.name ?? '') || undefined);
  });
}
