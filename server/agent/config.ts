import fs from 'node:fs/promises';
import path from 'node:path';
import { inspect } from 'node:util';
import { z } from 'zod';
import type { AgentSettings, AgentSettingsPatch, AgentStatus } from '../../shared/agent/protocol.ts';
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
  /** Shown to the user while no key is configured. */
  setup?: { file: string; apply: string };
  /** Tests install a scripted backend here; production leaves it unset and gets the Claude API. */
  createBackend?: (apiKey: SecretValue) => ModelBackend;
}

export function agentOptionsFromEnv(env: NodeJS.ProcessEnv): AgentRuntimeOptions {
  const key = env[API_KEY_ENV]?.trim();
  return {
    apiKey: key ? new SecretValue(key) : undefined,
    model: env.HAKDOC_AGENT_MODEL?.trim() || undefined,
    disabled: env.HAKDOC_AGENT_ENABLED === '0',
    baseUrl: env.ANTHROPIC_BASE_URL?.trim() || undefined,
    setup: {
      file: env.HAKDOC_AGENT_SETUP_FILE?.trim() || '~/hakdoc/.env',
      apply: env.HAKDOC_AGENT_SETUP_APPLY?.trim() || 'docker compose up -d',
    },
  };
}

export const DEFAULT_SETTINGS: AgentSettings = {
  version: 1,
  enabled: true,
  provider: 'anthropic',
  model: 'claude-opus-5-6',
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
    provider: z.literal('anthropic'),
    model: modelId,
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
  merged.provider = 'anthropic';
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

  get keyConfigured(): boolean {
    return this.options.apiKey !== undefined;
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
    const status: AgentStatus = {
      enabled: settings.enabled,
      keyConfigured: this.keyConfigured,
      storage: this.storage,
      provider: 'anthropic',
      model: settings.model,
      effort: settings.effort,
      writeMode: settings.writeMode,
      models: settings.models.map(({ id, label }) => ({ id, label })),
      limits: {
        maxOutputTokensPerTurn: settings.limits.maxOutputTokensPerTurn,
        maxIterations: settings.limits.maxIterations,
      },
    };
    if (!this.keyConfigured) {
      status.setup = {
        envVar: API_KEY_ENV,
        file: this.options.setup?.file ?? '~/hakdoc/.env',
        apply: this.options.setup?.apply ?? 'docker compose up -d',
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
        throw new AgentError('EINVAL', `"${name}" cannot be stored in settings; the API key is read from ${API_KEY_ENV}`);
      }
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
