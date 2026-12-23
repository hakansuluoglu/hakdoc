// The workspace view: a thin shell that mounts the pane in a leaf and keeps the shown session in the
// saved layout, so the pane works the same in the sidebar, in a main-area tab and on a phone.
import { ItemView } from '@obsidian';
import type { Menu, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import type { AgentHost } from './host';
import { AgentPanel } from './panel';
import type { AgentStore } from './store';
import { t } from './strings';

export const AGENT_VIEW_TYPE = 'hakdoc-agent';
export const AGENT_ICON = 'lucide-bot';

export interface AgentViewDeps {
  store: AgentStore;
  host: AgentHost;
  showThinking(): boolean;
  excludedFolders(): readonly string[];
  /** Move this view between the sidebar and the main area. */
  relocate(leaf: WorkspaceLeaf, to: 'tab' | 'sidebar'): void;
  isInSidebar(leaf: WorkspaceLeaf): boolean;
}

export class AgentView extends ItemView {
  panel: AgentPanel | null = null;
  private readonly deps: AgentViewDeps;
  /** `undefined` until the layout or the owner has said which chat to show. */
  private sessionId: string | null | undefined = undefined;

  constructor(leaf: WorkspaceLeaf, deps: AgentViewDeps) {
    super(leaf);
    this.deps = deps;
    this.icon = AGENT_ICON;
    // The pane is not a document: back and forward have nothing to step through.
    this.navigation = false;
  }

  getViewType(): string {
    return AGENT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('view.title');
  }

  getIcon(): string {
    return AGENT_ICON;
  }

  /** `session` is the chat on show; an empty string is a new chat the owner chose to start. */
  getState(): Record<string, unknown> {
    return this.sessionId === undefined ? {} : { session: this.sessionId ?? '' };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const session = state && typeof state === 'object' ? (state as { session?: unknown }).session : undefined;
    if (typeof session === 'string') {
      const id = session === '' ? null : session;
      if (id !== this.sessionId) {
        this.sessionId = id;
        // A layout restored on this device, or changed on another one, names the session to show.
        if (this.panel && this.panel.currentSessionId !== id) this.panel.openSession(id);
      }
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('hakdoc-agent-view');
    this.panel = this.addChild(
      new AgentPanel(this.contentEl, {
        store: this.deps.store,
        host: this.deps.host,
        sessionId: this.sessionId,
        showThinking: this.deps.showThinking,
        excludedFolders: this.deps.excludedFolders,
        placement: () => {
          const inSidebar = this.deps.isInSidebar(this.leaf);
          return { inSidebar, move: () => this.deps.relocate(this.leaf, inSidebar ? 'tab' : 'sidebar') };
        },
        onSessionChange: (id) => {
          this.sessionId = id;
          this.app.workspace.requestSaveLayout();
        },
      }),
    );
  }

  protected async onClose(): Promise<void> {
    if (this.panel) this.removeChild(this.panel);
    this.panel = null;
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const inSidebar = this.deps.isInSidebar(this.leaf);
    menu.addItem((item) =>
      item
        .setTitle(inSidebar ? t('menu.open-tab') : t('menu.open-side'))
        .setIcon(inSidebar ? 'lucide-panel-top' : 'lucide-panel-right')
        .onClick(() => this.deps.relocate(this.leaf, inSidebar ? 'tab' : 'sidebar')),
    );
  }
}
