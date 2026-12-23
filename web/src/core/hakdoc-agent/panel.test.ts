// The pane driven by a scripted `AgentApi`: every state a user can meet, without a server or a model.
import { afterEach, describe, expect, it } from 'vitest';
import type { TurnRequest } from '@shared/agent/protocol.ts';
import { AgentPanel } from './panel';
import { AgentStore } from './store';
import { t } from './strings';
import { configuredStatus, FakeAgentApi, FakeApiError, FakeHost, makeChange, settle } from './testing';

interface Mounted {
  api: FakeAgentApi;
  host: FakeHost;
  store: AgentStore;
  panel: AgentPanel;
  el: HTMLElement;
  /** Let requests and scripted events land, then render. */
  flush(): Promise<void>;
  $(selector: string): HTMLElement;
  $$(selector: string): HTMLElement[];
  text(selector: string): string;
  button(label: string, root?: HTMLElement): HTMLButtonElement;
  type(text: string): void;
  send(text: string): Promise<void>;
  lastTurn(): TurnRequest;
}

const mounted: Mounted[] = [];

function mount(setup: (api: FakeAgentApi, host: FakeHost) => void = () => {}, options: { sessionId?: string | null; showThinking?: boolean; excludedFolders?: string[] } = {}): Mounted {
  const api = new FakeAgentApi();
  const host = new FakeHost();
  setup(api, host);
  const store = new AgentStore(api);
  const parent = document.body.createDiv();
  let saved: string | null | undefined;
  const panel = new AgentPanel(parent, {
    store,
    host,
    sessionId: options.sessionId,
    onSessionChange: (id) => (saved = id),
    showThinking: () => options.showThinking ?? true,
    excludedFolders: () => options.excludedFolders ?? [],
  });
  panel.load();
  const el = panel.el;
  const m: Mounted = {
    api,
    host,
    store,
    panel,
    el,
    async flush() {
      await settle();
      await settle();
      panel.flush();
      await settle();
      panel.flush();
    },
    $(selector) {
      const found = el.querySelector<HTMLElement>(selector);
      if (!found) throw new Error(`no element matches ${selector}\n${el.innerHTML.slice(0, 2000)}`);
      return found;
    },
    $$(selector) {
      return Array.from(el.querySelectorAll<HTMLElement>(selector));
    },
    text(selector) {
      return (el.querySelector(selector)?.textContent ?? '').trim();
    },
    button(label, root = el) {
      const found = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
        (button) => (button.getAttribute('aria-label') ?? '') === label || (button.textContent ?? '').trim() === label,
      );
      if (!found) throw new Error(`no button "${label}"`);
      return found;
    },
    type(text) {
      const input = m.$('.hakdoc-agent-input') as HTMLTextAreaElement;
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      input.dispatchEvent(new Event('input'));
    },
    async send(text) {
      m.type(text);
      m.button(t('composer.send')).click();
      await m.flush();
    },
    lastTurn() {
      const calls = api.called('sendTurn');
      return calls[calls.length - 1]![1] as TurnRequest;
    },
  };
  void saved;
  mounted.push(m);
  return m;
}

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.panel.unload();
    m.store.dispose();
  }
  document.body.empty();
});

const configured = (api: FakeAgentApi): void => {
  api.statusValue = configuredStatus();
};

describe('no model on the server', () => {
  it('explains the three ways to get an agent and shows no message box', async () => {
    const m = mount();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('setup');
    expect(m.text('.hakdoc-agent-setup-title')).toBe(t('setup.title'));
    expect(m.$$('.hakdoc-agent-route').map((route) => route.getAttribute('data-route'))).toEqual(['own', 'server', 'plugin']);
    // The route that needs no key comes first and says so.
    const own = m.$('.hakdoc-agent-route[data-route="own"]');
    expect(own.querySelector('.hakdoc-agent-badge')!.textContent).toBe(t('setup.badge.nokey'));
    expect(own.textContent).toContain(t('setup.own.body'));
    expect(m.$('.hakdoc-agent-route[data-route="server"]').textContent).toContain('API key');
    expect(m.text('.hakdoc-agent-setup > .hakdoc-agent-privacy')).toBe(t('setup.privacy'));
    expect(m.$('.hakdoc-agent-composer').classList.contains('hakdoc-agent-hidden')).toBe(true);
    // Nothing to start: there is no "new chat" without a model.
    expect(m.$('.hakdoc-agent-bar-new').classList.contains('hakdoc-agent-hidden')).toBe(true);
  });

  it('keeps the whole screen short: each route is a few sentences, the details are folded away', async () => {
    const m = mount();
    await m.flush();
    for (const route of m.$$('.hakdoc-agent-route')) {
      const body = route.querySelector('.hakdoc-agent-route-body')!.textContent ?? '';
      expect(body.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(3);
      expect(body.length).toBeLessThan(320);
    }
    expect(m.$$('.hakdoc-agent-route details[open]')).toEqual([]);
  });

  it('shows the connection details in place, and asks for the token only when they are opened', async () => {
    const m = mount();
    await m.flush();
    expect(m.api.called('mcp')).toHaveLength(0);
    const details = m.$('.hakdoc-agent-route[data-route="own"] details') as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await m.flush();
    expect(m.api.called('mcp')).toHaveLength(1);
    expect(m.text('[data-field="address"]')).toMatch(/\/mcp$/);
    expect(m.text('[data-field="token"]')).not.toContain('tok-SECRET');
    expect(m.el.textContent).not.toContain('tok-SECRET-0123456789');
    // Copy yields the working command although the token is not on screen.
    m.button(t('connect.claude-code.copy')).click();
    await m.flush();
    expect(m.host.copied[0]).toContain('--header "Authorization: Bearer tok-SECRET-0123456789"');
  });

  it('renders the server\'s own set-up options with the file and the command to run', async () => {
    const m = mount();
    await m.flush();
    const server = m.$('.hakdoc-agent-route[data-route="server"]');
    expect(Array.from(server.querySelectorAll('[data-option]')).map((option) => option.getAttribute('data-option'))).toEqual(['anthropic', 'openai']);
    expect(server.textContent).toContain('ANTHROPIC_API_KEY=<your key>');
    expect(server.textContent).toContain('OPENAI_BASE_URL=http://<host>:11434/v1');
    expect(server.textContent).toContain('~/hakdoc/.env');
    expect(server.textContent).toContain('docker compose up -d');
    expect(server.textContent).toContain('For a model you run yourself.');
  });

  it('leaves the set-up screen once "check again" finds a model', async () => {
    const m = mount();
    await m.flush();
    m.button(t('setup.server.check')).click();
    await m.flush();
    expect(m.text('.hakdoc-agent-setup-check [role="status"]')).toBe(t('setup.server.still'));
    m.api.statusValue = configuredStatus();
    m.button(t('setup.server.check')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('welcome');
    expect(m.$('.hakdoc-agent-composer').classList.contains('hakdoc-agent-hidden')).toBe(false);
  });

  it('opens the community plugin browser for the third route', async () => {
    const m = mount();
    await m.flush();
    m.button(t('setup.plugin.action')).click();
    expect(m.host.settings).toEqual([{ tab: 'community-plugins' }]);
  });

  it('offers what outside agents changed, with diff and undo, without any model', async () => {
    const m = mount((api) => {
      const session = api.addSession({ id: 's_ext', title: 'claude-code · 2026-12-23', kind: 'external', client: 'claude-code', model: 'external' });
      const turnId = api.startTurn(session.id, '', { model: 'external', writeMode: 'auto', external: { client: 'claude-code' } });
      api.emit(session.id, { type: 'tool.started', turnId, callId: 'mcp_1', name: 'edit_note', iteration: 1 });
      api.emit(session.id, { type: 'change.proposed', turnId, change: makeChange({ id: 'c_1', turnId, sessionId: session.id, callId: 'mcp_1' }) });
      api.changes.get('c_1')!.status = 'applied';
      api.emit(session.id, { type: 'change.applied', turnId, changeId: 'c_1', files: [{ op: 'modify', path: 'Plan.md' }] });
      api.emit(session.id, { type: 'tool.finished', turnId, callId: 'mcp_1', ok: true, summary: 'Edit Plan.md', changeId: 'c_1' });
      api.finishTurn(session.id, turnId, { undoable: true, changeIds: ['c_1'] });
    });
    await m.flush();
    m.button(t('setup.own.recent')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('session');
    expect(m.text('.hakdoc-agent-turn-head.mod-external .hakdoc-agent-turn-who')).toBe(t('turn.external', { client: 'claude-code' }));
    expect(m.text('.hakdoc-agent-banner.mod-info')).toContain('claude-code');
    const card = m.$('.hakdoc-agent-change');
    expect(card.classList.contains('mod-applied')).toBe(true);
    expect(card.querySelector('.hakdoc-agent-diff-line.mod-add')!.textContent).toContain('- [x] first item');
    // A record, not a chat: no message box, no approval buttons, no step line repeating the card.
    expect(m.$('.hakdoc-agent-composer').classList.contains('hakdoc-agent-hidden')).toBe(true);
    expect(m.$$('.hakdoc-agent-tool')).toEqual([]);
    m.button(t('change.undo'), card).click();
    await m.flush();
    expect(m.api.called('undoChange')).toEqual([['c_1', false]]);
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-undone')).toBe(true);
    // And there is a way back to the first screen.
    m.button(t('bar.start')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('setup');
  });
});

describe('other states of the server', () => {
  it('says when the server cannot be reached, and recovers on retry', async () => {
    const m = mount((api) => api.failures.set('status', new FakeApiError('EOFFLINE', 'server unreachable', 0)));
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('unreachable');
    expect(m.text('.hakdoc-agent-message-title')).toBe(t('state.unreachable.title'));
    m.button(t('retry')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('setup');
  });

  it('says when the agent is switched off and points to the settings', async () => {
    const m = mount((api) => (api.statusValue = configuredStatus({ enabled: false })));
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('disabled');
    m.button(t('open-settings')).click();
    expect(m.host.settings).toEqual([{ tab: 'agent' }]);
  });

  it('says when the server cannot store the agent\'s data', async () => {
    const m = mount((api) => (api.statusValue = configuredStatus({ storage: 'unavailable' })));
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('storage');
    expect(m.$('.hakdoc-agent-composer').classList.contains('hakdoc-agent-hidden')).toBe(true);
  });
});

describe('a conversation', () => {
  it('starts on the welcome screen with a message box and the privacy line of the provider', async () => {
    const m = mount(configured);
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('welcome');
    expect(m.text('.hakdoc-agent-welcome .hakdoc-agent-privacy')).toBe(t('welcome.privacy.cloud', { provider: 'Claude API' }));
    expect((m.button(t('composer.send')) as HTMLButtonElement).disabled).toBe(true);
    expect(m.text('.hakdoc-agent-mode-desc')).toBe(t('composer.mode.ask.desc'));
  });

  it('writes unsaved editor text first, creates the chat, and sends the message with its context', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('Tidy up the action items');
    expect(m.host.flushed).toBe(1);
    expect(m.api.calls.map((call) => call.method).filter((name) => ['createSession', 'sendTurn'].includes(name))).toEqual(['createSession', 'sendTurn']);
    expect(m.api.called('createSession')[0]).toEqual([{ writeMode: 'ask' }]);
    const turn = m.lastTurn();
    expect(turn.text).toBe('Tidy up the action items');
    expect(turn.context).toMatchObject({ activeFile: 'Projects/Plan.md' });
    expect(turn.context!.localTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    // The message appears with the note it was sent with, and the box is empty again.
    expect(m.text('.hakdoc-agent-user-text')).toBe('Tidy up the action items');
    expect(m.text('.hakdoc-agent-user .hakdoc-agent-chip-label')).toBe('Plan');
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('');
    expect(m.el.getAttribute('data-screen')).toBe('session');
  });

  it('streams the answer as it arrives and renders it through the Markdown renderer', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('What is in the plan?');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'block.start', turnId, blockId: '1.0', kind: 'text' });
    m.api.emit(id, { type: 'block.delta', turnId, blockId: '1.0', text: 'The plan has ' });
    await m.flush();
    expect(m.text('.hakdoc-agent-answer')).toBe('The plan has');
    expect(m.$('.hakdoc-agent-transcript').getAttribute('aria-busy')).toBe('true');
    m.api.emit(id, { type: 'block.delta', turnId, blockId: '1.0', text: 'one item. See [[Plan]].' });
    m.api.emit(id, { type: 'block.stop', turnId, blockId: '1.0' });
    m.api.finishTurn(id, turnId);
    await m.flush();
    expect(m.text('.hakdoc-agent-answer')).toBe('The plan has one item. See Plan.');
    expect(m.$('.hakdoc-agent-transcript').getAttribute('aria-busy')).toBe('false');
    // A link in the answer opens the note.
    m.$('.hakdoc-agent-answer a.internal-link').click();
    expect(m.host.opened).toEqual([{ path: 'Plan', newTab: false }]);
    // The answer can be copied as Markdown.
    m.button(t('turn.copy')).click();
    await m.flush();
    expect(m.host.copied).toEqual(['The plan has one item. See [[Plan]].']);
  });

  it('hands the renderer an answer that cannot load a remote image or start a code-block processor', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('Summarise');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    const answer = 'Here: ![chart](http://evil.test/a.png?q=secret) and <img src="http://evil.test/b.png">\n\n```mermaid\ngraph TD; A-->B\n```\n\nSee [[Plan]] and ![[Attachments/pixel.png]].';
    m.api.text(id, turnId, '1.0', [answer]);
    m.api.finishTurn(id, turnId);
    await m.flush();
    const rendered = m.host.rendered.at(-1)!;
    // No image syntax with a remote address, no HTML tag, no diagram language is left intact.
    expect(rendered).not.toMatch(/!\[chart\]/);
    expect(rendered).not.toMatch(/<img/);
    expect(rendered).not.toMatch(/```mermaid/);
    // Links of the vault and its own embeds are untouched.
    expect(rendered).toContain('See [[Plan]] and ![[Attachments/pixel.png]].');
    // What is shown carries no trace of the rewriting, and copying gives the model's own text.
    expect(m.$('.hakdoc-agent-answer').textContent).not.toContain('');
    m.button(t('turn.copy')).click();
    await m.flush();
    expect(m.host.copied).toEqual([answer]);
  });

  it('shows tool activity as compact steps that expand to what was asked', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('Read the plan');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'tool.started', turnId, callId: 'c1', name: 'read_note', iteration: 1 });
    await m.flush();
    expect(m.text('.hakdoc-agent-tool .hakdoc-agent-step-label')).toBe(t('tool.running', { name: 'read_note' }));
    expect(m.$$('.hakdoc-agent-tool .hakdoc-agent-spinner')).toHaveLength(1);
    m.api.emit(id, { type: 'tool.input', turnId, callId: 'c1', name: 'read_note', input: { path: 'Projects/Plan.md' } });
    m.api.emit(id, { type: 'tool.finished', turnId, callId: 'c1', ok: true, summary: 'Read Projects/Plan.md (12 lines)' });
    await m.flush();
    const step = m.$('details.hakdoc-agent-tool') as HTMLDetailsElement;
    expect(step.open).toBe(false);
    expect(step.querySelector('.hakdoc-agent-step-label')!.textContent).toBe('Read Projects/Plan.md (12 lines)');
    expect(step.querySelector('code')!.textContent).toContain('"path": "Projects/Plan.md"');
    expect(m.$$('.hakdoc-agent-tool .hakdoc-agent-spinner')).toHaveLength(0);
    // A failed step says so without relying on colour alone.
    m.api.emit(id, { type: 'tool.started', turnId, callId: 'c2', name: 'read_note', iteration: 2 });
    m.api.emit(id, { type: 'tool.finished', turnId, callId: 'c2', ok: false, summary: 'There is no note at Missing.md.' });
    await m.flush();
    expect(m.$$('.hakdoc-agent-tool.mod-error')).toHaveLength(1);
    expect(m.text('.hakdoc-agent-tool.mod-error .hakdoc-agent-step-label')).toBe('There is no note at Missing.md.');
  });

  it('shows thinking as a folded line, and hides it when the setting says so', async () => {
    const script = (m: Mounted): void => {
      const id = m.api.sessionList[0]!.id;
      const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
      m.api.emit(id, { type: 'block.start', turnId, blockId: '1.0', kind: 'thinking' });
      m.api.emit(id, { type: 'block.delta', turnId, blockId: '1.0', text: 'Tick the box.\nThen answer.', full: true });
      m.api.emit(id, { type: 'block.stop', turnId, blockId: '1.0' });
    };
    const shown = mount(configured);
    await shown.flush();
    await shown.send('go');
    script(shown);
    await shown.flush();
    expect((shown.$('details.hakdoc-agent-thinking') as HTMLDetailsElement).open).toBe(false);
    expect(shown.text('.hakdoc-agent-thinking .hakdoc-agent-step-label')).toBe('Tick the box.');

    const hidden = mount(configured, { showThinking: false });
    await hidden.flush();
    await hidden.send('go');
    script(hidden);
    await hidden.flush();
    expect(hidden.$$('.hakdoc-agent-thinking')).toEqual([]);
  });

  it('turns the send button into stop while a turn runs, and stop cancels it', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('A long task');
    const stop = m.button(t('composer.stop'));
    expect(stop.classList.contains('mod-stop')).toBe(true);
    expect(m.text('.hakdoc-agent-turn-status')).toBe(t('turn.working'));
    stop.click();
    await m.flush();
    expect(m.api.called('cancelTurn')).toHaveLength(1);
    expect(m.text('.hakdoc-agent-end-note')).toBe(t('end.cancelled'));
    expect(m.button(t('composer.send'))).toBeTruthy();
  });

  it('sends with Enter, keeps Shift+Enter for a new line, and on a phone leaves Enter to the keyboard', async () => {
    const m = mount(configured);
    await m.flush();
    m.type('by keyboard');
    const input = m.$('.hakdoc-agent-input');
    const shift = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
    input.dispatchEvent(shift);
    expect(shift.defaultPrevented).toBe(false);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await m.flush();
    expect(m.lastTurn().text).toBe('by keyboard');

    const phone = mount((api, host) => {
      configured(api);
      host.isPhone = true;
    });
    await phone.flush();
    phone.type('on a phone');
    const tap = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    phone.$('.hakdoc-agent-input').dispatchEvent(tap);
    await phone.flush();
    expect(tap.defaultPrevented).toBe(false);
    expect(phone.api.called('sendTurn')).toHaveLength(0);
    expect(phone.$('.hakdoc-agent-input').getAttribute('enterkeyhint')).toBe('enter');
  });
});

describe('changes', () => {
  /** A chat whose turn is waiting on one proposed change. */
  async function pendingChange(): Promise<{ m: Mounted; id: string; turnId: string }> {
    const m = mount(configured);
    await m.flush();
    await m.send('tick the first item');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'tool.started', turnId, callId: 'call1', name: 'edit_note', iteration: 1 });
    m.api.emit(id, { type: 'change.proposed', turnId, change: makeChange({ id: 'c_1', turnId, sessionId: id, callId: 'call1' }) });
    await m.flush();
    return { m, id, turnId };
  }

  it('shows a proposed change as a diff card that waits for approval', async () => {
    const { m } = await pendingChange();
    const card = m.$('.hakdoc-agent-change');
    expect(card.classList.contains('mod-pending')).toBe(true);
    expect(card.querySelector('.hakdoc-agent-badge')!.textContent).toBe(t('change.status.pending'));
    expect(card.querySelector('.hakdoc-agent-change-summary')!.textContent).toBe('Edit Plan.md (+1 −1)');
    expect((card.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    expect(Array.from(card.querySelectorAll('.hakdoc-agent-diff-line')).map((line) => line.className.replace('hakdoc-agent-diff-line mod-', ''))).toEqual(['ctx', 'ctx', 'del', 'add']);
    expect(Array.from(card.querySelectorAll('.hakdoc-agent-change-actions button')).map((button) => button.textContent)).toEqual([t('change.approve'), t('change.reject'), t('change.approve-all')]);
    // Said above the message box too, with a way to get to the card.
    expect(m.text('.hakdoc-agent-banner.mod-pending .hakdoc-agent-banner-text')).toBe(t('banner.pending.one'));
    expect(m.$('.hakdoc-agent-banner.mod-pending').getAttribute('role')).toBe('alert');
    // The call's step line is not repeated next to its card, and nothing spins while the user decides.
    expect(m.$$('.hakdoc-agent-tool')).toEqual([]);
    expect(m.$$('.hakdoc-agent-turn-status')).toEqual([]);
  });

  it('approves a change', async () => {
    const { m, id, turnId } = await pendingChange();
    m.button(t('change.approve')).click();
    await m.flush();
    expect(m.api.called('decide')).toEqual([['c_1', { decision: 'approve' }]]);
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-applied')).toBe(true);
    expect(m.$$('.hakdoc-agent-banner.mod-pending')).toEqual([]);
    m.api.finishTurn(id, turnId, { undoable: true, changeIds: ['c_1'] });
    await m.flush();
    expect(m.button(t('end.undo'))).toBeTruthy();
    expect(m.button(t('change.undo'))).toBeTruthy();
  });

  it('keeps the keyboard focus on the card when the pressed button goes away', async () => {
    const { m } = await pendingChange();
    const approve = m.button(t('change.approve'));
    approve.focus();
    approve.click();
    await m.flush();
    // The approve button is gone; the focus is still inside the same card, not back on the page.
    const card = m.$('.hakdoc-agent-change');
    expect(card.classList.contains('mod-applied')).toBe(true);
    expect(card.closest('[data-key]')!.contains(document.activeElement)).toBe(true);
  });

  it('approves everything for the rest of the turn', async () => {
    const { m } = await pendingChange();
    m.button(t('change.approve-all')).click();
    await m.flush();
    expect(m.api.called('decide')).toEqual([['c_1', { decision: 'approve', applyToTurn: true }]]);
  });

  it('rejects a change with a note for the agent', async () => {
    const { m } = await pendingChange();
    m.host.promptAnswer = 'keep the old wording';
    m.button(t('change.reject')).click();
    await m.flush();
    expect(m.host.prompts).toEqual([{ title: t('change.reject.title') }]);
    expect(m.api.called('decide')).toEqual([['c_1', { decision: 'reject', note: 'keep the old wording' }]]);
    const card = m.$('.hakdoc-agent-change');
    expect(card.classList.contains('mod-rejected')).toBe(true);
    expect(card.querySelector('.hakdoc-agent-change-reason')!.textContent).toBe(t('change.rejected.note', { note: 'keep the old wording' }));
  });

  it('does nothing when the reject dialog is dismissed', async () => {
    const { m } = await pendingChange();
    m.host.promptAnswer = null;
    m.button(t('change.reject')).click();
    await m.flush();
    expect(m.api.called('decide')).toEqual([]);
  });

  it('says so when the change was already decided on another device', async () => {
    const { m } = await pendingChange();
    m.api.changes.get('c_1')!.status = 'applied';
    m.button(t('change.approve')).click();
    await m.flush();
    expect(m.text('.hakdoc-agent-change .hakdoc-agent-change-feedback')).toBe(t('change.decided-elsewhere'));
  });

  it('undoes one change, and offers to undo anyway when the note changed since', async () => {
    const { m, id, turnId } = await pendingChange();
    m.button(t('change.approve')).click();
    await m.flush();
    m.api.finishTurn(id, turnId, { undoable: true, changeIds: ['c_1'] });
    await m.flush();
    m.api.undoResult = { restored: [], conflicts: [{ path: 'Plan.md', reason: 'modified_since' }] };
    m.button(t('change.undo')).click();
    await m.flush();
    expect(m.text('.hakdoc-agent-change .hakdoc-agent-change-feedback')).toBe(t('change.undo.conflict', { paths: 'Plan.md' }));
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-applied')).toBe(true);
    m.api.undoResult = null;
    m.button(t('change.undo.force')).click();
    await m.flush();
    expect(m.api.called('undoChange')).toEqual([
      ['c_1', false],
      ['c_1', true],
    ]);
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-undone')).toBe(true);
  });

  it('undoes all changes of a turn', async () => {
    const { m, id, turnId } = await pendingChange();
    m.button(t('change.approve')).click();
    await m.flush();
    m.api.finishTurn(id, turnId, { undoable: true, changeIds: ['c_1'] });
    await m.flush();
    m.button(t('end.undo')).click();
    await m.flush();
    expect(m.api.called('undoTurn')).toEqual([[turnId, false]]);
    expect(m.text('.hakdoc-agent-end-note.mod-undone')).toBe(t('end.undone'));
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-undone')).toBe(true);
    expect(() => m.button(t('end.undo'))).toThrow();
  });

  it('shows an applied change in auto mode with its undo, without asking', async () => {
    const m = mount(configured);
    await m.flush();
    m.button(t('composer.mode.auto')).click();
    await m.flush();
    expect(m.text('.hakdoc-agent-mode-desc')).toBe(t('composer.mode.auto.desc'));
    await m.send('tick it');
    expect(m.api.called('createSession')[0]).toEqual([{ writeMode: 'auto' }]);
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'change.proposed', turnId, change: makeChange({ id: 'c_1', turnId, sessionId: id }) });
    m.api.emit(id, { type: 'change.applied', turnId, changeId: 'c_1', files: [{ op: 'modify', path: 'Plan.md' }] });
    await m.flush();
    expect(m.$('.hakdoc-agent-change').classList.contains('mod-applied')).toBe(true);
    expect(m.$$('.hakdoc-agent-banner.mod-pending')).toEqual([]);
  });

  it('opens the changed note from the card', async () => {
    const { m } = await pendingChange();
    m.$('.hakdoc-agent-change-path').click();
    expect(m.host.opened).toEqual([{ path: 'Plan.md', newTab: false }]);
  });
});

describe('how a turn can end', () => {
  async function ended(reason: string, detail?: string): Promise<Mounted> {
    const m = mount(configured);
    await m.flush();
    await m.send('do the thing');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.finishTurn(id, turnId, { reason: reason as never, ...(detail ? { detail } : {}) });
    await m.flush();
    return m;
  }

  it('explains a rate limit in words and offers to try again with the same message', async () => {
    const m = await ended('error', 'rate_limited');
    expect(m.text('.hakdoc-agent-end-note')).toBe(t('end.error.rate_limited'));
    m.button(t('end.retry')).click();
    await m.flush();
    expect(m.api.called('sendTurn')).toHaveLength(2);
    expect(m.lastTurn().text).toBe('do the thing');
    expect(m.lastTurn().context).toMatchObject({ activeFile: 'Projects/Plan.md' });
  });

  it('retries a preset request with the text it was expanded to, so the preset does not end up twice', async () => {
    const m = await ended('end_turn');
    const id = m.api.sessionList[0]!.id;
    // What the server logs for `daily` with "buy milk": the preset is already in the text.
    const turnId = m.api.startTurn(id, 'Append to today’s daily note: buy milk', { command: 'daily' });
    m.api.finishTurn(id, turnId, { reason: 'error', detail: 'rate_limited' });
    await m.flush();
    m.button(t('end.retry')).click();
    await m.flush();
    expect(m.lastTurn().text).toBe('Append to today’s daily note: buy milk');
    expect(m.lastTurn().command).toBeUndefined();
  });

  it('keeps what is being typed when an earlier message is retried', async () => {
    const m = await ended('error', 'rate_limited');
    m.type('half a new message');
    m.button(t('end.retry')).click();
    await m.flush();
    expect(m.api.called('sendTurn')).toHaveLength(2);
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('half a new message');
  });

  it('explains a restart of the server', async () => {
    const m = await ended('error', 'server_restarted');
    expect(m.text('.hakdoc-agent-end-note')).toBe(t('end.error.server_restarted'));
    expect(m.button(t('end.retry'))).toBeTruthy();
  });

  it('passes on what the provider answered', async () => {
    expect((await ended('error', 'api_529')).text('.hakdoc-agent-end-note')).toBe(t('end.error.api', { status: '529' }));
    expect((await ended('error', 'api_429')).text('.hakdoc-agent-end-note')).toBe(t('end.error.rate_limited'));
    expect((await ended('error', 'timeout')).text('.hakdoc-agent-end-note')).toBe(t('end.error.timeout'));
    expect((await ended('error', 'something_new')).text('.hakdoc-agent-end-note')).toBe(t('end.error.other', { detail: 'something_new' }));
  });

  it('does not offer a retry that cannot work', async () => {
    const m = await ended('error', 'invalid_api_key');
    expect(m.text('.hakdoc-agent-end-note')).toBe(t('end.error.invalid_api_key'));
    expect(() => m.button(t('end.retry'))).toThrow();
  });

  it('offers to continue after a limit', async () => {
    const m = await ended('iteration_limit');
    expect(m.text('.hakdoc-agent-end-note')).toBe(t('end.iterations'));
    m.button(t('end.continue')).click();
    await m.flush();
    expect(m.lastTurn()).toMatchObject({ text: '', command: 'resume' });
  });

  it('offers a new chat when the conversation is full', async () => {
    const m = await ended('context_full');
    m.button(t('end.new-chat')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('welcome');
  });

  it('says why a message could not be sent and keeps the text', async () => {
    const m = mount(configured);
    await m.flush();
    m.api.failures.set('sendTurn', new FakeApiError('EAGENT_BUSY', 'a turn is running', 409));
    await m.send('one more thing');
    expect(m.text('.hakdoc-agent-composer-error')).toBe(t('composer.error.busy'));
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('one more thing');
  });
});

describe('connection', () => {
  it('shows that the device is offline and holds messages back', async () => {
    const m = mount(configured);
    await m.flush();
    m.type('ready to go');
    m.store.setOnline(false);
    await m.flush();
    expect(m.text('.hakdoc-agent-banner.mod-offline')).toBe(t('banner.offline'));
    expect(m.button(t('composer.send')).disabled).toBe(true);
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('ready to go');
    m.store.nudge();
    await m.flush();
    expect(m.$$('.hakdoc-agent-banner.mod-offline')).toEqual([]);
    expect(m.button(t('composer.send')).disabled).toBe(false);
  });

  it('shows a lost stream, and re-reads the session when it is back', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('hello');
    const id = m.api.sessionList[0]!.id;
    m.api.setStreamState(id, 'waiting');
    await m.flush();
    expect(m.text('.hakdoc-agent-banner.mod-offline')).toBe(t('banner.reconnecting'));
    const before = m.api.called('session').length;
    m.api.setStreamState(id, 'open');
    await m.flush();
    expect(m.$$('.hakdoc-agent-banner.mod-offline')).toEqual([]);
    expect(m.api.called('session').length).toBe(before + 1);
  });

  it('nudges every open stream when the page becomes visible again', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('hello');
    const [stream] = m.api.openStreams(m.api.sessionList[0]!.id);
    m.store.nudge();
    expect(stream!.handle.nudges).toBe(1);
  });

  it('follows a chat that another device started, live', async () => {
    const m = mount((api) => {
      configured(api);
      const session = api.addSession({ title: 'Started on the phone', running: true });
      const turnId = api.startTurn(session.id, 'Summarise my week');
      api.emit(session.id, { type: 'block.start', turnId, blockId: '1.0', kind: 'text' });
      api.emit(session.id, { type: 'block.delta', turnId, blockId: '1.0', text: 'This week you' });
    });
    await m.flush();
    // The recent, running chat is what the pane opens with.
    expect(m.el.getAttribute('data-screen')).toBe('session');
    expect(m.text('.hakdoc-agent-bar-title')).toBe('Started on the phone');
    expect(m.text('.hakdoc-agent-user-text')).toBe('Summarise my week');
    expect(m.text('.hakdoc-agent-answer')).toBe('This week you');
    expect(m.button(t('composer.stop'))).toBeTruthy();
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'block.delta', turnId, blockId: '1.0', text: ' wrote three notes.' });
    m.api.emit(id, { type: 'block.stop', turnId, blockId: '1.0' });
    m.api.finishTurn(id, turnId);
    await m.flush();
    expect(m.text('.hakdoc-agent-answer')).toBe('This week you wrote three notes.');
    expect(m.button(t('composer.send'))).toBeTruthy();
  });

  it('opens on the chat the agent is working in rather than the one the saved layout names, and points to it from other chats', async () => {
    const m = mount(
      (api) => {
        configured(api);
        const old = api.addSession({ id: 's_old', title: 'Yesterday', updatedAt: 1000 });
        api.finishTurn(old.id, api.startTurn(old.id, 'an old question'));
        const running = api.addSession({ id: 's_run', title: 'Running on the Mac', running: true });
        api.startTurn(running.id, 'a long task');
      },
      { sessionId: 's_old' },
    );
    await m.flush();
    expect(m.text('.hakdoc-agent-bar-title')).toBe('Running on the Mac');
    expect(m.text('.hakdoc-agent-user-text')).toBe('a long task');
    // Looking at another chat on purpose is respected, with a pointer to where the work is.
    m.panel.openSession('s_old');
    await m.flush();
    expect(m.text('.hakdoc-agent-bar-title')).toBe('Yesterday');
    const banner = m.$('.hakdoc-agent-banner.mod-info');
    expect(banner.querySelector('.hakdoc-agent-banner-text')!.textContent).toBe(t('banner.elsewhere', { title: 'Running on the Mac' }));
    m.button(t('banner.pending.show'), banner).click();
    await m.flush();
    expect(m.text('.hakdoc-agent-bar-title')).toBe('Running on the Mac');
    expect(m.$$('.hakdoc-agent-banner.mod-info')).toEqual([]);
  });

  it('resumes from the last event it has when the same session is opened again', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('hello');
    const id = m.api.sessionList[0]!.id;
    m.panel.openSession(null);
    m.panel.openSession(id);
    await m.flush();
    // Still the one stream: the follower is shared and survives a quick switch.
    expect(m.api.openStreams(id)).toHaveLength(1);
    expect(m.$$('.hakdoc-agent-user-text')).toHaveLength(1);
  });

  it('opens a recent chat by itself, but keeps a new chat the owner had started', async () => {
    const recent = (api: FakeAgentApi): void => {
      configured(api);
      const session = api.addSession({ id: 's_recent', title: 'Earlier today', updatedAt: Date.now() - 60_000 });
      api.finishTurn(session.id, api.startTurn(session.id, 'an earlier question'));
    };
    const chosen = mount(recent);
    await chosen.flush();
    expect(chosen.text('.hakdoc-agent-bar-title')).toBe('Earlier today');
    // The saved layout says "a new chat": moving the pane or reloading must not jump elsewhere.
    const kept = mount(recent, { sessionId: null });
    await kept.flush();
    expect(kept.el.getAttribute('data-screen')).toBe('welcome');
  });

  it('goes back to the start when the chat was deleted elsewhere', async () => {
    const m = mount(configured, { sessionId: 's_gone' });
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('welcome');
    expect(m.host.notices).toEqual([]);
  });
});

describe('context', () => {
  it('attaches the current note and lets the user leave it out for one message', async () => {
    const m = mount(configured);
    await m.flush();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan']);
    m.button(t('composer.chip.remove', { name: 'Plan' })).click();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip')).toEqual([]);
    expect(m.button(t('composer.chip.restore'))).toBeTruthy();
    await m.send('a general question');
    expect(m.lastTurn().context!.activeFile).toBeUndefined();
    // The next message has it again.
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan']);
  });

  it('follows the active note and the selection', async () => {
    const m = mount(configured);
    await m.flush();
    m.host.note = { path: 'Ideas/A.md', name: 'A' };
    m.host.selected = { path: 'Ideas/A.md', fromLine: 12, toLine: 18, text: 'selected text' };
    m.host.contextChanged();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['A', 'lines 12–18']);
    await m.send('rewrite this');
    expect(m.lastTurn().context).toMatchObject({ activeFile: 'Ideas/A.md', selection: { path: 'Ideas/A.md', fromLine: 12, toLine: 18, text: 'selected text' } });
    expect(m.$$('.hakdoc-agent-user .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['A', 'lines 12–18']);
  });

  it('leaves a removed selection out, until something else is selected', async () => {
    const m = mount(configured);
    await m.flush();
    m.host.selected = { path: 'Projects/Plan.md', fromLine: 3, toLine: 3, text: 'one line' };
    m.host.contextChanged();
    m.button(t('composer.chip.remove', { name: 'line 3' })).click();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan']);
    m.host.contextChanged();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan']);
    m.host.selected = { path: 'Projects/Plan.md', fromLine: 5, toLine: 6, text: 'two other lines' };
    m.host.contextChanged();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan', 'lines 5–6']);
  });

  it('never sends along a note from a folder the owner excluded, and says why', async () => {
    const m = mount(
      (api, host) => {
        configured(api);
        host.note = { path: 'Journal/2026-12-23.md', name: '2026-12-23' };
        host.selected = { path: 'Journal/2026-12-23.md', fromLine: 2, toLine: 4, text: 'private lines' };
        host.existing.add('Journal/2026-12-23.md');
        // The picker would offer a note of that folder too.
        host.pick = { path: 'Journal/Other.md', name: 'Other' };
        host.existing.add('Journal/Other.md');
      },
      { excludedFolders: ['Journal'] },
    );
    await m.flush();
    const chip = m.$('.hakdoc-agent-composer .hakdoc-agent-chip.mod-excluded');
    expect(chip.getAttribute('title')).toBe(t('composer.chip.excluded', { name: '2026-12-23' }));
    // No selection chip, nothing to remove, and the picker's offer is refused.
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip')).toHaveLength(1);
    expect(chip.querySelector('button')).toBeNull();
    m.type('what about [[');
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('what about [[');
    m.type('a question the server must accept');
    m.button(t('composer.send')).click();
    await m.flush();
    const context = m.lastTurn().context!;
    expect(context.activeFile).toBeUndefined();
    expect(context.selection).toBeUndefined();
    expect(context.mentions).toBeUndefined();
    // A folder with a similar name is not the excluded one.
    const near = mount(
      (api, host) => {
        configured(api);
        host.note = { path: 'Journal 2/a.md', name: 'a' };
      },
      { excludedFolders: ['Journal'] },
    );
    await near.flush();
    await near.send('fine');
    expect(near.lastTurn().context!.activeFile).toBe('Journal 2/a.md');
  });

  it('opens the note picker on [[ and sends the chosen note as a mention', async () => {
    const m = mount(configured);
    await m.flush();
    m.type('compare with [[');
    expect(m.host.picked).toBe(1);
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('compare with [[A]]');
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan', 'A']);
    m.button(t('composer.send')).click();
    await m.flush();
    expect(m.lastTurn().context!.mentions).toEqual(['Ideas/A.md']);
  });

  it('adds a note with the button too, for touch', async () => {
    const m = mount(configured);
    await m.flush();
    m.button(t('composer.mention')).click();
    expect(m.host.picked).toBe(1);
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('[[A]]');
    m.button(t('composer.chip.remove', { name: 'A' })).click();
    expect(m.$$('.hakdoc-agent-composer .hakdoc-agent-chip-label').map((el) => el.textContent)).toEqual(['Plan']);
  });

  it('leaves the text alone when the picker is dismissed', async () => {
    const m = mount((api, host) => {
      configured(api);
      host.pick = null;
    });
    await m.flush();
    m.type('see [[');
    expect((m.$('.hakdoc-agent-input') as HTMLTextAreaElement).value).toBe('see [[');
  });
});

describe('write mode and provider', () => {
  it('switches the mode of a running chat only between turns', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('first');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    const auto = m.button(t('composer.mode.auto'));
    expect(auto.disabled).toBe(true);
    m.api.finishTurn(id, turnId);
    await m.flush();
    expect(m.button(t('composer.mode.auto')).disabled).toBe(false);
    m.button(t('composer.mode.auto')).click();
    await m.flush();
    expect(m.api.called('updateSession')).toEqual([[id, { writeMode: 'auto' }]]);
    expect(m.button(t('composer.mode.auto')).getAttribute('aria-checked')).toBe('true');
    expect(m.text('.hakdoc-agent-mode-desc')).toBe(t('composer.mode.auto.desc'));
  });

  it('lets a new chat pick among the providers the server has configured', async () => {
    const m = mount((api) => {
      api.statusValue = configuredStatus({
        providers: [
          { id: 'anthropic', label: 'Claude API', configured: true, model: 'claude-opus-5-6' },
          { id: 'openai', label: 'OpenAI-compatible', configured: true, model: 'llama3.3', baseUrl: 'http://pi:11434/v1' },
        ],
      });
    });
    await m.flush();
    const select = m.$('select.hakdoc-agent-provider') as HTMLSelectElement;
    expect(select.classList.contains('hakdoc-agent-hidden')).toBe(false);
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Claude API · claude-opus-5-6', 'OpenAI-compatible · llama3.3']);
    select.value = 'openai';
    select.dispatchEvent(new Event('change'));
    await m.flush();
    expect(m.text('.hakdoc-agent-welcome .hakdoc-agent-privacy')).toBe(t('welcome.privacy.local', { host: 'pi:11434' }));
    await m.send('hello local model');
    expect(m.api.called('createSession')[0]).toEqual([{ writeMode: 'ask', provider: 'openai' }]);
    // A chat keeps the provider it started with: no choice any more.
    expect(m.$('select.hakdoc-agent-provider').classList.contains('hakdoc-agent-hidden')).toBe(true);
  });

  it('says so when the configured provider has no model named, and points to the settings', async () => {
    const m = mount((api) => {
      api.statusValue = configuredStatus({
        provider: 'openai',
        model: '',
        providers: [
          { id: 'anthropic', label: 'Claude API', configured: false, model: 'claude-opus-5-6' },
          { id: 'openai', label: 'OpenAI-compatible', configured: true, model: null, baseUrl: 'http://pi:11434/v1' },
        ],
      });
    });
    await m.flush();
    const notice = m.$('.hakdoc-agent-welcome [role="alert"]');
    expect(notice.textContent).toContain(t('welcome.no-model'));
    m.button(t('open-settings'), notice).click();
    expect(m.host.settings).toEqual([{ tab: 'agent' }]);
  });

  it('offers no choice with a single provider', async () => {
    const m = mount(configured);
    await m.flush();
    expect(m.$('select.hakdoc-agent-provider').classList.contains('hakdoc-agent-hidden')).toBe(true);
  });
});

describe('chats', () => {
  it('lists chats and the records of outside agents separately, and opens one', async () => {
    const m = mount((api) => {
      configured(api);
      api.addSession({ id: 's_old', title: 'An old chat', updatedAt: 1000 });
      api.addSession({ id: 's_ext', title: 'claude-code · 2026-12-23', kind: 'external', client: 'claude-code', updatedAt: 2000 });
    });
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('welcome');
    m.button(t('bar.sessions')).click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('list');
    expect(m.$$('.hakdoc-agent-list-heading').map((el) => el.textContent)).toEqual([t('list.chats'), t('external.group')]);
    expect(m.$$('.hakdoc-agent-list-group').map((group) => Array.from(group.querySelectorAll('.hakdoc-agent-list-title')).map((el) => el.textContent))).toEqual([['An old chat'], ['claude-code · 2026-12-23']]);
    m.$('[data-session-id="s_old"] .hakdoc-agent-list-row').click();
    await m.flush();
    expect(m.el.getAttribute('data-screen')).toBe('session');
    expect(m.text('.hakdoc-agent-bar-title')).toBe('An old chat');
  });

  it('deletes a chat after asking', async () => {
    const m = mount((api) => {
      configured(api);
      api.addSession({ id: 's_old', title: 'An old chat', updatedAt: 1000 });
    });
    await m.flush();
    m.button(t('bar.sessions')).click();
    await m.flush();
    m.host.confirmAnswer = false;
    m.button(`${t('list.delete')}: An old chat`).click();
    await m.flush();
    expect(m.api.called('deleteSession')).toEqual([]);
    m.host.confirmAnswer = true;
    m.button(`${t('list.delete')}: An old chat`).click();
    await m.flush();
    expect(m.api.called('deleteSession')).toEqual([['s_old']]);
    expect(m.$$('[data-session-id="s_old"]')).toEqual([]);
    expect(m.text('.hakdoc-agent-list')).toContain(t('list.empty'));
  });

  it('renames the open chat from the menu', async () => {
    const m = mount(configured);
    await m.flush();
    await m.send('hello');
    const id = m.api.sessionList[0]!.id;
    m.button(t('bar.more')).click();
    const entries = m.host.menus[0]!;
    expect(entries.map((entry) => entry.title)).toEqual([t('bar.rename'), t('bar.delete'), t('bar.connect'), t('bar.settings')]);
    m.host.promptAnswer = 'Plans for March';
    entries[0]!.onClick();
    await m.flush();
    expect(m.api.called('updateSession')).toEqual([[id, { title: 'Plans for March' }]]);
    expect(m.text('.hakdoc-agent-bar-title')).toBe('Plans for March');
    entries[2]!.onClick();
    expect(m.host.settings).toEqual([{ tab: 'agent', section: 'connect' }]);
  });

  it('keeps an archived chat readable and offers a new one', async () => {
    const m = mount((api) => {
      configured(api);
      const session = api.addSession({ id: 's_arch', title: 'From an older version', archived: true });
      const turnId = api.startTurn(session.id, 'an old question');
      api.finishTurn(session.id, turnId);
    }, { sessionId: 's_arch' });
    await m.flush();
    expect(m.text('.hakdoc-agent-user-text')).toBe('an old question');
    expect(m.$('.hakdoc-agent-composer').classList.contains('hakdoc-agent-hidden')).toBe(true);
    expect(m.text('.hakdoc-agent-banner.mod-info .hakdoc-agent-banner-text')).toBe(t('banner.archived'));
  });

  it('holds hundreds of chats in the list', async () => {
    const m = mount((api) => {
      configured(api);
      for (let index = 0; index < 300; index++) api.addSession({ title: `Chat number ${index} with a rather long title that has to be cut off somewhere`, updatedAt: 1000 + index });
    });
    await m.flush();
    m.button(t('bar.sessions')).click();
    await m.flush();
    expect(m.$$('.hakdoc-agent-list-row')).toHaveLength(300);
  });
});

describe('commands of the plugin', () => {
  it('sends a preset about the current note', async () => {
    const m = mount(configured);
    await m.flush();
    await m.panel.sendCommand('summarize');
    await m.flush();
    expect(m.lastTurn()).toMatchObject({ text: '', command: 'summarize', context: { activeFile: 'Projects/Plan.md' } });
    expect(m.text('.hakdoc-agent-user-text')).toBe(t('turn.command.summarize'));
  });

  it('toggles the write mode and undoes the last turn', async () => {
    const m = mount(configured);
    await m.flush();
    m.panel.toggleWriteMode();
    await m.flush();
    expect(m.button(t('composer.mode.auto')).getAttribute('aria-checked')).toBe('true');
    await m.send('change something');
    const id = m.api.sessionList[0]!.id;
    const turnId = (m.api.logs.get(id)![0] as { turnId: string }).turnId;
    m.api.emit(id, { type: 'change.proposed', turnId, change: makeChange({ id: 'c_1', turnId, sessionId: id }) });
    m.api.emit(id, { type: 'change.applied', turnId, changeId: 'c_1', files: [] });
    m.api.finishTurn(id, turnId, { undoable: true, changeIds: ['c_1'] });
    await m.flush();
    m.panel.undoLastTurn();
    await m.flush();
    expect(m.api.called('undoTurn')).toEqual([[turnId, false]]);
  });
});
