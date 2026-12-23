// "Connect your agents": the MCP address and token, and ready-to-paste setup for common clients.
// The token is shown only after the owner reveals it and lives only in this object's memory: it is
// never written to plugin options (a vault file) or to localStorage.
import type { McpInfo } from '@shared/agent/protocol.ts';
import { mcpEndpointUrl } from '../../server/agent-api';
import type { AgentHost } from './host';
import { connectSnippets, maskedSnippets, TOKEN_MASK, type ConnectSnippets } from './snippets';
import { toFailure, type AgentApiLike, type LoadState } from './store';
import { t } from './strings';
import { codeBlock, copyButton, disclosure, iconButton, textButton } from './ui';

export interface ConnectOptions {
  /** The address the owner reaches the app at; the page's own origin by default. */
  origin?: string;
  /** Leave out the heading and the introduction (the surrounding screen has said it already). */
  bare?: boolean;
}

export class ConnectSection {
  readonly el: HTMLElement;
  info: McpInfo | null = null;
  state: LoadState = 'idle';
  revealed = false;
  private rotating = false;
  private readonly api: Pick<AgentApiLike, 'mcp' | 'rotateMcpToken'>;
  private readonly host: AgentHost;
  private readonly options: ConnectOptions;
  /** Which client sections are open; survives the re-render after "reveal". */
  private readonly openSections = new Set<keyof ConnectSnippets>(['claudeCode']);

  constructor(parent: HTMLElement, api: Pick<AgentApiLike, 'mcp' | 'rotateMcpToken'>, host: AgentHost, options: ConnectOptions = {}) {
    this.el = parent.createDiv('hakdoc-agent-connect');
    this.api = api;
    this.host = host;
    this.options = options;
    this.render();
  }

  async load(): Promise<void> {
    this.state = 'loading';
    this.render();
    try {
      this.info = await this.api.mcp();
      this.state = 'ready';
    } catch {
      this.state = 'error';
    }
    this.render();
  }

  private get url(): string {
    if (!this.info) return '';
    const origin = this.options.origin ?? (typeof location !== 'undefined' && /^https?:/.test(location.origin) ? location.origin : undefined);
    return mcpEndpointUrl(this.info, origin);
  }

  private async rotate(): Promise<void> {
    const confirmed = await this.host.confirm({ title: t('connect.rotate.title'), body: t('connect.rotate.body'), confirm: t('connect.rotate.confirm'), warning: true });
    if (!confirmed || this.rotating) return;
    this.rotating = true;
    this.render();
    try {
      this.info = await this.api.rotateMcpToken();
      this.host.notice(t('connect.rotate.done'));
    } catch (error) {
      this.host.notice(t('connect.rotate.failed', { message: toFailure(error).message }));
    }
    this.rotating = false;
    this.render();
  }

  render(): void {
    const { el } = this;
    // Re-rendering must not move the keyboard focus off the control that caused it.
    const focused = el.ownerDocument.activeElement instanceof HTMLElement && el.contains(el.ownerDocument.activeElement) ? el.ownerDocument.activeElement.getAttribute('data-focus-key') : null;
    el.empty();
    if (!this.options.bare) {
      el.createEl('h3', { cls: 'hakdoc-agent-connect-heading', text: t('connect.heading') });
      el.createEl('p', { cls: 'hakdoc-agent-muted', text: t('connect.intro') });
    }
    if (this.state === 'idle' || this.state === 'loading') {
      el.createEl('p', { cls: 'hakdoc-agent-muted', text: t('connect.loading'), attr: { role: 'status' } });
      return;
    }
    if (this.state === 'error' || !this.info) {
      const failed = el.createDiv({ cls: 'hakdoc-agent-inline-error', attr: { role: 'alert' } });
      failed.createSpan({ text: t('connect.failed') });
      textButton(failed, t('retry'), { icon: 'lucide-rotate-cw' }).addEventListener('click', () => void this.load());
      return;
    }
    const info = this.info;
    if (!info.enabled) {
      el.createEl('p', { cls: 'hakdoc-agent-callout', text: t('connect.off') });
      return;
    }

    const url = this.url;
    const real = connectSnippets(url, info.token);
    const shown = this.revealed ? real : maskedSnippets(url);

    const rows = el.createDiv('hakdoc-agent-connect-rows');

    const address = rows.createDiv('hakdoc-agent-connect-row');
    address.createDiv({ cls: 'hakdoc-agent-connect-label', text: t('connect.address') });
    const addressValue = address.createDiv('hakdoc-agent-connect-value');
    const addressCode = addressValue.createEl('code', { cls: 'hakdoc-agent-connect-code', attr: { dir: 'ltr', 'data-field': 'address' } });
    // A narrow pane wraps the address after a slash of its path ("…:14813/" over "mcp"), not
    // inside a word; the text, and so what is selected and copied, stays the same.
    url.split(/(?<=[^/]\/)(?=[^/])/).forEach((part, index) => {
      if (index > 0) addressCode.createEl('wbr');
      addressCode.appendChild(addressCode.ownerDocument.createTextNode(part));
    });
    copyButton(addressValue, this.host, () => url, t('connect.address.copy'), true);

    const token = rows.createDiv('hakdoc-agent-connect-row');
    token.createDiv({ cls: 'hakdoc-agent-connect-label', text: t('connect.token') });
    const tokenValue = token.createDiv('hakdoc-agent-connect-value');
    tokenValue.createEl('code', {
      cls: 'hakdoc-agent-connect-code',
      text: this.revealed ? info.token : TOKEN_MASK,
      attr: { dir: 'ltr', 'data-field': 'token', ...(this.revealed ? {} : { 'aria-label': t('connect.masked') }) },
    });
    const reveal = iconButton(tokenValue, this.revealed ? 'lucide-eye-off' : 'lucide-eye', this.revealed ? t('connect.token.hide') : t('connect.token.reveal'));
    reveal.setAttribute('aria-pressed', String(this.revealed));
    reveal.setAttribute('data-focus-key', 'reveal');
    reveal.addEventListener('click', () => {
      this.revealed = !this.revealed;
      this.render();
    });
    copyButton(tokenValue, this.host, () => info.token, t('connect.token.copy'), true);
    token.createDiv({ cls: 'hakdoc-agent-connect-desc', text: info.tokenSource === 'env' ? `${t('connect.token.desc')} ${t('connect.token.env')}` : t('connect.token.desc') });
    const rotate = textButton(token, t('connect.token.rotate'), { icon: 'lucide-refresh-cw', cls: 'hakdoc-agent-connect-rotate' });
    rotate.setAttribute('data-focus-key', 'rotate');
    rotate.disabled = info.tokenSource === 'env' || this.rotating;
    rotate.addEventListener('click', () => void this.rotate());

    const access = rows.createDiv('hakdoc-agent-connect-row');
    access.createDiv({ cls: 'hakdoc-agent-connect-label', text: t('connect.access') });
    access.createDiv({ cls: 'hakdoc-agent-connect-value hakdoc-agent-connect-access', text: info.writes ? t('connect.access.write') : t('connect.access.read'), attr: { 'data-field': 'access' } });

    const client = (key: keyof ConnectSnippets, title: string, desc: string, copyLabel: string, note?: string): void => {
      const section = disclosure(el, title, this.openSections.has(key), 'hakdoc-agent-connect-client');
      section.el.setAttribute('data-client', key);
      section.el.addEventListener('toggle', () => {
        if (section.el.open) this.openSections.add(key);
        else this.openSections.delete(key);
      });
      section.bodyEl.createEl('p', { cls: 'hakdoc-agent-muted', text: desc });
      // Copy always yields the working text, whether or not the token is on screen.
      codeBlock(section.bodyEl, this.host, shown[key], () => real[key], title, copyLabel);
      if (note) section.bodyEl.createEl('p', { cls: 'hakdoc-agent-faint', text: note });
    };
    client('claudeCode', t('connect.claude-code'), t('connect.claude-code.desc'), t('connect.claude-code.copy'), t('connect.claude-code.note'));
    client('json', t('connect.json'), t('connect.json.desc'), t('connect.json.copy'));
    client('claudeDesktop', t('connect.desktop'), t('connect.desktop.desc'), t('connect.desktop.copy'), t('connect.desktop.note'));

    el.createEl('p', { cls: 'hakdoc-agent-privacy', text: t('connect.privacy') });

    if (focused) el.querySelector<HTMLElement>(`[data-focus-key="${focused}"]`)?.focus();
  }
}
