// The first screen a new owner sees: no model is configured on the server. It explains, in a few
// plain sentences, the three ways to get an agent, and makes the one that needs no key usable in place.
import { setIcon } from '@obsidian';
import type { SetupOption } from '@shared/agent/protocol.ts';
import { ConnectSection } from './connect';
import type { AgentHost } from './host';
import type { AgentStore } from './store';
import { t, type StringKey } from './strings';
import { codeBlock, disclosure, textButton } from './ui';

export interface SetupCallbacks {
  /** Show what outside agents changed (the newest record). */
  showExternal(): void;
}

export class SetupScreen {
  readonly el: HTMLElement;
  private readonly store: AgentStore;
  private readonly host: AgentHost;
  private readonly callbacks: SetupCallbacks;
  private connect: ConnectSection | null = null;
  private readonly optionsEl: HTMLElement;
  private readonly recentEl: HTMLElement;
  private readonly checkEl: HTMLButtonElement;
  private readonly checkNoteEl: HTMLElement;
  private optionsSignature = '';
  private checking = false;

  constructor(parent: HTMLElement, store: AgentStore, host: AgentHost, callbacks: SetupCallbacks) {
    this.store = store;
    this.host = host;
    this.callbacks = callbacks;
    this.el = parent.createDiv('hakdoc-agent-setup');

    const intro = this.el.createDiv('hakdoc-agent-setup-intro');
    setIcon(intro.createDiv({ cls: 'hakdoc-agent-setup-mark', attr: { 'aria-hidden': 'true' } }), 'lucide-bot');
    intro.createEl('h2', { cls: 'hakdoc-agent-setup-title', text: t('setup.title') });
    intro.createEl('p', { cls: 'hakdoc-agent-setup-lead', text: t('setup.lead') });

    const routes = this.el.createEl('ol', { cls: 'hakdoc-agent-routes' });

    // 1. An agent of the owner's own, over MCP: the only route that needs nothing on the server.
    const own = this.route(routes, 'own', 'lucide-plug', 'setup.badge.nokey', this.serverOption('mcp')?.title || t('setup.own.title'), t('setup.own.body'));
    const ownDetails = disclosure(own, t('setup.own.action'), false, 'hakdoc-agent-route-details');
    ownDetails.el.addEventListener('toggle', () => {
      if (!ownDetails.el.open || this.connect) return;
      // The token is fetched only when the owner asks for the connection details.
      this.connect = new ConnectSection(ownDetails.bodyEl, store.api, host, { bare: true });
      void this.connect.load();
      ownDetails.bodyEl.createEl('p', { cls: 'hakdoc-agent-faint', text: t('setup.own.changes') });
    });
    this.recentEl = own.createDiv('hakdoc-agent-route-recent');

    // 2. A model for the built-in chat: a key, or a local model's address, in the server's environment.
    const server = this.route(routes, 'server', 'lucide-key-round', 'setup.badge.key', t('setup.server.title'), t('setup.server.body'));
    const serverDetails = disclosure(server, t('setup.server.action'), false, 'hakdoc-agent-route-details');
    this.optionsEl = serverDetails.bodyEl.createDiv('hakdoc-agent-setup-steps');
    const check = serverDetails.bodyEl.createDiv('hakdoc-agent-setup-check');
    this.checkEl = textButton(check, t('setup.server.check'), { icon: 'lucide-rotate-cw', cls: 'mod-cta' });
    this.checkEl.addEventListener('click', () => void this.checkAgain());
    this.checkNoteEl = check.createDiv({ cls: 'hakdoc-agent-faint', attr: { role: 'status' } });

    // 3. A community plugin with its own chat and its own key.
    const plugin = this.route(routes, 'plugin', 'lucide-blocks', 'setup.badge.plugin', t('setup.plugin.title'), t('setup.plugin.body'));
    textButton(plugin, t('setup.plugin.action'), { icon: 'lucide-arrow-right' }).addEventListener('click', () => host.openSettings('community-plugins'));

    this.el.createEl('p', { cls: 'hakdoc-agent-privacy', text: t('setup.privacy') });
    this.update();
  }

  /** The server's own description of a route, when it sent one. */
  private serverOption(id: SetupOption['id']): SetupOption | undefined {
    return this.store.status?.setup?.options?.find((option) => option.id === id);
  }

  private route(parent: HTMLElement, id: string, icon: string, badge: StringKey, title: string, body: string): HTMLElement {
    const item = parent.createEl('li', { cls: 'hakdoc-agent-route', attr: { 'data-route': id } });
    const head = item.createDiv('hakdoc-agent-route-head');
    setIcon(head.createSpan({ cls: 'hakdoc-agent-route-icon', attr: { 'aria-hidden': 'true' } }), icon);
    head.createEl('h3', { cls: 'hakdoc-agent-route-title', text: title });
    head.createSpan({ cls: `hakdoc-agent-badge mod-${id}`, text: t(badge) });
    item.createEl('p', { cls: 'hakdoc-agent-route-body', text: body });
    return item;
  }

  private async checkAgain(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.checkEl.disabled = true;
    this.checkNoteEl.setText(t('setup.server.checking'));
    await this.store.refreshStatus();
    this.checking = false;
    this.checkEl.disabled = false;
    // With a model configured the pane leaves this screen by itself.
    this.checkNoteEl.setText(this.store.status?.keyConfigured ? '' : t('setup.server.still'));
  }

  /** The status or the session list changed. */
  update(): void {
    this.renderOptions();
    const external = this.store.externalSessions;
    const signature = String(external.length);
    if (this.recentEl.dataset.signature !== signature) {
      this.recentEl.dataset.signature = signature;
      this.recentEl.empty();
      if (external.length > 0) {
        textButton(this.recentEl, t('setup.own.recent'), { icon: 'lucide-history' }).addEventListener('click', () => this.callbacks.showExternal());
      }
    }
  }

  private renderOptions(): void {
    const setup = this.store.status?.setup;
    const signature = JSON.stringify(setup ?? null);
    if (signature === this.optionsSignature) return;
    this.optionsSignature = signature;
    const el = this.optionsEl;
    el.empty();
    const file = setup?.file ?? '~/hakdoc/.env';
    const apply = setup?.apply ?? 'docker compose up -d';
    // What the server says about each route; an older server names only the Claude API route.
    const options: SetupOption[] = (setup?.options ?? []).filter((option) => option.id !== 'mcp');
    if (options.length === 0 && setup) options.push({ id: 'anthropic', title: t('setup.server.fallback.anthropic'), lines: [`${setup.envVar}=<your key>`], note: '' });

    const steps = el.createEl('ol', { cls: 'hakdoc-agent-steps' });
    const first = steps.createEl('li');
    first.createEl('p', { text: t('setup.server.step1', { file }) });
    for (const option of options) {
      const optionEl = first.createDiv({ cls: 'hakdoc-agent-setup-option', attr: { 'data-option': option.id } });
      optionEl.createEl('h4', { cls: 'hakdoc-agent-setup-option-title', text: option.title });
      if (option.lines.length > 0) {
        const text = option.lines.join('\n');
        codeBlock(optionEl, this.host, text, () => text, option.title, `${t('copy')}: ${option.title}`);
      }
      if (option.note) optionEl.createEl('p', { cls: 'hakdoc-agent-muted', text: option.note });
    }
    const second = steps.createEl('li');
    second.createEl('p', { text: t('setup.server.step2') });
    codeBlock(second, this.host, apply, () => apply, t('setup.server.step2'), `${t('copy')}: ${apply}`);
    steps.createEl('li').createEl('p', { text: t('setup.server.step3') });
  }
}
