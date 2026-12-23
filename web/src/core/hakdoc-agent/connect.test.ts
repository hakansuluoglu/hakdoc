import { afterEach, describe, expect, it } from 'vitest';
import { ConnectSection } from './connect';
import { ExternalChanges } from './external';
import { TOKEN_MASK } from './snippets';
import { t } from './strings';
import { FakeAgentApi, FakeApiError, FakeHost, makeChange, settle } from './testing';

const ORIGIN = 'https://pi.tail1234.ts.net:8443';
const TOKEN = 'tok-SECRET-0123456789';

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.getAttribute('aria-label') === label || (item.textContent ?? '').trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
}

async function connect(setup: (api: FakeAgentApi, host: FakeHost) => void = () => {}) {
  const api = new FakeAgentApi();
  const host = new FakeHost();
  setup(api, host);
  const section = new ConnectSection(document.body.createDiv(), api, host, { origin: ORIGIN });
  await section.load();
  return { api, host, section, el: section.el };
}

afterEach(() => document.body.empty());

describe('Connect your agents', () => {
  it('shows the address built from the page\'s own origin, and the token hidden', async () => {
    const { el } = await connect();
    // The server's own idea of its address may lack the port behind a proxy: the page's origin wins.
    expect(el.querySelector('[data-field="address"]')!.textContent).toBe(`${ORIGIN}/mcp`);
    expect(el.querySelector('[data-field="token"]')!.textContent).toBe(TOKEN_MASK);
    expect(el.textContent).not.toContain(TOKEN);
    expect(el.querySelector('[data-field="access"]')!.textContent).toBe(t('connect.access.write'));
    expect(el.textContent).toContain(t('connect.privacy'));
  });

  it('masks the token inside every snippet until it is revealed, while copy always gives the working text', async () => {
    const { el, host } = await connect();
    const code = el.querySelector('[data-client="claudeCode"] code')!.textContent!;
    expect(code).toBe(`claude mcp add --transport http hakdoc ${ORIGIN}/mcp --header "Authorization: Bearer ${TOKEN_MASK}"`);
    button(el, t('connect.claude-code.copy')).click();
    button(el, t('connect.json.copy')).click();
    button(el, t('connect.desktop.copy')).click();
    button(el, t('connect.token.copy')).click();
    button(el, t('connect.address.copy')).click();
    await settle();
    expect(host.copied[0]).toBe(`claude mcp add --transport http hakdoc ${ORIGIN}/mcp --header "Authorization: Bearer ${TOKEN}"`);
    expect(JSON.parse(host.copied[1]!).mcpServers.hakdoc).toEqual({ type: 'http', url: `${ORIGIN}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(JSON.parse(host.copied[2]!).mcpServers.hakdoc.env).toEqual({ AUTH_HEADER: `Bearer ${TOKEN}` });
    expect(host.copied.slice(3)).toEqual([TOKEN, `${ORIGIN}/mcp`]);
    // Nothing of that put the token on screen.
    expect(el.textContent).not.toContain(TOKEN);
  });

  it('reveals and hides the token with a pressed-state button', async () => {
    const { el } = await connect();
    const reveal = button(el, t('connect.token.reveal'));
    expect(reveal.getAttribute('aria-pressed')).toBe('false');
    reveal.click();
    expect(el.querySelector('[data-field="token"]')!.textContent).toBe(TOKEN);
    expect(el.querySelector('[data-client="claudeCode"] code')!.textContent).toContain(TOKEN);
    const hide = button(el, t('connect.token.hide'));
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    hide.click();
    expect(el.textContent).not.toContain(TOKEN);
  });

  it('says that the snippets are untested where that is the case', async () => {
    const { el } = await connect();
    expect(el.querySelector('[data-client="claudeCode"]')!.textContent).toContain(t('connect.claude-code.note'));
    expect(el.querySelector('[data-client="claudeDesktop"]')!.textContent).toContain(t('connect.desktop.note'));
    expect(el.querySelector('[data-client="json"]')!.textContent).toContain(t('connect.json.desc'));
    // Claude Code is the client this is expected to work with: its section is the open one.
    expect(Array.from(el.querySelectorAll<HTMLDetailsElement>('[data-client]')).map((details) => details.open)).toEqual([true, false, false]);
  });

  it('replaces the token only after a confirmation', async () => {
    const { el, api, host } = await connect();
    host.confirmAnswer = false;
    button(el, t('connect.token.rotate')).click();
    await settle();
    expect(host.confirms).toEqual([{ title: t('connect.rotate.title'), body: t('connect.rotate.body') }]);
    expect(api.called('rotateMcpToken')).toEqual([]);
    host.confirmAnswer = true;
    button(el, t('connect.token.rotate')).click();
    await settle();
    await settle();
    expect(api.called('rotateMcpToken')).toHaveLength(1);
    expect(host.notices).toEqual([t('connect.rotate.done')]);
    button(el, t('connect.token.copy')).click();
    await settle();
    expect(host.copied[0]).toMatch(/^rotated-/);
  });

  it('reports a failed replacement and keeps the old token', async () => {
    const { el, api, host } = await connect();
    api.failures.set('rotateMcpToken', new FakeApiError('EINVAL', 'the token is set by HAKDOC_MCP_TOKEN'));
    button(el, t('connect.token.rotate')).click();
    await settle();
    await settle();
    expect(host.notices).toEqual([t('connect.rotate.failed', { message: 'the token is set by HAKDOC_MCP_TOKEN' })]);
    button(el, t('connect.token.copy')).click();
    await settle();
    expect(host.copied).toEqual([TOKEN]);
  });

  it('cannot replace a token that the server environment fixes, and says why', async () => {
    const { el } = await connect((api) => (api.mcpValue = { ...api.mcpValue, tokenSource: 'env' }));
    expect(button(el, t('connect.token.rotate')).disabled).toBe(true);
    expect(el.textContent).toContain(t('connect.token.env'));
  });

  it('shows the read-only state', async () => {
    const { el } = await connect((api) => (api.mcpValue = { ...api.mcpValue, writes: false }));
    expect(el.querySelector('[data-field="access"]')!.textContent).toBe(t('connect.access.read'));
  });

  it('says when the endpoint is switched off and shows nothing to copy', async () => {
    const { el } = await connect((api) => (api.mcpValue = { ...api.mcpValue, enabled: false, token: '' }));
    expect(el.textContent).toContain(t('connect.off'));
    expect(el.querySelectorAll('button')).toHaveLength(0);
  });

  it('offers a retry when the details cannot be loaded', async () => {
    const { el, api } = await connect((fake) => fake.failures.set('mcp', new FakeApiError('EOFFLINE', 'unreachable', 0)));
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(t('connect.failed'));
    button(el, t('retry')).click();
    await settle();
    await settle();
    expect(api.called('mcp')).toHaveLength(2);
    expect(el.querySelector('[data-field="address"]')).not.toBeNull();
  });

  it('falls back to the address the server reports when the page has no usable origin', async () => {
    const api = new FakeAgentApi();
    const section = new ConnectSection(document.body.createDiv(), api, new FakeHost(), {});
    await section.load();
    expect(section.el.querySelector('[data-field="address"]')!.textContent).toMatch(/\/mcp$/);
  });
});

describe('Changes made by outside agents', () => {
  async function external(count: number) {
    const api = new FakeAgentApi();
    const host = new FakeHost();
    const session = api.addSession({ id: 's_ext', title: 'claude-code · 2026-12-23', kind: 'external', client: 'claude-code' });
    api.addSession({ id: 's_chat', title: 'A chat' });
    const turns = [];
    for (let index = 0; index < count; index++) {
      const change = makeChange({ id: `c_${index}`, turnId: `t_${index}`, sessionId: session.id, status: 'applied', summary: `Edit Note ${index}.md (+1 −1)` });
      api.changes.set(change.id, change);
      turns.push({ id: `t_${index}`, startedAt: 1000 + index, firstSeq: index, changeIds: [change.id], outputTokens: 0 });
    }
    api.turnsOf.set(session.id, turns);
    const list = new ExternalChanges(document.body.createDiv(), api, host);
    await list.load();
    return { api, host, list, el: list.el };
  }

  it('lists the newest writes with who made them, each as a card with its diff', async () => {
    const { el, api } = await external(3);
    expect(Array.from(el.querySelectorAll('.hakdoc-agent-change-summary')).map((item) => item.textContent)).toEqual(['Edit Note 2.md (+1 −1)', 'Edit Note 1.md (+1 −1)', 'Edit Note 0.md (+1 −1)']);
    expect(el.querySelector('.hakdoc-agent-external-client')!.textContent).toBe('claude-code');
    expect(el.querySelectorAll('.hakdoc-agent-diff')).toHaveLength(3);
    // Only the outside agents' records are read, not the chats.
    expect(api.called('session')).toEqual([['s_ext']]);
  });

  it('undoes a change and shows it as undone', async () => {
    const { el, api } = await external(1);
    button(el, t('change.undo')).click();
    await settle();
    await settle();
    expect(api.called('undoChange')).toEqual([['c_0', false]]);
    expect(el.querySelector('.hakdoc-agent-change')!.classList.contains('mod-undone')).toBe(true);
    expect(el.querySelector('.hakdoc-agent-badge')!.textContent).toBe(t('change.status.undone'));
  });

  it('keeps a change in place when the note changed since, and offers to undo anyway', async () => {
    const { el, api } = await external(1);
    api.undoResult = { restored: [], conflicts: [{ path: 'Plan.md', reason: 'modified_since' }] };
    button(el, t('change.undo')).click();
    await settle();
    await settle();
    expect(el.querySelector('.hakdoc-agent-change')!.classList.contains('mod-applied')).toBe(true);
    expect(el.querySelector('.hakdoc-agent-change-feedback')!.textContent).toBe(t('change.undo.conflict', { paths: 'Plan.md' }));
    api.undoResult = null;
    button(el, t('change.undo.force')).click();
    await settle();
    await settle();
    expect(api.called('undoChange')[1]).toEqual(['c_0', true]);
  });

  it('loads older changes on request', async () => {
    const { el } = await external(11);
    expect(el.querySelectorAll('.hakdoc-agent-change')).toHaveLength(8);
    button(el, t('external.more')).click();
    await settle();
    await settle();
    expect(el.querySelectorAll('.hakdoc-agent-change')).toHaveLength(11);
    expect(() => button(el, t('external.more'))).toThrow();
  });

  it('says so when there is nothing yet, and when loading failed', async () => {
    const api = new FakeAgentApi();
    const empty = new ExternalChanges(document.body.createDiv(), api, new FakeHost());
    await empty.load();
    expect(empty.el.textContent).toContain(t('external.empty'));
    api.failures.set('sessions', new FakeApiError('EOFFLINE', 'unreachable', 0));
    await empty.load();
    expect(empty.el.querySelector('[role="alert"]')!.textContent).toBe(t('external.failed'));
  });
});
