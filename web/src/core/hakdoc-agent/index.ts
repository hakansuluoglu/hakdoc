// The agent in the app (design/agent.md §10): a pane that talks to the built-in agent on the server,
// quick actions in the editor, and the settings screen through which the owner connects agents of
// their own. One of HakDoc's own core plugins (seams Decision 30).
import { MarkdownView, Plugin, TFile } from '@obsidian';
import type { App, Editor, MarkdownFileInfo, PluginManifest, View, WorkspaceLeaf } from 'obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import type { AgentSettings } from '@shared/agent/protocol.ts';
import { AgentApi } from '../../server/agent-api';
import { getServerApi } from '../../server/instance';
import { createAppHost, type AgentHost } from './host';
import type { AgentPanel } from './panel';
import { QuickActionModal, type QuickAction } from './quick';
import { AgentSettingTab } from './settings-tab';
import { AgentStore, type AgentApiLike } from './store';
import { t } from './strings';
import { AGENT_ICON, AGENT_VIEW_TYPE, AgentView } from './view';

interface AgentOptions {
  /** The pane was put in the right sidebar once; closing it afterwards is the owner's choice. */
  placed?: boolean;
}

export class AgentPlugin extends Plugin {
  store!: AgentStore;
  host!: AgentHost;
  options: AgentOptions = {};
  /** The server's agent settings, once a pane or the settings tab has read them. */
  agentSettings: AgentSettings | null = null;
  private settingsRequested = false;
  /** Tests replace the transport before `onload`. */
  createApi: () => AgentApiLike = () => new AgentApi('', getServerApi().clientId);

  async onload(): Promise<void> {
    const { workspace } = this.app;
    this.store = new AgentStore(this.createApi());
    this.register(() => this.store.dispose());
    this.host = createAppHost(this.app, this);

    this.registerView(
      AGENT_VIEW_TYPE,
      (leaf) =>
        // The host's own view class and the official `View` type describe the same object.
        new AgentView(leaf, {
          store: this.store,
          host: this.host,
          showThinking: () => {
            this.loadAgentSettings();
            return this.agentSettings?.showThinking ?? true;
          },
          excludedFolders: () => {
            this.loadAgentSettings();
            return this.agentSettings?.excludedFolders ?? [];
          },
          relocate: (target, to) => void this.relocate(target, to),
          isInSidebar: (target) => this.isInSidebar(target),
        }) as unknown as View,
    );
    this.addRibbonIcon(AGENT_ICON, t('ribbon.open'), () => void this.activate());
    this.addSettingTab(
      new AgentSettingTab(this.app, this, {
        store: this.store,
        host: this.host,
        openPane: () => {
          (this.app as unknown as { setting?: { close(): void } }).setting?.close();
          void this.activate();
        },
        onSettings: (settings) => {
          this.agentSettings = settings;
          this.store.notify();
        },
      }),
    );
    this.addCommands();

    this.registerEvent(
      workspace.on('editor-menu', (menu, editor, info) => {
        // Without a model these would lead nowhere; the pane explains how to get one.
        if (!this.store.configured || !info.file) return;
        const selected = editor.somethingSelected();
        if (selected) {
          menu.addItem((item) =>
            item
              .setTitle(t('menu.ask-selection'))
              .setIcon(AGENT_ICON)
              .setSection('hakdoc-agent')
              .onClick(() => void this.withPanel((panel) => panel.focusComposer(true))),
          );
          menu.addItem((item) => item.setTitle(t('menu.summarize')).setIcon('lucide-list').setSection('hakdoc-agent').onClick(() => this.quick('summarize', editor, info)));
          menu.addItem((item) => item.setTitle(t('menu.rewrite')).setIcon('lucide-pen-line').setSection('hakdoc-agent').onClick(() => this.quick('rewrite', editor, info)));
        }
        menu.addItem((item) => item.setTitle(t('menu.continue')).setIcon('lucide-text-cursor-input').setSection('hakdoc-agent').onClick(() => this.quick('continue', editor, info)));
      }),
    );
    this.registerEvent(
      workspace.on('file-menu', (menu, file) => {
        if (!this.store.configured || !(file instanceof TFile) || file.extension !== 'md') return;
        menu.addItem((item) =>
          item
            .setTitle(t('menu.ask-note'))
            .setIcon(AGENT_ICON)
            .setSection('hakdoc-agent')
            .onClick(async () => {
              if (workspace.getActiveFile() !== file) await workspace.getLeaf(false).openFile(file);
              await this.withPanel((panel) => panel.focusComposer(true));
            }),
        );
      }),
    );

    // A phone that comes back from sleep, a laptop that changes network: check every stream at once.
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') this.store.nudge();
    });
    this.registerDomEvent(window, 'online', () => this.store.nudge());
    this.registerDomEvent(window, 'offline', () => this.store.setOnline(false));

    workspace.onLayoutReady(() => {
      void this.placeOnce();
      // Known early, so the editor's menu can offer the quick actions.
      void this.store.refreshStatus();
    });
  }

  onunload(): void {
    // Switched off by the owner: the pane goes with it. (An unregistered view would stay as a placeholder.)
    if ((this as unknown as { _userDisabled?: boolean })._userDisabled) this.app.workspace.detachLeavesOfType(AGENT_VIEW_TYPE);
  }

  private loadAgentSettings(): void {
    if (this.settingsRequested) return;
    this.settingsRequested = true;
    this.store.api.settings().then(
      (settings) => {
        this.agentSettings = settings;
        this.store.notify();
      },
      () => {
        // The defaults apply; the next pane tries again.
        this.settingsRequested = false;
      },
    );
  }

  /** First run in a vault: the pane gets a tab in the right sidebar, without taking the focus. */
  private async placeOnce(): Promise<void> {
    if (this.options.placed) return;
    const { workspace } = this.app;
    if (workspace.getLeavesOfType(AGENT_VIEW_TYPE).length === 0) {
      try {
        await workspace.ensureSideLeaf(AGENT_VIEW_TYPE, 'right', { active: false, reveal: false });
      } catch (error) {
        console.error(error);
        return;
      }
    }
    this.options = { ...this.options, placed: true };
    await this.saveData(this.options);
  }

  private isInSidebar(leaf: WorkspaceLeaf): boolean {
    return leaf.getRoot() !== this.app.workspace.rootSplit;
  }

  private panelOf(leaf: WorkspaceLeaf | undefined): AgentPanel | null {
    const view: unknown = leaf?.view;
    return view instanceof AgentView ? view.panel : null;
  }

  /** The pane that is open somewhere, without bringing it to the front. */
  private openPanel(): AgentPanel | null {
    for (const leaf of this.app.workspace.getLeavesOfType(AGENT_VIEW_TYPE)) {
      const panel = this.panelOf(leaf);
      if (panel) return panel;
    }
    return null;
  }

  /** Bring the pane to the front (creating it in the right sidebar when there is none). */
  async activate(): Promise<AgentPanel | null> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(AGENT_VIEW_TYPE)[0];
    if (existing) {
      await workspace.revealLeaf(existing);
      return this.panelOf(existing);
    }
    const leaf = await workspace.ensureSideLeaf(AGENT_VIEW_TYPE, 'right', { active: true, reveal: true });
    return this.panelOf(leaf);
  }

  private async withPanel(run: (panel: AgentPanel) => void | Promise<void>): Promise<void> {
    const panel = await this.activate();
    if (panel) await run(panel);
  }

  /** Move the pane between the sidebar and the main area, keeping the conversation it shows. */
  private async relocate(leaf: WorkspaceLeaf, to: 'tab' | 'sidebar'): Promise<void> {
    const { workspace } = this.app;
    const state = leaf.view.getState();
    leaf.detach();
    if (to === 'tab') {
      const target = workspace.getLeaf('tab');
      await target.setViewState({ type: AGENT_VIEW_TYPE, state, active: true });
      await workspace.revealLeaf(target);
    } else {
      await workspace.ensureSideLeaf(AGENT_VIEW_TYPE, 'right', { active: true, reveal: true, state });
    }
  }

  /** Open the pane as a tab of the main area (the whole screen on a phone). */
  async openInTab(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(AGENT_VIEW_TYPE)[0];
    if (existing && !this.isInSidebar(existing)) {
      await workspace.revealLeaf(existing);
      return;
    }
    if (existing) {
      await this.relocate(existing, 'tab');
      return;
    }
    const target = workspace.getLeaf('tab');
    await target.setViewState({ type: AGENT_VIEW_TYPE, active: true });
    await workspace.revealLeaf(target);
  }

  private quick(action: QuickAction, editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
    const path = info.file?.path;
    if (!path) return;
    if (!this.store.configured) {
      this.host.notice(t('quick.no-model'));
      void this.activate();
      return;
    }
    if (action !== 'continue' && !editor.somethingSelected()) {
      this.host.notice(t('quick.no-selection'));
      return;
    }
    new QuickActionModal({ app: this.app, api: this.store.api, host: this.host, editor, path, action }).open();
  }

  private addCommands(): void {
    this.addCommand({ id: 'open', name: t('cmd.open'), icon: AGENT_ICON, callback: () => void this.activate() });
    this.addCommand({ id: 'open-tab', name: t('cmd.open-tab'), icon: 'lucide-panel-top', callback: () => void this.openInTab() });
    this.addCommand({ id: 'new-chat', name: t('cmd.new-chat'), icon: 'lucide-square-pen', callback: () => void this.withPanel((panel) => panel.newChat()) });
    this.addCommand({
      id: 'ask-about-note',
      name: t('cmd.ask-note'),
      icon: AGENT_ICON,
      checkCallback: (checking) => {
        if (!this.host.activeNote()) return false;
        if (!checking) void this.withPanel((panel) => panel.focusComposer(true));
        return true;
      },
    });
    this.addCommand({
      id: 'ask-about-selection',
      name: t('cmd.ask-selection'),
      icon: AGENT_ICON,
      editorCheckCallback: (checking, editor) => {
        if (!editor.somethingSelected()) return false;
        if (!checking) void this.withPanel((panel) => panel.focusComposer(true));
        return true;
      },
    });
    this.addCommand({
      id: 'summarize-note',
      name: t('cmd.summarize-note'),
      icon: 'lucide-list',
      checkCallback: (checking) => {
        if (!this.host.activeNote()) return false;
        if (!checking) void this.withPanel((panel) => (this.store.configured ? panel.sendCommand('summarize') : undefined));
        return true;
      },
    });
    this.addCommand({ id: 'continue-writing', name: t('cmd.continue'), icon: 'lucide-text-cursor-input', editorCallback: (editor, info) => this.quick('continue', editor, info) });
    this.addCommand({ id: 'summarize-selection', name: t('cmd.summarize-selection'), icon: 'lucide-list', editorCallback: (editor, info) => this.quick('summarize', editor, info) });
    this.addCommand({ id: 'rewrite-selection', name: t('cmd.rewrite'), icon: 'lucide-pen-line', editorCallback: (editor, info) => this.quick('rewrite', editor, info) });
    this.addCommand({ id: 'undo-last-turn', name: t('cmd.undo-turn'), icon: 'lucide-undo-2', callback: () => this.openPanel()?.undoLastTurn() });
    this.addCommand({ id: 'toggle-write-mode', name: t('cmd.toggle-mode'), icon: 'lucide-hand', callback: () => this.openPanel()?.toggleWriteMode() });
    this.addCommand({ id: 'stop', name: t('cmd.stop'), icon: 'lucide-square', callback: () => this.openPanel()?.stop() });
    this.addCommand({ id: 'connect', name: t('cmd.connect'), icon: 'lucide-plug', callback: () => this.host.openSettings('agent', 'connect') });
  }
}

const definition: InternalPluginDefinition = {
  id: 'hakdoc-agent',
  name: t('plugin.name'),
  description: t('plugin.desc'),
  defaultOn: true,
  create: (app: App, manifest: PluginManifest) => new AgentPlugin(app, manifest),
};

export default definition;
