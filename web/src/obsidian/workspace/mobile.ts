// The phone chrome (dom-and-css §9): the bottom navigation bar, the tab switcher that it opens, and
// the quick-actions object. The objects exist on every device because the profile is always mobile
// (seams Decision 12); the stylesheet shows the bar on the phone profile only.
import { Scope } from '../base/keymap';
import { setIcon } from '../icons/icons';
import { anyPhase, type AppInternal } from '../internal';
import { Menu } from '../ui/menu';
import type * as I from './internal';
import type { WorkspaceLeaf } from './leaf';
import { makeClickable } from './ribbon';
import { t, type StringKey } from './strings';
import type { Workspace } from './workspace';

function workspaceOf(app: AppInternal): Workspace {
  return app.workspace as unknown as Workspace;
}

/** Runs a command that another owner registers; `false` when it does not exist (yet). */
function runCommand(app: AppInternal, id: string): boolean {
  try {
    if (!app.commands?.findCommand?.(id)) return false;
    app.commands.executeCommandById(id);
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

export class MobileNavbar implements I.MobileNavbar {
  app: AppInternal;
  containerEl: HTMLElement;
  actionsEl: HTMLElement;
  backButtonEl: HTMLElement;
  forwardButtonEl: HTMLElement;
  quickSwitcherButtonEl: HTMLElement;
  newTabButtonEl: HTMLElement;
  tabsButtonEl: HTMLElement;
  tabsNumberEl: HTMLElement;
  menuButtonEl: HTMLElement;

  constructor(app: AppInternal) {
    this.app = app;
    this.containerEl = createDiv({ cls: ['mobile-navbar', 'mod-raised'], attr: { role: 'toolbar' } });
    this.actionsEl = this.containerEl.createDiv('mobile-navbar-actions');

    this.backButtonEl = this.addAction('back', 'button', 'lucide-chevron-left', 'navbar.back', () => void this.navigate(-1));
    this.forwardButtonEl = this.addAction('forward', 'button', 'lucide-chevron-right', 'navbar.forward', () => void this.navigate(1));
    this.quickSwitcherButtonEl = this.addAction('quick-switcher', 'span', 'lucide-search', 'navbar.quick-switcher', () => {
      runCommand(app, 'switcher:open');
    });
    this.newTabButtonEl = this.addAction('new-tab', 'span', 'lucide-plus', 'navbar.new-tab', () => this.newTab());
    this.tabsButtonEl = this.addAction('tabs', 'div', 'lucide-square', 'navbar.tabs', () => {
      (app.mobileTabSwitcher as MobileTabSwitcher | undefined)?.toggle();
    });
    this.tabsButtonEl.querySelector('svg')?.classList.add('tab-frame');
    this.tabsNumberEl = this.tabsButtonEl.createDiv('mobile-navbar-tabs-number');
    this.menuButtonEl = this.addAction('menu', 'span', 'lucide-menu', 'navbar.menu', (evt) => this.showMenu(evt));
    const menuActionEl = this.menuButtonEl.parentElement as HTMLElement;
    menuActionEl.addClasses(['has-longpress-menu', 'tappable']);
    menuActionEl.createDiv('navbar-action-flair');

    // After the status bar, as a child of `.app-container` (seams §3).
    const dom = app.dom;
    if (dom?.statusBarEl?.parentElement) dom.statusBarEl.insertAdjacentElement('afterend', this.containerEl);
    else dom?.appContainerEl?.appendChild(this.containerEl);

    const workspace = app.workspace;
    if (workspace && typeof workspace.on === 'function') {
      workspace.on('layout-change', () => this.update());
      workspace.on('active-leaf-change', () => this.update());
      workspace.on('file-open', () => this.update());
      workspace.on('layout-ready', () => this.update());
    }
    this.update();
  }

  private addAction(name: string, tag: 'button' | 'span' | 'div', icon: string, label: StringKey, onClick: (evt: MouseEvent) => void): HTMLElement {
    const actionEl = this.actionsEl.createDiv({ cls: ['mobile-navbar-action', `mobile-navbar-action-${name}`] });
    const buttonEl = actionEl.createEl(tag, { cls: 'clickable-icon', attr: { 'aria-label': t(label) } });
    if (tag === 'button') buttonEl.setAttribute('type', 'button');
    setIcon(buttonEl, icon);
    makeClickable(buttonEl);
    buttonEl.addEventListener('click', (evt) => {
      if (buttonEl.getAttribute('aria-disabled') === 'true') return;
      onClick(evt as MouseEvent);
    });
    return buttonEl;
  }

  private currentLeaf(): WorkspaceLeaf | null {
    const workspace = workspaceOf(this.app);
    if (!anyPhase(workspace).rootSplit) return null;
    const active = workspace.activeLeaf;
    return active && active.getRoot() === workspace.rootSplit ? active : workspace.getMostRecentLeaf();
  }

  private async navigate(delta: number): Promise<void> {
    await this.currentLeaf()?.history.go(delta);
    this.update();
  }

  private newTab(): void {
    if (runCommand(this.app, 'workspace:new-tab')) return;
    const workspace = workspaceOf(this.app);
    if (!anyPhase(workspace).rootSplit) return;
    workspace.setActiveLeaf(workspace.getLeaf('tab'), { focus: true });
  }

  /** Refreshes the history buttons and the tab count. */
  update(): void {
    const workspace = workspaceOf(this.app);
    const leaf = this.currentLeaf();
    this.backButtonEl.setAttribute('aria-disabled', String(!leaf?.history.canGoBack()));
    this.forwardButtonEl.setAttribute('aria-disabled', String(!leaf?.history.canGoForward()));
    let count = 0;
    if (anyPhase(workspace)?.rootSplit) workspace.iterateRootLeaves(() => (count += 1));
    this.tabsNumberEl.setText(String(count));
  }

  // The ribbon is not shown on the phone, so its actions live here, with the things every screen needs.
  private showMenu(evt: MouseEvent): void {
    const app = this.app;
    const workspace = workspaceOf(app);
    const menu = new Menu();
    for (const item of workspace.leftRibbon.items) {
      const callback = item.callback;
      if (!callback || item.hidden) continue;
      menu.addItem((menuItem) =>
        menuItem
          .setSection('ribbon')
          .setTitle(item.title)
          .setIcon(item.icon)
          .onClick((click) => callback(click as MouseEvent)),
      );
    }
    if (app.commands?.findCommand?.('command-palette:open')) {
      menu.addItem((menuItem) =>
        menuItem
          .setSection('app')
          .setTitle(t('menu.command-palette'))
          .setIcon('lucide-terminal')
          .onClick(() => {
            runCommand(app, 'command-palette:open');
          }),
      );
    }
    menu.addItem((menuItem) =>
      menuItem
        .setSection('app')
        .setTitle(t('sidebar.toggle-right'))
        .setIcon('sidebar-right')
        .onClick(() => anyPhase(workspace).rightSplit?.toggle()),
    );
    menu.addItem((menuItem) =>
      menuItem
        .setSection('app')
        .setTitle(t('menu.settings'))
        .setIcon('lucide-settings')
        .onClick(() => workspace.openSettings()),
    );
    menu.showAtMouseEvent(evt);
  }
}

export class MobileTabSwitcher implements I.MobileTabSwitcher {
  app: AppInternal;
  containerEl: HTMLElement;
  groupEl: HTMLElement;
  isOpen: boolean;
  scope: Scope;

  constructor(app: AppInternal) {
    this.app = app;
    this.isOpen = false;
    this.containerEl = createDiv({ cls: 'mobile-tab-switcher', attr: { role: 'dialog', 'aria-label': t('switcher.label') } });
    const scrollEl = this.containerEl.createDiv('mobile-tab-switcher-scroll').createDiv('mobile-tab-switcher-inner-scroll');
    this.groupEl = scrollEl.createDiv('mobile-tab-group-container');

    const menubarEl = this.containerEl.createDiv('mobile-tab-switcher-menubar');
    this.addMenuButton(menubarEl, 'switcher.close-all', () => this.closeAll());
    menubarEl.createDiv('mobile-tab-switcher-menu-spacer');
    this.addMenuButton(menubarEl, 'switcher.new-tab', () => this.newTab());
    menubarEl.createDiv('mobile-tab-switcher-menu-spacer');
    this.addMenuButton(menubarEl, 'switcher.done', () => this.close());

    this.scope = new Scope(app.scope);
    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
  }

  private addMenuButton(parent: HTMLElement, label: StringKey, onClick: () => void): void {
    const buttonEl = parent.createEl('button', { cls: ['mobile-tab-switcher-menu-button', 'tappable'], text: t(label), attr: { type: 'button' } });
    buttonEl.addEventListener('click', onClick);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.render();
    document.body.appendChild(this.containerEl);
    this.app.keymap?.pushScope(this.scope);
    this.groupEl.querySelector<HTMLElement>('.mobile-tab.is-active')?.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.containerEl.detach();
    this.app.keymap?.popScope(this.scope);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private newTab(): void {
    const workspace = workspaceOf(this.app);
    workspace.setActiveLeaf(workspace.getLeaf('tab'), { focus: true });
    this.close();
  }

  private closeAll(): void {
    const workspace = workspaceOf(this.app);
    const leaves: WorkspaceLeaf[] = [];
    workspace.iterateRootLeaves((leaf) => leaves.push(leaf as WorkspaceLeaf));
    for (const leaf of leaves) if (!leaf.pinned) leaf.detach();
    this.render();
  }

  /** One card per tab of the main area. */
  render(): void {
    const workspace = workspaceOf(this.app);
    this.groupEl.empty();
    if (!anyPhase(workspace).rootSplit) return;
    workspace.iterateRootLeaves((item) => {
      const leaf = item as WorkspaceLeaf;
      const title = leaf.getDisplayText();
      const tabEl = this.groupEl.createDiv({ cls: 'mobile-tab', attr: { role: 'button', tabindex: '0', 'aria-label': title } });
      tabEl.toggleClass('is-active', leaf === workspace.activeLeaf || (workspace.activeLeaf?.getRoot() !== workspace.rootSplit && leaf === workspace.getMostRecentLeaf()));
      const previewEl = tabEl.createDiv('mobile-tab-preview');
      if (leaf.pinned) setIcon(previewEl.createDiv({ cls: 'mobile-tab-pin', attr: { 'aria-label': t('tab.pinned') } }), 'lucide-pin');
      const closeEl = previewEl.createDiv({ cls: 'close-button', attr: { 'aria-label': t('switcher.close-tab') } });
      setIcon(closeEl, 'lucide-x');
      makeClickable(closeEl);
      closeEl.addEventListener('click', (evt) => {
        evt.stopPropagation();
        leaf.detach();
        this.render();
      });
      // A live thumbnail is not possible in a browser; the view's icon stands in for it.
      setIcon(previewEl.createDiv('mobile-tab-preview-empty'), leaf.getIcon());
      tabEl.createDiv({ cls: 'mobile-tab-title', text: title });
      makeClickable(tabEl);
      tabEl.addEventListener('click', () => {
        workspace.setActiveLeaf(leaf, { focus: true });
        this.close();
      });
    });
  }
}

/** `app.mobileQuickActions`: an object on the mobile profile; nothing is observed on it (PL §6.9). */
export class MobileQuickActions implements I.MobileQuickActions {
  app: AppInternal;
  /** Nothing is rendered yet; the property is the seam's. */
  containerEl?: HTMLElement;

  constructor(app: AppInternal) {
    this.app = app;
  }
}
