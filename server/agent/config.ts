import fs from 'node:fs/promises';
import path from 'node:path';
import { inspect } from 'node:util';
import { z } from 'zod';
import type { AgentSettings, AgentSettingsPatch, AgentStatus, ProviderId, ProviderStatus } from '../../shared/agent/protocol.ts';
import { isHiddenPath, normalizeVaultPath } from '../vault/paths.ts';
import { AgentError } from './errors.ts';
import type { ModelBackend } from './backend.ts';

export const API_KEY_ENV = 'ANTHROPIC_API_KEY';

/**
 * Holds the API key so that it cannot leak by accident: it does not show up in `JSON.stringify`,
 * `console.log` or string concatenation. Only the model backend calls `reveal()`.
 */
export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toJSON(): undefined {
    return undefined;
  }

  toString(): string {
    return '[secret]';
  }

  [inspect.custom](): string {
    return '[secret]';
  }
}

/** What the server process hands the agent: values from the environment, plus a seam for tests. */
export interface AgentRuntimeOptions {
  /** `ANTHROPIC_API_KEY`. The only place the key comes from; absent means "not configured". */
  apiKey?: SecretValue;
  /** `HAKDOC_AGENT_MODEL`: overrides `model` from the settings file. */
  model?: string;
  /** `HAKDOC_AGENT_ENABLED=0`: overrides `enabled` from the settings file. */
  disabled?: boolean;
  /** `ANTHROPIC_BASE_URL`: where the API is reached, for an owner who routes it through a gateway. */
  baseUrl?: string;
  /**
   * A second provider that speaks the Chat Completions format: OpenAI, OpenRouter, Groq, or a local
   * server such as Ollama. Configured when `OPENAI_BASE_URL` or `OPENAI_API_KEY` is set. The base
   * URL is server configuration only: it is never taken from a request or from the settings file.
   */
  openai?: { baseUrl: string; apiKey?: SecretValue; model?: string };
  /** `HAKDOC_AGENT_PROVIDER`: which provider to use when the owner has not chosen one in settings. */
  provider?: ProviderId;
  /** Shown to the user while no key is configured. */
  setup?: { file: string; apply: string };
  /** Tests install a scripted backend here; production leaves it unset and gets the real providers. */
  createBackend?: (apiKey: SecretValue, provider: ProviderId) => ModelBackend;
}

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** An address as it may be shown: without credentials or a query string someone put into the URL. */
function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function openaiFromEnv(env: NodeJS.ProcessEnv): AgentRuntimeOptions['openai'] {
  const key = env.OPENAI_API_KEY?.trim();
  const base = env.OPENAI_BASE_URL?.trim();
  if (!key && !base) return undefined;
  let baseUrl = DEFAULT_OPENAI_BASE_URL;
  if (base) {
    try {
      const parsed = new URL(base);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('not http');
      baseUrl = base.replace(/\/+$/, '');
    } catch {
      console.warn('[hakdoc] OPENAI_BASE_URL is not an http(s) URL and is ignored');
      if (!key) return undefined;
    }
  }
  const model = env.HAKDOC_OPENAI_MODEL?.trim();
  return { baseUrl, ...(key ? { apiKey: new SecretValue(key) } : {}), ...(model ? { model } : {}) };
}

export function agentOptionsFromEnv(env: NodeJS.ProcessEnv): AgentRuntimeOptions {
  const key = env[API_KEY_ENV]?.trim();
  return {
    apiKey: key ? new SecretValue(key) : undefined,
    model: env.HAKDOC_AGENT_MODEL?.trim() || undefined,
    disabled: env.HAKDOC_AGENT_ENABLED === '0',
    baseUrl: env.ANTHROPIC_BASE_URL?.trim() || undefined,
    openai: openaiFromEnv(env),
    provider: env.HAKDOC_AGENT_PROVIDER === 'anthropic' || env.HAKDOC_AGENT_PROVIDER === 'openai' ? env.HAKDOC_AGENT_PROVIDER : undefined,
    setup: {
      file: env.HAKDOC_AGENT_SETUP_FILE?.trim() || '~/hakdoc/.env',
      apply: env.HAKDOC_AGENT_SETUP_APPLY?.trim() || 'docker compose up -d',
    },
  };
}

export const DEFAULT_SETTINGS: AgentSettings = {
  version: 1,
  enabled: true,
  provider: null,
  model: 'claude-opus-5-6',
  openaiModel: null,
  quickModel: null,
  effort: 'medium',
  writeMode: 'ask',
  showThinking: true,
  instructions: '',
  excludedFolders: [],
  models: [
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
    { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  ],
  limits: {
    maxOutputTokensPerTurn: 48_000,
    maxIterations: 30,
    maxTokensPerRequest: 32_000,
    taskBudgetTokens: null,
    maxContextTokens: 400_000,
    approvalTimeoutMs: 1_800_000,
    maxConcurrentTurns: 2,
  },
};

const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/, 'model id has characters a model id cannot have');

const limitsSchema = z
  .object({
    maxOutputTokensPerTurn: z.number().int().min(1_000).max(2_000_000),
    maxIterations: z.number().int().min(1).max(200),
    // The API caps a response at 128 000 output tokens on the current models.
    maxTokensPerRequest: z.number().int().min(1_024).max(128_000),
    taskBudgetTokens: z.number().int().min(20_000).max(10_000_000).nullable(),
    maxContextTokens: z.number().int().min(10_000).max(1_000_000),
    approvalTimeoutMs: z.number().int().min(1_000).max(86_400_000),
    maxConcurrentTurns: z.number().int().min(1).max(8),
  })
  .loose();

const settingsSchema = z
  .object({
    version: z.literal(1),
    enabled: z.boolean(),
    provider: z.enum(['anthropic', 'openai']).nullable(),
    model: modelId,
    openaiModel: modelId.nullable(),
    quickModel: modelId.nullable(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
    writeMode: z.enum(['ask', 'auto']),
    showThinking: z.boolean(),
    instructions: z.string().max(20_000),
    excludedFolders: z.array(z.string().min(1).max(1_000)).max(200),
    models: z
      .array(z.object({ id: modelId, label: z.string().min(1).max(100) }).loose())
      .min(1)
      .max(50),
    limits: limitsSchema,
  })
  .loose();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || 'settings'}: ${issue.message}`)
    .join('; ');
}

/** Folders are stored normalised; a hidden one would be pointless (dot-folders are already invisible). */
function normalizeExcluded(folders: string[]): string[] {
  const out: string[] = [];
  for (const folder of folders) {
    let normalized: string;
    try {
      normalized = normalizeVaultPath(folder);
    } catch {
      throw new AgentError('EINVAL', `excludedFolders: "${folder}" is not a vault path`);
    }
    if (normalized === '') throw new AgentError('EINVAL', 'excludedFolders: the vault root cannot be excluded');
    if (!isHiddenPath(normalized) && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/** Merge a stored or patched object over the defaults and validate the result. */
function buildSettings(base: AgentSettings, patch: Record<string, unknown>): AgentSettings {
  const merged: Record<string, unknown> = { ...base, ...patch };
  merged.version = 1;
  merged.limits = { ...base.limits, ...(isPlainObject(patch.limits) ? patch.limits : {}) };
  const parsed = settingsSchema.safeParse(merged);
  if (!parsed.success) throw new AgentError('EINVAL', `invalid agent settings (${describeIssues(parsed.error)})`);
  const settings = parsed.data as AgentSettings;
  settings.excludedFolders = normalizeExcluded(settings.excludedFolders);
  return settings;
}

/**
 * The agent's settings file plus the values that come from the environment. The file never holds a
 * key; `keyConfigured` only reports whether the server process was started with one.
 */
export class AgentConfig {
  readonly agentDir: string;
  readonly options: AgentRuntimeOptions;
  private readonly file: string;
  private stored: AgentSettings = structuredClone(DEFAULT_SETTINGS);
  private storageError: string | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string, options: AgentRuntimeOptions = {}) {
    this.agentDir = path.join(dataDir, 'agent');
    this.file = path.join(this.agentDir, 'settings.json');
    this.options = options;
  }

  /** Creates the storage folders and reads the settings file. Never throws: a failure is a status. */
  async init(): Promise<void> {
    try {
      for (const sub of ['', 'sessions', 'changes', 'snapshots']) {
        await fs.mkdir(path.join(this.agentDir, sub), { recursive: true, mode: 0o700 });
      }
      // A folder that exists but cannot be written to is as unusable as a missing one.
      await fs.access(this.agentDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch (error) {
      this.storageError = (error as NodeJS.ErrnoException).code ?? 'unavailable';
      return;
    }
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (isPlainObject(parsed)) this.stored = buildSettings(DEFAULT_SETTINGS, parsed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A damaged or invalid file must not take the agent down: run on defaults and say so once.
        console.warn('[hakdoc] agent settings file is unreadable; using defaults');
      }
    }
  }

  get storage(): 'ok' | 'unavailable' {
    return this.storageError === null ? 'ok' : 'unavailable';
  }

  /** Whether the server environment configures this provider. */
  isConfigured(provider: ProviderId): boolean {
    return provider === 'anthropic' ? this.options.apiKey !== undefined : this.options.openai !== undefined;
  }

  /** True when any model provider is configured. (The MCP endpoint needs none.) */
  get keyConfigured(): boolean {
    return this.isConfigured('anthropic') || this.isConfigured('openai');
  }

  /**
   * The provider new chats use: the owner's choice in settings when that provider is configured,
   * otherwise the server's default, otherwise whichever one is configured.
   */
  get provider(): ProviderId {
    const chosen = this.stored.provider;
    if (chosen && this.isConfigured(chosen)) return chosen;
    if (this.options.provider && this.isConfigured(this.options.provider)) return this.options.provider;
    if (this.isConfigured('anthropic')) return 'anthropic';
    if (this.isConfigured('openai')) return 'openai';
    return chosen ?? this.options.provider ?? 'anthropic';
  }

  /** The model a new chat uses with `provider`, or `null` when none is named. */
  modelOf(provider: ProviderId): string | null {
    if (provider === 'anthropic') return this.options.model ?? this.stored.model;
    return this.stored.openaiModel ?? this.options.openai?.model ?? null;
  }

  /** The key of a configured provider. An OpenAI-compatible server may need none: then it is empty. */
  keyOf(provider: ProviderId): SecretValue {
    return (provider === 'anthropic' ? this.options.apiKey : this.options.openai?.apiKey) ?? new SecretValue('');
  }

  providers(): ProviderStatus[] {
    return [
      { id: 'anthropic', label: 'Claude API', configured: this.isConfigured('anthropic'), model: this.modelOf('anthropic') },
      {
        id: 'openai',
        label: 'OpenAI-compatible',
        configured: this.isConfigured('openai'),
        model: this.modelOf('openai'),
        ...(this.options.openai ? { baseUrl: displayUrl(this.options.openai.baseUrl) } : {}),
      },
    ];
  }

  /** The settings as stored (what `GET /settings` shows and `PUT` edits). */
  get storedSettings(): AgentSettings {
    return this.stored;
  }

  /** The settings in force: the file with the environment overrides applied. */
  get current(): AgentSettings {
    const settings = structuredClone(this.stored);
    if (this.options.model) {
      settings.model = this.options.model;
      if (!settings.models.some((model) => model.id === settings.model)) {
        settings.models = [{ id: settings.model, label: settings.model }, ...settings.models];
      }
    }
    if (this.options.disabled) settings.enabled = false;
    return settings;
  }

  status(): AgentStatus {
    const settings = this.current;
    const provider = this.provider;
    const status: AgentStatus = {
      enabled: settings.enabled,
      keyConfigured: this.keyConfigured,
      storage: this.storage,
      provider,
      model: this.modelOf(provider) ?? '',
      providers: this.providers(),
      effort: settings.effort,
      writeMode: settings.writeMode,
      models: settings.models.map(({ id, label }) => ({ id, label })),
      limits: {
        maxOutputTokensPerTurn: settings.limits.maxOutputTokensPerTurn,
        maxIterations: settings.limits.maxIterations,
      },
    };
    if (!this.keyConfigured) {
      const file = this.options.setup?.file ?? '~/hakdoc/.env';
      const apply = this.options.setup?.apply ?? 'docker compose up -d';
      status.setup = {
        envVar: API_KEY_ENV,
        file,
        apply,
        options: [
          {
            id: 'anthropic',
            title: 'Claude API',
            lines: [`${API_KEY_ENV}=<your key>`],
            note: 'Uses the Claude API with a key of your own. Note text the agent reads is sent to that API.',
          },
          {
            id: 'openai',
            title: 'A local model, or another OpenAI-compatible provider',
            lines: ['OPENAI_BASE_URL=http://<host>:11434/v1', 'HAKDOC_OPENAI_MODEL=<model name>'],
            note:
              'For a model you run yourself, for example with Ollama on this server or another machine on your tailnet (the address above is Ollama\'s default port). ' +
              'No key is needed; with a hosted provider add OPENAI_API_KEY as well. Small local models often do not use tools reliably, ' +
              'and the model needs a large context window for agent work (with Ollama, start it with OLLAMA_CONTEXT_LENGTH=64000 or more).',
          },
          {
            id: 'mcp',
            title: 'Use an agent you already have',
            lines: [],
            note: 'Claude Code and other MCP clients can work on your notes through this server\'s MCP endpoint, with no key here at all. The connection details are in the agent settings.',
          },
        ],
      };
    }
    return status;
  }

  async update(patch: unknown): Promise<AgentSettings> {
    if (!isPlainObject(patch)) throw new AgentError('EINVAL', 'settings must be a JSON object');
    if (this.storage !== 'ok') throw new AgentError('EAGENT_STORAGE', 'the agent data directory is not available');
    // A key must never end up in this file, whatever a client sends.
    for (const name of Object.keys(patch)) {
      if (/key|secret|token$/i.test(name) && !(name in DEFAULT_SETTINGS)) {
        throw new AgentError('EINVAL', `"${name}" cannot be stored in settings; keys are read from the server environment`);
      }
      // Where a provider is reached is the server's configuration. A client that could set it
      // could make the server send note text, and a key, to an address of its choosing.
      if (/url|host|endpoint/i.test(name) && !(name in DEFAULT_SETTINGS)) {
        throw new AgentError('EINVAL', `"${name}" cannot be stored in settings; a provider's address is set in the server environment`);
      }
    }
    const chosen = patch.provider;
    if ((chosen === 'anthropic' || chosen === 'openai') && !this.isConfigured(chosen)) {
      throw new AgentError('EINVAL', `the ${chosen} provider is not configured on the server; it is set up in the server environment`);
    }
    const next = buildSettings(this.stored, patch as AgentSettingsPatch as Record<string, unknown>);
    this.stored = next;
    this.writing = this.writing.then(async () => {
      const temp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.stored, null, 2) + '\n', { mode: 0o600 });
      await fs.rename(temp, this.file);
    });
    await this.writing;
    return next;
  }
}
