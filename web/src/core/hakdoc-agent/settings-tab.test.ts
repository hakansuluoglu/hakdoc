// The settings tab against a scripted API: everything it shows and saves is the server's.
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSettings } from '@shared/agent/protocol.ts';
import { AgentSettingTab } from './settings-tab';
import { AgentStore } from './store';
import { t } from './strings';
import { configuredStatus, FakeAgentApi, FakeApiError, FakeHost, settle } from './testing';

const stores: AgentStore[] = [];

async function open(setup: (api: FakeAgentApi) => void = () => {}) {
  const api = new FakeAgentApi();
  setup(api);
  const host = new FakeHost();
  const store = new AgentStore(api);
  stores.push(store);
  const seen: AgentSettings[] = [];
  let paneOpened = 0;
  const tab = new AgentSettingTab({} as never, { manifest: { id: 'hakdoc-agent', name: 'Agent' } } as never, {
    store,
    host,
    openPane: () => paneOpened++,
    onSettings: (settings) => seen.push(settings),
  });
  document.body.appendChild(tab.containerEl);
  tab.display();
  await settle();
  await settle();
  const el = tab.containerEl;
  const row = (name: string): HTMLElement => {
    const found = Array.from(el.querySelectorAll<HTMLElement>('.setting-item')).find((item) => item.querySelector('.setting-item-name')?.textContent === name);
    if (!found) throw new Error(`no setting "${name}"`);
    return found;
  };
  const has = (name: string): boolean => Array.from(el.querySelectorAll('.setting-item-name')).some((item) => item.textContent === name);
  return { api, host, store, tab, el, row, has, seen, paneOpened: () => paneOpened };
}

function change(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string, event: string = 'change'): void {
  control.value = value;
  control.dispatchEvent(new Event('input'));
  if (event !== 'input') control.dispatchEvent(new Event(event));
}

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
  document.body.empty();
});

describe('agent settings tab', () => {
  it('without a model: says so, points to the set-up steps, and puts connecting own agents right below', async () => {
    const s = await open();
    expect(s.row(t('settings.status')).textContent).toContain(t('settings.status.none'));
    s.row(t('settings.status')).querySelector('button')!.click();
    expect(s.paneOpened()).toBe(1);
    // Nothing to choose: no provider is configured.
    expect(s.has(t('settings.provider'))).toBe(false);
    expect(s.has(t('settings.model'))).toBe(false);
    expect(s.el.querySelector('[data-section="privacy"]')!.textContent).toContain(t('settings.privacy.none'));
    expect(s.el.querySelector('[data-section="privacy"]')!.textContent).toContain(t('settings.privacy.outside'));
    expect(Array.from(s.el.children).map((child) => child.getAttribute('data-section'))).toEqual(['model', 'connect', 'external', 'agent']);
    expect(s.el.querySelector('[data-section="connect"] [data-field="address"]')).not.toBeNull();
    expect(s.el.querySelector('[data-section="external"]')!.textContent).toContain(t('external.empty'));
  });

  it('with one provider: shows it read-only, with its models and the test button', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    expect(s.row(t('settings.status')).textContent).toContain(t('settings.status.ready'));
    expect(s.row(t('settings.provider')).querySelector('select')).toBeNull();
    expect(s.row(t('settings.provider')).textContent).toContain('Claude API');
    const model = s.row(t('settings.model')).querySelector('select') as HTMLSelectElement;
    expect(Array.from(model.options).map((option) => option.value)).toEqual(['claude-opus-5-6', 'claude-haiku-5-5']);
    change(model, 'claude-haiku-5-5');
    await settle();
    expect(s.api.called('updateSettings')).toEqual([[{ model: 'claude-haiku-5-5' }]]);
    expect(s.el.querySelector('[data-section="privacy"]')!.textContent).toContain(t('settings.privacy.cloud', { provider: 'Claude API' }));
    // With a model the agent's own settings come before the connection details.
    expect(Array.from(s.el.children).map((child) => child.getAttribute('data-section'))).toEqual(['model', 'agent', 'connect', 'external']);

    s.row(t('settings.status')).querySelector('button')!.click();
    await settle();
    await settle();
    expect(s.api.called('verify')).toHaveLength(1);
    expect(s.row(t('settings.status')).textContent).toContain(t('settings.test.ok'));
    s.api.verifyValue = { ok: false, reason: 'invalid_api_key' };
    s.row(t('settings.status')).querySelector('button')!.click();
    await settle();
    await settle();
    expect(s.row(t('settings.status')).textContent).toContain(t('settings.test.invalid_api_key'));
  });

  it('with two providers: offers the choice among the configured ones only, and the local model\'s name', async () => {
    const s = await open((api) => {
      api.statusValue = configuredStatus({
        providers: [
          { id: 'anthropic', label: 'Claude API', configured: true, model: 'claude-opus-5-6' },
          { id: 'openai', label: 'OpenAI-compatible', configured: true, model: 'llama3.3', baseUrl: 'http://pi:11434/v1' },
        ],
      });
    });
    const provider = s.row(t('settings.provider')).querySelector('select') as HTMLSelectElement;
    expect(Array.from(provider.options).map((option) => [option.value, option.textContent])).toEqual([
      ['', t('settings.provider.auto')],
      ['anthropic', 'Claude API'],
      ['openai', 'OpenAI-compatible'],
    ]);
    change(provider, 'openai');
    await settle();
    await settle();
    expect(s.api.called('updateSettings')[0]).toEqual([{ provider: 'openai' }]);
    const name = s.row(t('settings.openai-model')).querySelector('input') as HTMLInputElement;
    expect(name.placeholder).toBe('llama3.3');
    expect(s.row(t('settings.openai-model')).textContent).toContain('pi:11434');
    change(name, 'qwen3', 'input');
    await settle(800);
    expect(s.api.called('updateSettings')[1]).toEqual([{ openaiModel: 'qwen3' }]);
    const privacy = s.el.querySelector('[data-section="privacy"]')!.textContent!;
    expect(privacy).toContain(t('settings.privacy.cloud', { provider: 'Claude API' }));
    expect(privacy).toContain(t('settings.privacy.local', { host: 'pi:11434' }));
  });

  it('saves the write mode, the excluded folders, the instructions and the thinking switch', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    expect(s.row(t('settings.mode')).textContent).toContain(t('settings.mode.desc'));
    change(s.row(t('settings.mode')).querySelector('select')!, 'auto');
    await settle();
    change(s.row(t('settings.excluded')).querySelector('textarea')!, 'Journal\n/Private/Health/\n\n', 'input');
    change(s.row(t('settings.instructions')).querySelector('textarea')!, 'Write in British English.', 'input');
    await settle(800);
    (s.row(t('settings.thinking')).querySelector('.checkbox-container') as HTMLElement).click();
    await settle();
    expect(s.api.called('updateSettings').map((call) => call[0])).toEqual([
      { writeMode: 'auto' },
      { excludedFolders: ['Journal', 'Private/Health'] },
      { instructions: 'Write in British English.' },
      { showThinking: false },
    ]);
    // The pane hears about every change.
    expect(s.seen.at(-1)).toMatchObject({ writeMode: 'auto', showThinking: false, excludedFolders: ['Journal', 'Private/Health'] });
  });

  it('saves what was typed a moment before the settings close, instead of dropping it', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    change(s.row(t('settings.excluded')).querySelector('textarea')!, 'Journal', 'input');
    change(s.row(t('settings.instructions')).querySelector('textarea')!, 'Be brief.', 'input');
    // Closed (Esc, the close button, Back on a phone) well within the typing pause.
    s.tab.hide();
    await settle(800);
    expect(s.api.called('updateSettings').map((call) => call[0])).toEqual([{ excludedFolders: ['Journal'] }, { instructions: 'Be brief.' }]);
  });

  it('shows the limits the server exposes and saves a changed one in the server\'s unit', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    const value = (name: string): string => (s.row(name).querySelector('input') as HTMLInputElement).value;
    expect(value(t('settings.limits.maxOutputTokensPerTurn'))).toBe('48000');
    expect(value(t('settings.limits.maxIterations'))).toBe('30');
    expect(value(t('settings.limits.approvalTimeoutMs'))).toBe('30');
    expect(value(t('settings.limits.taskBudgetTokens'))).toBe('');
    change(s.row(t('settings.limits.maxIterations')).querySelector('input')!, '12');
    change(s.row(t('settings.limits.approvalTimeoutMs')).querySelector('input')!, '10');
    change(s.row(t('settings.limits.taskBudgetTokens')).querySelector('input')!, '');
    await settle();
    expect(s.api.called('updateSettings').map((call) => call[0])).toEqual([{ limits: { maxIterations: 12 } }, { limits: { approvalTimeoutMs: 600000 } }, { limits: { taskBudgetTokens: null } }]);
    // Not a number: the field goes back to what it was and nothing is sent.
    const steps = s.row(t('settings.limits.maxIterations')).querySelector('input') as HTMLInputElement;
    change(steps, 'many');
    expect(s.api.called('updateSettings')).toHaveLength(3);
  });

  it('says what the server refused and shows the stored values again', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    s.api.failures.set('updateSettings', new FakeApiError('EINVAL', 'limits.maxIterations: too big'));
    change(s.row(t('settings.limits.maxIterations')).querySelector('input')!, '9999');
    await settle();
    await settle();
    expect(s.host.notices).toEqual([t('settings.save-failed', { message: 'limits.maxIterations: too big' })]);
    expect((s.row(t('settings.limits.maxIterations')).querySelector('input') as HTMLInputElement).value).toBe('30');
  });

  it('turns the built-in agent off and on', async () => {
    const s = await open((api) => (api.statusValue = configuredStatus()));
    (s.row(t('settings.enabled')).querySelector('.checkbox-container') as HTMLElement).click();
    await settle();
    expect(s.api.called('updateSettings')).toEqual([[{ enabled: false }]]);
  });

  it('says so when the settings cannot be loaded, and still offers the connection details', async () => {
    const s = await open((api) => api.failures.set('settings', new FakeApiError('EOFFLINE', 'unreachable', 0)));
    expect(s.el.querySelector('[data-section="model"] [role="alert"]')!.textContent).toBe(t('settings.load-failed'));
    expect(s.el.querySelector('[data-section="connect"] [data-field="address"]')).not.toBeNull();
  });
});
