// The agent pane itself: a toolbar, the screen for the current state (set-up, a conversation, the
// list of chats) and the message box. It only knows the store and the host, so the same component
// runs in the sidebar, in a main-area tab, on a phone's whole screen and in unit tests.
import { Component, setIcon } from '@obsidian';
import type { Change, DecisionRequest, ProviderId, SessionSummary, TurnContext, WriteMode } from '@shared/agent/protocol.ts';
import type { ChangeCardUi } from './change-card';
import { Composer, localIsoTime } from './composer';
import type { AgentHost } from './host';
import { configuredProviders, isHiddenFromAgent, providerPrivacy } from './privacy';
import { lastUndoableTurn, pendingChanges, runningTurn, type TurnView } from './reducer';
import { SetupScreen } from './setup';
import { toFailure, type AgentStore, type SessionFollower } from './store';
import { t, type StringKey } from './strings';
import { TranscriptView, type TurnUi } from './transcript';
import { iconButton, shortTime, textButton } from './ui';

export interface PanelOptions {
  store: AgentStore;
  host: AgentHost;
  /**
   * What to show first, from the saved layout: a session, `null` for a new chat the owner had
   * started, or nothing, which lets the pane choose (a chat that is running, or a recent one).
   */
  sessionId?: string | null | undefined;
  /** The pane now shows another session; the view saves it with the layout. */
  onSessionChange?(id: string | null): void;
  /** Whether thinking summaries are shown (from the agent settings). */
  showThinking?(): boolean;
  /** Folders the owner keeps from the agent (from the agent settings). */
  excludedFolders?(): readonly string[];
  /** Where the pane sits, and how to move it between the sidebar and a main-area tab. */
  placement?(): { inSidebar: boolean; move(): void };
}

type Screen = 'loading' | 'unreachable' | 'disabled' | 'storage' | 'setup' | 'welcome' | 'session' | 'list';

/** A chat this recent is what the owner most likely wants to see when the pane opens. */
const RECENT_MS = 12 * 60 * 60 * 1000;
const RENDER_DELAY_MS = 60;
const SESSIONS_POLL_MS = 30_000;

const SEND_ERRORS: Record<string, StringKey> = {
  EAGENT_BUSY: 'composer.error.busy',
  EAGENT_NO_KEY: 'composer.error.no-key',
  EAGENT_CONTEXT_FULL: 'composer.error.context-full',
  EAGENT_ARCHIVED: 'composer.error.archived',
  EOFFLINE: 'composer.error.offline',
};

export class AgentPanel extends Component {
  readonly el: HTMLElement;
  private readonly store: AgentStore;
  private readonly host: AgentHost;
  private readonly options: PanelOptions;

  private readonly barEl: HTMLElement;
  private readonly listButtonEl: HTMLButtonElement;
  private readonly titleEl: HTMLElement;
  private readonly newButtonEl: HTMLButtonElement;
  private readonly bannersEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly composer: Composer;

  private sessionId: string | null;
  private follower: SessionFollower | null = null;
  private listOpen = false;
  private autoPicked = false;
  /** Whether the one look for a chat that is running elsewhere has happened. */
  private runningChecked = false;
  private pollTimer: number | null = null;
  private screenKey = '';
  private bannerSignature = '';
  private listSignature = '';
  private setup: SetupScreen | null = null;
  private transcript: TranscriptView | null = null;
  private renderTimer: number | null = null;
  private unsubscribe: (() => void) | null = null;

  /** Mode and provider of a chat that has not been created yet. */
  private draftMode: WriteMode | null = null;
  private draftProvider: ProviderId | null = null;
  private sending = false;
  private sendError: string | null = null;
  private readonly cards = new Map<string, ChangeCardUi>();
  private readonly turns = new Map<string, TurnUi>();

  constructor(parent: HTMLElement, options: PanelOptions) {
    super();
    this.options = options;
    this.store = options.store;
    this.host = options.host;
    this.sessionId = options.sessionId ?? null;
    if (options.sessionId !== undefined) this.autoPicked = true;
    // A new chat the owner started stays a new chat, also when the pane is moved or reloaded.
    if (options.sessionId === null) this.runningChecked = true;

    this.el = parent.createDiv({ cls: 'hakdoc-agent', attr: { 'data-screen': 'loading' } });
    this.el.toggleClass('is-phone', this.host.isPhone);

    this.barEl = this.el.createDiv({ cls: 'hakdoc-agent-bar', attr: { role: 'toolbar', 'aria-label': t('view.title') } });
    this.listButtonEl = iconButton(this.barEl, 'lucide-history', t('bar.sessions'), 'hakdoc-agent-bar-list');
    this.listButtonEl.addEventListener('click', () => this.toggleList());
    this.titleEl = this.barEl.createDiv({ cls: 'hakdoc-agent-bar-title', attr: { dir: 'auto' } });
    this.newButtonEl = iconButton(this.barEl, 'lucide-square-pen', t('bar.new'), 'hakdoc-agent-bar-new');
    this.newButtonEl.addEventListener('click', () => this.newChat());
    const more = iconButton(this.barEl, 'lucide-ellipsis', t('bar.more'), 'hakdoc-agent-bar-more');
    more.addEventListener('click', () => this.showMenu(more));

    this.bannersEl = this.el.createDiv('hakdoc-agent-banners');
    this.bodyEl = this.el.createDiv({ cls: 'hakdoc-agent-body', attr: { tabindex: '-1' } });
    this.composer = new Composer(
      this.el,
      this.host,
      {
        send: (text, context) => void this.send(text, context, undefined, true),
        stop: () => this.stop(),
        setWriteMode: (mode) => this.setWriteMode(mode),
        setProvider: (provider) => {
          this.draftProvider = provider;
          this.requestRender();
        },
      },
      (path) => this.hidden(path),
    );
  }

  onload(): void {
    this.unsubscribe = this.store.subscribe(() => this.requestRender());
    if (this.sessionId) this.attach(this.sessionId);
    void this.store.refreshStatus();
    void this.store.refreshSessions();
    // Chats started on another device appear in the list without a reload. Only while the pane is
    // actually on screen: a hidden tab or a closed sidebar asks nothing.
    this.pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && this.el.isConnected && this.el.offsetParent !== null && this.store.online) void this.store.refreshSessions();
    }, SESSIONS_POLL_MS);
    this.render();
  }

  onunload(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.follower?.release();
    this.follower = null;
    this.transcript?.destroy();
    this.transcript = null;
    this.composer.destroy();
  }

  // ------------------------------------------------------------ public (commands, the view)

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  /** Show `id`'s conversation, or the start of a new chat for `null`. */
  openSession(id: string | null): void {
    this.listOpen = false;
    this.autoPicked = true;
    if (id !== this.sessionId) {
      this.follower?.release();
      this.follower = null;
      this.sessionId = id;
      this.sendError = null;
      if (id) this.attach(id);
      this.options.onSessionChange?.(id);
    }
    this.render();
  }

  newChat(): void {
    this.openSession(null);
    if (!this.host.isPhone) this.composer.focus();
  }

  toggleList(): void {
    this.listOpen = !this.listOpen;
    if (this.listOpen) void this.store.refreshSessions();
    this.render();
    if (this.listOpen) this.bodyEl.querySelector<HTMLElement>('.hakdoc-agent-list-row')?.focus();
    else this.listButtonEl.focus();
  }

  /** Put the cursor in the message box, with the current note (and selection) attached. */
  focusComposer(includeContext: boolean = false): void {
    if (this.listOpen) this.listOpen = false;
    const follower = this.follower;
    // A record of outside changes, or a chat that cannot continue, has no message box.
    if (follower && (follower.external || follower.detail?.archived)) this.openSession(null);
    if (includeContext) this.composer.includeContext();
    this.render();
    this.composer.focus();
  }

  /** Send one of the server's preset requests (`summarize`, `links`, …) about the current note. */
  async sendCommand(command: string, text: string = ''): Promise<void> {
    this.focusComposer(true);
    await this.send(text, this.composer.context(), command);
  }

  toggleWriteMode(): void {
    this.setWriteMode(this.currentMode() === 'ask' ? 'auto' : 'ask');
  }

  stop(): void {
    const follower = this.follower;
    const turn = follower ? runningTurn(follower.transcript) : null;
    if (!follower || !turn) return;
    this.store.api.cancelTurn(follower.id, turn.id).catch((error: unknown) => this.host.notice(t('change.error', { message: toFailure(error).message })));
  }

  undoLastTurn(): void {
    const turn = this.follower ? lastUndoableTurn(this.follower.transcript) : null;
    if (turn) void this.undoTurn(turn, false);
  }

  /** Render now instead of at the next tick (tests, and right after a user action). */
  flush(): void {
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.render();
  }

  // ------------------------------------------------------------ state

  /** A note the server would refuse to take as context. */
  private hidden(path: string): boolean {
    return isHiddenFromAgent(path, this.options.excludedFolders?.() ?? []);
  }

  private attach(id: string): void {
    this.follower = this.store.follower(id).retain();
  }

  private currentMode(): WriteMode {
    return this.follower?.detail?.writeMode ?? this.draftMode ?? this.store.status?.writeMode ?? 'ask';
  }

  private screen(): Screen {
    if (this.listOpen) return 'list';
    if (this.sessionId) return 'session';
    const { status, statusState } = this.store;
    if (!status) return statusState === 'error' ? 'unreachable' : 'loading';
    if (!status.enabled) return 'disabled';
    if (!status.keyConfigured) return 'setup';
    if (status.storage !== 'ok') return 'storage';
    return 'welcome';
  }

  /** A chat other than the one on screen in which the agent is working right now. */
  private otherRunningChat(): SessionSummary | null {
    return this.store.chats.find((session) => session.running && session.id !== this.sessionId) ?? null;
  }

  /**
   * The first time the session list is known: show the chat the owner most likely wants to see. A
   * chat in which the agent is working right now (started on another device, perhaps waiting for an
   * approval) comes before the one the saved layout names; otherwise a recent chat.
   */
  private autoPick(): void {
    if (this.autoPicked && this.runningChecked) return;
    if (this.store.sessionsState !== 'ready' || !this.store.status) return;
    const pick = (id: string): void => {
      this.follower?.release();
      this.sessionId = id;
      this.attach(id);
      this.options.onSessionChange?.(id);
    };
    if (!this.runningChecked) {
      this.runningChecked = true;
      const running = this.otherRunningChat();
      const current = this.store.sessions.find((session) => session.id === this.sessionId);
      if (running && this.store.configured && !current?.running && !this.listOpen && !this.sending) {
        this.autoPicked = true;
        pick(running.id);
        return;
      }
    }
    if (this.autoPicked) return;
    this.autoPicked = true;
    if (this.sessionId || !this.store.configured) return;
    const recent = this.store.chats.find((session) => !session.archived && Date.now() - session.updatedAt < RECENT_MS);
    if (recent) pick(recent.id);
  }

  private canSend(): boolean {
    const follower = this.follower;
    if (!this.store.configured) return false;
    if (!follower) return true;
    return !follower.external && !follower.detail?.archived && !follower.failure;
  }

  private requestRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, RENDER_DELAY_MS);
  }

  // ------------------------------------------------------------ rendering

  private render(): void {
    // The session was deleted (here or on another device): back to the start.
    if (this.follower?.failure && this.sessionId) {
      const hadContent = this.follower.transcript.turns.length > 0;
      this.follower.release();
      this.follower = null;
      this.sessionId = null;
      this.options.onSessionChange?.(null);
      if (hadContent) this.host.notice(t('banner.gone'));
    }
    this.autoPick();
    const screen = this.screen();
    this.el.setAttribute('data-screen', screen);
    this.renderBar(screen);
    this.renderBanners(screen);
    this.renderBody(screen);
    this.renderComposer(screen);
  }

  private renderBar(screen: Screen): void {
    const follower = this.follower;
    const title =
      screen === 'list'
        ? t('bar.sessions')
        : screen === 'session'
          ? follower?.detail?.title || this.store.sessions.find((session) => session.id === this.sessionId)?.title || t('bar.untitled')
          : screen === 'welcome'
            ? t('bar.untitled')
            : // The view's own header already says "Agent".
              '';
    if (this.titleEl.textContent !== title) this.titleEl.setText(title);
    const inList = screen === 'list';
    const label = inList ? t('bar.back') : t('bar.sessions');
    if (this.listButtonEl.getAttribute('aria-label') !== label) {
      this.listButtonEl.setAttribute('aria-label', label);
      this.listButtonEl.title = label;
      setIcon(this.listButtonEl, inList ? 'lucide-arrow-left' : 'lucide-history');
    }
    this.listButtonEl.setAttribute('aria-pressed', String(inList));
    // With a model the button starts a chat. Without one there is nothing to start, and the same
    // place leads back to the first screen (from a record of outside changes, or the list).
    const configured = this.store.configured;
    const start = configured ? t('bar.new') : t('bar.start');
    if (this.newButtonEl.getAttribute('aria-label') !== start) {
      this.newButtonEl.setAttribute('aria-label', start);
      this.newButtonEl.title = start;
      setIcon(this.newButtonEl, configured ? 'lucide-square-pen' : 'lucide-house');
    }
    this.newButtonEl.toggleClass('hakdoc-agent-hidden', !configured && screen !== 'session' && screen !== 'list');
  }

  private renderBanners(screen: Screen): void {
    const follower = screen === 'session' ? this.follower : null;
    const pending = follower ? pendingChanges(follower.transcript) : [];
    const offline = !this.store.online;
    const reconnecting = !offline && !!follower && follower.streamState === 'waiting';
    const archived = !!follower?.detail?.archived && !follower.external;
    const external = follower?.external ? (follower.detail?.client ?? '') : null;
    const elsewhere = screen === 'list' || follower?.running ? null : this.otherRunningChat();
    const signature = JSON.stringify([offline, reconnecting, pending.map((change) => change.id), archived, external, elsewhere?.id, elsewhere?.title]);
    if (signature === this.bannerSignature) return;
    this.bannerSignature = signature;
    const el = this.bannersEl;
    el.empty();
    const banner = (cls: string, icon: string, text: string, role: 'status' | 'alert' = 'status'): HTMLElement => {
      const item = el.createDiv({ cls: `hakdoc-agent-banner ${cls}`, attr: { role } });
      setIcon(item.createSpan({ cls: 'hakdoc-agent-banner-icon', attr: { 'aria-hidden': 'true' } }), icon);
      item.createSpan({ cls: 'hakdoc-agent-banner-text', text });
      return item;
    };
    if (offline) banner('mod-offline', 'lucide-wifi-off', t('banner.offline'));
    else if (reconnecting) banner('mod-offline', 'lucide-refresh-cw', t('banner.reconnecting'));
    if (external !== null) banner('mod-info', 'lucide-plug', t('banner.external', { client: external || t('external.heading') }));
    if (archived) {
      const item = banner('mod-info', 'lucide-archive', t('banner.archived'));
      textButton(item, t('end.new-chat')).addEventListener('click', () => this.newChat());
    }
    if (elsewhere && this.store.configured) {
      const item = banner('mod-info', 'lucide-loader', t('banner.elsewhere', { title: elsewhere.title || t('bar.untitled') }));
      textButton(item, t('banner.pending.show')).addEventListener('click', () => this.openSession(elsewhere.id));
    }
    if (pending.length > 0) {
      const item = banner('mod-pending', 'lucide-hand', pending.length === 1 ? t('banner.pending.one') : t('banner.pending.many', { count: pending.length }), 'alert');
      textButton(item, t('banner.pending.show')).addEventListener('click', () => this.transcript?.reveal((pending[0] as Change).id));
    }
  }

  private renderBody(screen: Screen): void {
    const follower = this.follower;
    const ready = screen !== 'session' || (!!follower && follower.caughtUp);
    const key = screen === 'session' ? `session:${this.sessionId}:${ready ? 'ready' : 'loading'}` : screen;
    if (key !== this.screenKey) {
      this.screenKey = key;
      this.transcript?.destroy();
      this.transcript = null;
      this.setup = null;
      this.listSignature = '';
      this.bodyEl.empty();
      this.bodyEl.scrollTop = 0;
      this.buildBody(screen, ready);
    }
    if (screen === 'setup') this.setup?.update();
    if (screen === 'welcome') this.updateWelcome();
    if (screen === 'list') this.renderList();
    if (screen === 'session' && ready && follower && this.transcript) {
      this.transcript.sync(follower.transcript, {
        cards: this.cards,
        turns: this.turns,
        showThinking: this.options.showThinking?.() ?? true,
        interactive: this.store.online && this.canSend(),
        external: follower.external,
      });
    }
  }

  private buildBody(screen: Screen, ready: boolean): void {
    const body = this.bodyEl;
    const message = (icon: string, title: StringKey, text: StringKey): HTMLElement => {
      const el = body.createDiv({ cls: 'hakdoc-agent-message', attr: { role: 'status' } });
      setIcon(el.createDiv({ cls: 'hakdoc-agent-message-icon', attr: { 'aria-hidden': 'true' } }), icon);
      el.createEl('h2', { cls: 'hakdoc-agent-message-title', text: t(title) });
      el.createEl('p', { cls: 'hakdoc-agent-muted', text: t(text) });
      return el.createDiv('hakdoc-agent-message-actions');
    };
    switch (screen) {
      case 'loading':
        body.createDiv({ cls: 'hakdoc-agent-loading', text: t('loading'), attr: { role: 'status' } });
        break;
      case 'unreachable':
        textButton(message('lucide-cloud-off', 'state.unreachable.title', 'state.unreachable.body'), t('retry'), { icon: 'lucide-rotate-cw', cls: 'mod-cta' }).addEventListener('click', () => {
          void this.store.refreshStatus();
          void this.store.refreshSessions();
        });
        break;
      case 'disabled': {
        const actions = message('lucide-power-off', 'state.disabled.title', 'state.disabled.body');
        textButton(actions, t('open-settings'), { icon: 'lucide-settings', cls: 'mod-cta' }).addEventListener('click', () => this.host.openSettings('agent'));
        break;
      }
      case 'storage':
        message('lucide-hard-drive', 'state.storage.title', 'state.storage.body');
        break;
      case 'setup':
        this.setup = new SetupScreen(body, this.store, this.host, { showExternal: () => this.showExternal() });
        break;
      case 'welcome':
        this.buildWelcome(body);
        break;
      case 'list':
        body.createDiv('hakdoc-agent-list');
        break;
      case 'session':
        if (!ready) body.createDiv({ cls: 'hakdoc-agent-loading', text: t('loading'), attr: { role: 'status' } });
        else {
          this.transcript = new TranscriptView(body, body, this.host, {
            approve: (change) => void this.decide(change, { decision: 'approve' }),
            approveAll: (change) => void this.decide(change, { decision: 'approve', applyToTurn: true }),
            reject: (change) => void this.reject(change),
            undoChange: (change, force) => void this.undoChange(change, force),
            undoTurn: (turn, force) => void this.undoTurn(turn, force),
            // The logged text of a preset request is already expanded; sent with the command again,
            // the server would put the preset in front a second time.
            retry: (turn) => void this.send(turn.userText, this.retryContext(turn), turn.userText === '' ? turn.command : undefined),
            resume: () => void this.send('', this.composer.context(), 'resume'),
            newChat: () => this.newChat(),
          });
        }
        break;
    }
  }

  private buildWelcome(body: HTMLElement): void {
    const el = body.createDiv('hakdoc-agent-welcome');
    setIcon(el.createDiv({ cls: 'hakdoc-agent-message-icon', attr: { 'aria-hidden': 'true' } }), 'lucide-bot');
    el.createEl('h2', { cls: 'hakdoc-agent-message-title', text: t('welcome.title') });
    el.createEl('p', { cls: 'hakdoc-agent-muted', text: t('welcome.body') });
    const tries = el.createDiv('hakdoc-agent-tries');
    const suggestion = (label: StringKey, icon: string, run: () => void): void => {
      textButton(tries, t(label), { icon, cls: 'hakdoc-agent-try' }).addEventListener('click', run);
    };
    suggestion('welcome.try.note', 'lucide-list', () => {
      if (this.host.activeNote()) void this.sendCommand('summarize');
      else this.fillComposer(t('welcome.try.note'));
    });
    suggestion('welcome.try.links', 'lucide-link', () => {
      if (this.host.activeNote()) void this.sendCommand('links');
      else this.fillComposer(t('welcome.try.links'));
    });
    suggestion('welcome.try.daily', 'lucide-calendar-days', () => this.fillComposer(t('welcome.try.daily')));
    el.createEl('p', { cls: 'hakdoc-agent-privacy' });
    this.updateWelcome();
  }

  /** Where the notes go depends on the provider chosen for the chat that is about to start. */
  private updateWelcome(): void {
    const el = this.bodyEl.querySelector<HTMLElement>('.hakdoc-agent-welcome .hakdoc-agent-privacy');
    if (!el) return;
    const status = this.store.status;
    const providers = configuredProviders(status);
    const provider = providers.find((item) => item.id === (this.draftProvider ?? status?.provider)) ?? providers[0];
    const privacy = providerPrivacy(provider, 'welcome');
    if (el.textContent !== privacy) el.setText(privacy);
    el.toggleClass('hakdoc-agent-hidden', privacy === '');
    // A provider without a model name (a local server whose model was never named) cannot answer.
    const missing = !!provider && !provider.model;
    let notice = this.bodyEl.querySelector<HTMLElement>('.hakdoc-agent-welcome .hakdoc-agent-inline-error');
    if (missing && !notice) {
      notice = createDiv({ cls: 'hakdoc-agent-inline-error', attr: { role: 'alert' } });
      notice.createSpan({ text: t('welcome.no-model') });
      textButton(notice, t('open-settings'), { icon: 'lucide-settings' }).addEventListener('click', () => this.host.openSettings('agent'));
      el.before(notice);
    } else if (!missing && notice) {
      notice.remove();
    }
  }

  private fillComposer(text: string): void {
    this.composer.setText(text);
    this.composer.focus();
  }

  private renderList(): void {
    const container = this.bodyEl.querySelector<HTMLElement>('.hakdoc-agent-list');
    if (!container) return;
    const { chats, externalSessions } = this.store;
    const signature = JSON.stringify([this.store.sessionsState, this.sessionId, this.store.sessions.map((session) => [session.id, session.title, session.updatedAt, session.running, session.archived])]);
    if (signature === this.listSignature) return;
    this.listSignature = signature;
    const focusedId = container.contains(document.activeElement) ? (document.activeElement as HTMLElement).closest('[data-session-id]')?.getAttribute('data-session-id') : null;
    container.empty();

    const group = (title: string, sessions: SessionSummary[], emptyText: string | null, external: boolean): void => {
      if (sessions.length === 0 && emptyText === null) return;
      const section = container.createEl('section', { cls: 'hakdoc-agent-list-group' });
      section.createEl('h3', { cls: 'hakdoc-agent-list-heading', text: title });
      if (sessions.length === 0) {
        section.createEl('p', { cls: 'hakdoc-agent-muted', text: emptyText ?? '' });
        return;
      }
      const list = section.createEl('ul', { cls: 'hakdoc-agent-list-items' });
      for (const session of sessions) {
        const item = list.createEl('li', { cls: 'hakdoc-agent-list-item', attr: { 'data-session-id': session.id } });
        item.toggleClass('is-active', session.id === this.sessionId);
        const row = item.createEl('button', { cls: 'hakdoc-agent-list-row', attr: { type: 'button', ...(session.id === this.sessionId ? { 'aria-current': 'true' } : {}) } });
        setIcon(row.createSpan({ cls: 'hakdoc-agent-list-icon', attr: { 'aria-hidden': 'true' } }), external ? 'lucide-plug' : 'lucide-message-square');
        const text = row.createSpan('hakdoc-agent-list-text');
        text.createSpan({ cls: 'hakdoc-agent-list-title', text: session.title || t('bar.untitled'), attr: { dir: 'auto' } });
        const meta = text.createSpan('hakdoc-agent-list-meta');
        meta.createSpan({ text: shortTime(session.updatedAt) });
        if (session.running) meta.createSpan({ cls: 'hakdoc-agent-badge mod-running', text: t('list.running') });
        if (session.archived && !external) meta.createSpan({ cls: 'hakdoc-agent-badge', text: t('list.archived') });
        row.addEventListener('click', () => this.openSession(session.id));
        const remove = iconButton(item, 'lucide-trash-2', `${t('list.delete')}: ${session.title || t('bar.untitled')}`, 'hakdoc-agent-list-delete');
        remove.disabled = session.running;
        remove.addEventListener('click', () => void this.deleteSession(session));
      }
    };

    if (this.store.sessionsState === 'loading' || this.store.sessionsState === 'idle') {
      container.createDiv({ cls: 'hakdoc-agent-loading', text: t('loading'), attr: { role: 'status' } });
      return;
    }
    // Without a model there are no chats to speak of; the list then is about the outside agents.
    if (this.store.configured || chats.length > 0) group(t('list.chats'), chats, t('list.empty'), false);
    group(t('external.group'), externalSessions, this.store.configured ? null : t('external.empty'), true);
    if (focusedId) container.querySelector<HTMLElement>(`[data-session-id="${focusedId}"] .hakdoc-agent-list-row`)?.focus();
  }

  private renderComposer(screen: Screen): void {
    const follower = this.follower;
    const visible = (screen === 'welcome' || screen === 'session') && this.canSend();
    this.composer.el.toggleClass('hakdoc-agent-hidden', !visible);
    this.el.toggleClass('has-composer', visible);
    if (!visible) return;
    const running = !!follower && (follower.running || !!follower.detail?.running);
    const providers = follower ? [] : configuredProviders(this.store.status);
    this.composer.update({
      running,
      blocked: this.sending || !this.store.online || (!!follower && !follower.caughtUp),
      writeMode: this.currentMode(),
      modeLocked: running || this.sending,
      error: this.sendError,
      providers,
      provider: this.draftProvider ?? this.store.status?.provider ?? null,
    });
  }

  private showMenu(anchor: HTMLElement): void {
    const follower = this.follower;
    const entries = [];
    if (follower && this.sessionId && !this.listOpen) {
      const id = this.sessionId;
      const title = follower.detail?.title ?? '';
      if (!follower.external) {
        entries.push({
          title: t('bar.rename'),
          icon: 'lucide-pencil',
          onClick: () => {
            void this.host.prompt({ title: t('list.rename.title'), value: title, confirm: t('list.rename.confirm') }).then((value) => {
              if (value) this.store.renameSession(id, value).catch((error: unknown) => this.host.notice(t('change.error', { message: toFailure(error).message })));
            });
          },
        });
      }
      const summary = this.store.sessions.find((session) => session.id === id);
      entries.push({ title: t('bar.delete'), icon: 'lucide-trash-2', warning: true, onClick: () => void this.deleteSession(summary ?? { id, title, running: follower.running }) });
    }
    const placement = this.options.placement?.();
    // On a phone a tab is the whole screen; the drawer is the sidebar.
    if (placement) entries.push({ title: placement.inSidebar ? t('menu.open-tab') : t('menu.open-side'), icon: placement.inSidebar ? 'lucide-panel-top' : 'lucide-panel-right', onClick: () => placement.move() });
    entries.push({ title: t('bar.connect'), icon: 'lucide-plug', onClick: () => this.host.openSettings('agent', 'connect') });
    entries.push({ title: t('bar.settings'), icon: 'lucide-settings', onClick: () => this.host.openSettings('agent') });
    this.host.menu(anchor, entries);
  }

  /** The newest record of what outside agents changed. */
  private showExternal(): void {
    const newest = this.store.externalSessions[0];
    if (newest) this.openSession(newest.id);
    else this.toggleList();
  }

  // ------------------------------------------------------------ actions

  private retryContext(turn: TurnView): TurnContext {
    // The selection's text is not kept in the log, so a retry goes without it.
    const context: TurnContext = { localTime: localIsoTime() };
    if (turn.context.activeFile && this.host.noteExists(turn.context.activeFile) && !this.hidden(turn.context.activeFile)) context.activeFile = turn.context.activeFile;
    const mentions = (turn.context.mentions ?? []).filter((path) => this.host.noteExists(path) && !this.hidden(path));
    if (mentions.length > 0) context.mentions = mentions;
    if (turn.context.timeZone) context.timeZone = turn.context.timeZone;
    return context;
  }

  /** `fromComposer`: the text is the message box's, which is cleared once the server has it. */
  private async send(text: string, context: TurnContext, command?: string, fromComposer: boolean = false): Promise<void> {
    if (this.sending || !this.canSend()) return;
    this.sending = true;
    this.sendError = null;
    this.flush();
    try {
      // The server works on what is on disk: write what the editors still hold first.
      await this.host.flushSaves();
      let follower = this.follower;
      if (!follower) {
        follower = await this.store.createSession({ writeMode: this.currentMode(), ...(this.draftProvider ? { provider: this.draftProvider } : {}) });
        this.sessionId = follower.id;
        this.follower = follower.retain();
        this.draftMode = null;
        this.options.onSessionChange?.(follower.id);
      }
      await this.store.api.sendTurn(follower.id, { text, ...(command ? { command } : {}), context });
      if (fromComposer) this.composer.sent();
    } catch (error) {
      const failure = toFailure(error);
      const key = failure.code ? SEND_ERRORS[failure.code] : undefined;
      this.sendError = key ? t(key) : t('composer.error.other', { message: failure.message });
      if (failure.code === 'EAGENT_NO_KEY') void this.store.refreshStatus();
    }
    this.sending = false;
    this.flush();
  }

  private setWriteMode(mode: WriteMode): void {
    const follower = this.follower;
    if (!follower) {
      this.draftMode = mode;
      this.flush();
      return;
    }
    this.store.setWriteMode(follower.id, mode).catch((error: unknown) => {
      const failure = toFailure(error);
      this.host.notice(failure.code === 'EAGENT_BUSY' ? t('composer.mode.busy') : t('change.error', { message: failure.message }));
    });
  }

  private card(id: string, patch: ChangeCardUi): void {
    this.cards.set(id, { ...this.cards.get(id), ...patch });
    this.flush();
  }

  private async decide(change: Change, decision: DecisionRequest): Promise<void> {
    this.card(change.id, { busy: true, message: '' });
    try {
      const result = await this.store.api.decide(change.id, decision);
      this.card(change.id, { busy: false, message: result.status === 'failed' && result.error ? t('change.error', { message: result.error }) : '' });
    } catch (error) {
      const failure = toFailure(error);
      this.card(change.id, { busy: false, message: failure.code === 'EAGENT_NOT_PENDING' ? t('change.decided-elsewhere') : t('change.error', { message: failure.message }) });
      void this.follower?.refreshDetail();
    }
  }

  private async reject(change: Change): Promise<void> {
    const note = await this.host.prompt({ title: t('change.reject.title'), placeholder: t('change.reject.placeholder'), confirm: t('change.reject.confirm'), multiline: true, allowEmpty: true });
    if (note === null) return;
    await this.decide(change, { decision: 'reject', ...(note ? { note } : {}) });
  }

  private async undoChange(change: Change, force: boolean): Promise<void> {
    this.card(change.id, { busy: true, message: '' });
    try {
      const result = await this.store.api.undoChange(change.id, force);
      const blocked = result.conflicts.length > 0;
      this.card(change.id, {
        busy: false,
        conflict: blocked,
        message: blocked ? t('change.undo.conflict', { paths: result.conflicts.map((conflict) => conflict.path).join(', ') }) : '',
      });
    } catch (error) {
      this.card(change.id, { busy: false, message: t('change.error', { message: toFailure(error).message }) });
    }
  }

  private async undoTurn(turn: TurnView, force: boolean): Promise<void> {
    const set = (patch: TurnUi): void => {
      this.turns.set(turn.id, { ...this.turns.get(turn.id), ...patch });
      this.flush();
    };
    set({ busy: true, message: '' });
    try {
      const result = await this.store.api.undoTurn(turn.id, force);
      const blocked = result.conflicts.length > 0;
      set({ busy: false, conflict: blocked, message: blocked ? t('change.undo.conflict', { paths: result.conflicts.map((conflict) => conflict.path).join(', ') }) : '' });
    } catch (error) {
      set({ busy: false, message: t('change.error', { message: toFailure(error).message }) });
    }
  }

  private async deleteSession(session: Pick<SessionSummary, 'id' | 'title' | 'running'>): Promise<void> {
    const confirmed = await this.host.confirm({ title: t('list.delete.title'), body: t('list.delete.body'), confirm: t('list.delete.confirm'), warning: true });
    if (!confirmed) return;
    try {
      if (session.id === this.sessionId) {
        this.follower?.release();
        this.follower = null;
        this.sessionId = null;
        this.options.onSessionChange?.(null);
      }
      await this.store.deleteSession(session.id);
    } catch (error) {
      const failure = toFailure(error);
      this.host.notice(failure.code === 'EAGENT_BUSY' ? t('composer.error.busy') : t('change.error', { message: failure.message }));
    }
    this.flush();
  }
}
