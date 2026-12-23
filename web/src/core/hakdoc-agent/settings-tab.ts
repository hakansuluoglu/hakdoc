// The agent's settings tab. Everything here is the server's (`/api/agent/settings`): the provider
// and model among those the server has configured, how changes are applied, the limits, and the
// connection details for the owner's own agents. Nothing is kept in the plugin's options file.
import { PluginSettingTab, Setting } from '@obsidian';
import type { App, Plugin } from 'obsidian';
import type { AgentLimits, AgentSettings, AgentSettingsPatch, Effort, ProviderId, WriteMode } from '@shared/agent/protocol.ts';
import { ConnectSection } from './connect';
import { ExternalChanges } from './external';
import type { AgentHost } from './host';
import { configuredProviders, hostOf, providerPrivacy, providersOf } from './privacy';
import { toFailure, type AgentStore } from './store';
import { t, type StringKey } from './strings';

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The limits in display order; `minutes` ones are stored in milliseconds. */
const LIMITS: Array<{ key: keyof AgentLimits; minutes?: boolean; nullable?: boolean }> = [
  { key: 'maxOutputTokensPerTurn' },
  { key: 'maxIterations' },
  { key: 'maxTokensPerRequest' },
  { key: 'maxContextTokens' },
  { key: 'approvalTimeoutMs', minutes: true },
  { key: 'maxConcurrentTurns' },
  { key: 'taskBudgetTokens', nullable: true },
];

export interface SettingsTabDeps {
  store: AgentStore;
  host: AgentHost;
  /** Show the pane (for the set-up steps). */
  openPane(): void;
  /** The settings changed: the pane reads `showThinking` from here. */
  onSettings(settings: AgentSettings): void;
}

export class AgentSettingTab extends PluginSettingTab {
  private readonly deps: SettingsTabDeps;
  private settings: AgentSettings | null = null;
  private external: ExternalChanges | null = null;
  private generation = 0;
  /** Text-field saves waiting for the typing pause, by field. */
  private pendingSaves = new Map<string, { timer: number; patch: () => AgentSettingsPatch }>();

  constructor(app: App, plugin: Plugin, deps: SettingsTabDeps) {
    super(app, plugin);
    this.deps = deps;
  }

  display(): void {
    const generation = ++this.generation;
    const { containerEl } = this;
    this.external?.destroy();
    this.external = null;
    containerEl.empty();
    containerEl.addClass('hakdoc-agent-settings');
    const modelEl = containerEl.createDiv({ attr: { 'data-section': 'model' } });
    modelEl.createEl('p', { cls: 'hakdoc-agent-muted', text: t('loading'), attr: { role: 'status' } });

    const connectEl = containerEl.createDiv({ cls: 'hakdoc-agent-settings-section', attr: { 'data-section': 'connect' } });
    const connect = new ConnectSection(connectEl, this.deps.store.api, this.deps.host);
    void connect.load();

    const externalEl = containerEl.createDiv({ cls: 'hakdoc-agent-settings-section', attr: { 'data-section': 'external' } });
    this.external = new ExternalChanges(externalEl, this.deps.store.api, this.deps.host);
    void this.external.load();

    // What applies to the built-in agent only: after the sections that work without a model.
    const agentEl = containerEl.createDiv({ cls: 'hakdoc-agent-settings-section', attr: { 'data-section': 'agent' } });

    void Promise.all([this.deps.store.api.settings(), this.deps.store.refreshStatus()]).then(
      ([settings]) => {
        if (generation !== this.generation) return;
        this.settings = settings;
        this.deps.onSettings(settings);
        // With a model on the server the agent's own settings come first; without one, what works
        // without a model (connecting own agents) stays right under the status.
        if (this.deps.store.configured) containerEl.insertBefore(agentEl, connectEl);
        this.renderModel(modelEl);
        this.renderAgent(agentEl);
      },
      () => {
        if (generation !== this.generation) return;
        modelEl.empty();
        modelEl.createEl('p', { cls: 'hakdoc-agent-inline-error', text: t('settings.load-failed'), attr: { role: 'alert' } });
      },
    );
  }

  hide(): void {
    this.generation++;
    this.external?.destroy();
    this.external = null;
    // What was typed just before closing is saved now; dropping the timer would lose it silently.
    for (const { timer, patch } of this.pendingSaves.values()) {
      window.clearTimeout(timer);
      void this.save(patch());
    }
    this.pendingSaves.clear();
    super.hide();
  }

  private async save(patch: AgentSettingsPatch, rerender: boolean = false): Promise<void> {
    try {
      this.settings = await this.deps.store.api.updateSettings(patch);
      this.deps.onSettings(this.settings);
      await this.deps.store.refreshStatus();
    } catch (error) {
      this.deps.host.notice(t('settings.save-failed', { message: toFailure(error).message }));
      rerender = true;
      try {
        this.settings = await this.deps.store.api.settings();
      } catch {
        // Keep what is shown; the next change tries again.
      }
    }
    if (rerender) {
      const model = this.containerEl.querySelector<HTMLElement>('[data-section="model"]');
      const agent = this.containerEl.querySelector<HTMLElement>('[data-section="agent"]');
      if (model) this.renderModel(model);
      if (agent) this.renderAgent(agent);
    }
  }

  /** Text fields save a moment after the last keystroke. */
  private saveLater(key: string, patch: () => AgentSettingsPatch): void {
    const pending = this.pendingSaves.get(key);
    if (pending !== undefined) window.clearTimeout(pending.timer);
    const timer = window.setTimeout(() => {
      this.pendingSaves.delete(key);
      void this.save(patch());
    }, 700);
    this.pendingSaves.set(key, { timer, patch });
  }

  private renderModel(el: HTMLElement): void {
    const settings = this.settings;
    const status = this.deps.store.status;
    el.empty();
    if (!settings) return;
    const configured = configuredProviders(status);
    const all = providersOf(status);
    const current = configured.find((provider) => provider.id === status?.provider) ?? configured[0];

    new Setting(el).setName(t('settings.model.heading')).setHeading();

    const statusSetting = new Setting(el).setName(t('settings.status'));
    if (status && !status.enabled && settings.enabled) statusSetting.setDesc(t('settings.status.disabled'));
    else if (configured.length > 0) {
      statusSetting.setDesc(t('settings.status.ready'));
      statusSetting.addButton((button) =>
        button.setButtonText(t('settings.test.run')).onClick(async () => {
          button.setDisabled(true).setButtonText(t('settings.test.running'));
          let message: string;
          try {
            const result = await this.deps.store.api.verify();
            message = result.ok ? t('settings.test.ok') : t(`settings.test.${result.reason}` as StringKey);
          } catch (error) {
            message = t('change.error', { message: toFailure(error).message });
          }
          button.setDisabled(false).setButtonText(t('settings.test.run'));
          statusSetting.setDesc(message);
        }),
      );
    } else {
      statusSetting.setDesc(t('settings.status.none'));
      statusSetting.addButton((button) =>
        button
          .setButtonText(t('settings.status.setup'))
          .setCta()
          .onClick(() => this.deps.openPane()),
      );
    }

    if (configured.length > 1) {
      new Setting(el)
        .setName(t('settings.provider'))
        .setDesc(t('settings.provider.desc'))
        .addDropdown((dropdown) => {
          dropdown.addOption('', t('settings.provider.auto'));
          for (const provider of configured) dropdown.addOption(provider.id, provider.label);
          dropdown.setValue(settings.provider && configured.some((provider) => provider.id === settings.provider) ? settings.provider : '');
          dropdown.onChange((value) => void this.save({ provider: value === '' ? null : (value as ProviderId) }, true));
        });
    } else if (configured.length === 1) {
      const only = configured[0];
      new Setting(el)
        .setName(t('settings.provider'))
        .setDesc(t('settings.provider.single'))
        .then((setting) => setting.controlEl.createSpan({ cls: 'hakdoc-agent-setting-value', text: only?.label ?? '' }));
    }

    if (all.some((provider) => provider.id === 'anthropic' && provider.configured)) {
      new Setting(el)
        .setName(t('settings.model'))
        .setDesc(t('settings.model.desc'))
        .addDropdown((dropdown) => {
          for (const model of settings.models) dropdown.addOption(model.id, model.label);
          if (!settings.models.some((model) => model.id === settings.model)) dropdown.addOption(settings.model, settings.model);
          dropdown.setValue(settings.model);
          dropdown.onChange((value) => void this.save({ model: value }));
        });
    }
    const openai = all.find((provider) => provider.id === 'openai' && provider.configured);
    if (openai) {
      new Setting(el)
        .setName(t('settings.openai-model'))
        .setDesc(t('settings.openai-model.desc', { host: hostOf(openai.baseUrl) || openai.label }))
        .addText((text) => {
          text.setPlaceholder(openai.model ?? t('settings.openai-model.placeholder')).setValue(settings.openaiModel ?? '');
          text.inputEl.setAttribute('aria-label', t('settings.openai-model'));
          text.onChange((value) => this.saveLater('openaiModel', () => ({ openaiModel: value.trim() === '' ? null : value.trim() })));
        });
    }
    if (configured.length > 0) {
      new Setting(el)
        .setName(t('settings.effort'))
        .setDesc(t('settings.effort.desc'))
        .addDropdown((dropdown) => {
          for (const effort of EFFORTS) dropdown.addOption(effort, effort);
          dropdown.setValue(settings.effort);
          dropdown.onChange((value) => void this.save({ effort: value as Effort }));
        });
    }
    new Setting(el)
      .setName(t('settings.enabled'))
      .setDesc(t('settings.enabled.desc'))
      .addToggle((toggle) => toggle.setValue(settings.enabled).onChange((value) => void this.save({ enabled: value }, true)));

    const privacy = el.createDiv({ cls: 'hakdoc-agent-settings-privacy', attr: { 'data-section': 'privacy' } });
    privacy.createEl('h4', { cls: 'hakdoc-agent-settings-subheading', text: t('settings.privacy.heading') });
    if (configured.length === 0) privacy.createEl('p', { cls: 'hakdoc-agent-privacy', text: providerPrivacy(undefined, 'settings') });
    else for (const provider of configured.length > 1 ? configured : [current]) privacy.createEl('p', { cls: 'hakdoc-agent-privacy', text: providerPrivacy(provider, 'settings') });
    privacy.createEl('p', { cls: 'hakdoc-agent-privacy', text: t('settings.privacy.outside') });
  }

  private renderAgent(el: HTMLElement): void {
    const settings = this.settings;
    el.empty();
    if (!settings) return;
    new Setting(el).setName(t('settings.writing.heading')).setHeading();
    new Setting(el)
      .setName(t('settings.mode'))
      .setDesc(t('settings.mode.desc'))
      .addDropdown((dropdown) => {
        dropdown.addOption('ask', t('composer.mode.ask'));
        dropdown.addOption('auto', t('composer.mode.auto'));
        dropdown.setValue(settings.writeMode);
        dropdown.onChange((value) => void this.save({ writeMode: value as WriteMode }));
      });
    new Setting(el)
      .setName(t('settings.excluded'))
      .setDesc(t('settings.excluded.desc'))
      .setClass('hakdoc-agent-setting-wide')
      .addTextArea((area) => {
        area.setPlaceholder(t('settings.excluded.placeholder')).setValue(settings.excludedFolders.join('\n'));
        area.inputEl.rows = 3;
        area.inputEl.setAttribute('aria-label', t('settings.excluded'));
        area.onChange((value) =>
          this.saveLater('excludedFolders', () => ({
            excludedFolders: value
              .split('\n')
              .map((line) => line.trim().replace(/^\/+|\/+$/g, ''))
              .filter(Boolean),
          })),
        );
      });
    new Setting(el)
      .setName(t('settings.instructions'))
      .setDesc(t('settings.instructions.desc'))
      .setClass('hakdoc-agent-setting-wide')
      .addTextArea((area) => {
        area.setValue(settings.instructions);
        area.inputEl.rows = 4;
        area.inputEl.setAttribute('aria-label', t('settings.instructions'));
        area.inputEl.setAttribute('dir', 'auto');
        area.onChange((value) => this.saveLater('instructions', () => ({ instructions: value })));
      });
    new Setting(el)
      .setName(t('settings.thinking'))
      .setDesc(t('settings.thinking.desc'))
      .addToggle((toggle) => toggle.setValue(settings.showThinking).onChange((value) => void this.save({ showThinking: value })));

    new Setting(el).setName(t('settings.limits.heading')).setDesc(t('settings.limits.desc')).setHeading();
    for (const limit of LIMITS) {
      const raw = settings.limits[limit.key];
      const shown = raw === null ? '' : String(limit.minutes ? Math.round((raw as number) / 60000) : raw);
      const name = t(`settings.limits.${limit.key}` as StringKey);
      new Setting(el).setName(name).addText((text) => {
        text.setValue(shown);
        if (limit.nullable) text.setPlaceholder(t('settings.limits.off'));
        text.inputEl.setAttribute('inputmode', 'numeric');
        text.inputEl.setAttribute('aria-label', name);
        text.inputEl.addClass('hakdoc-agent-setting-number');
        // Saved when the field is left: the server checks the range, and half-typed numbers are not sent.
        text.inputEl.addEventListener('change', () => {
          const value = text.getValue().trim();
          if (value === '' && limit.nullable) {
            void this.save({ limits: { [limit.key]: null } });
            return;
          }
          const number = Number(value);
          if (value === '' || !Number.isFinite(number)) {
            text.setValue(shown);
            return;
          }
          void this.save({ limits: { [limit.key]: Math.round(limit.minutes ? number * 60000 : number) } });
        });
      });
    }
  }
}
