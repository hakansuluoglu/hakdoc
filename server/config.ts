import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agentOptionsFromEnv, type AgentRuntimeOptions } from './agent/config.ts';
import { mcpOptionsFromEnv, type McpOptions } from './mcp/index.ts';

export interface ServerConfig {
  /** Interface to bind. Keep it on loopback; HTTPS is terminated by `tailscale serve`. */
  host: string;
  port: number;
  /** Absolute path of the vault folder (plain Markdown files plus `.obsidian/`). */
  vaultDir: string;
  /** Name shown for the vault (`vault.getName()`); the folder name when unset. */
  vaultName?: string;
  /** Absolute path for server-side state that must not live in the vault (agent sessions, secrets). */
  dataDir: string;
  /** Absolute path of the built web client. */
  webDir: string;
  version: string;
  /** Follow symlinks that point outside the vault folder. Off by default. */
  followSymlinks: boolean;
  /** Private hosts (`name` or `name:port`) that plugins may reach through the request proxy. */
  proxyAllowHosts: string[];
  /** Extra host names the API answers to, besides loopback, IP addresses and tailnet names. */
  allowedHosts?: string[];
  /**
   * What the built-in agent takes from the environment: the API key (`ANTHROPIC_API_KEY`, held so it
   * cannot be printed or serialised), `HAKDOC_AGENT_MODEL` and `HAKDOC_AGENT_ENABLED`. Unset means
   * the agent reports "not configured"; everything else works without it.
   */
  agent?: AgentRuntimeOptions;
  /**
   * The MCP endpoint for the owner's own agents: `HAKDOC_MCP` (off switch), `HAKDOC_MCP_WRITES`
   * (read-only switch) and `HAKDOC_MCP_TOKEN`. Unset means on, writable, with a minted token.
   */
  mcp?: McpOptions;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function findRepoRoot(): string {
  // Source layout: <root>/server/config.ts. Bundled layout: <root>/dist/server/index.mjs.
  for (const candidate of [path.resolve(here, '..'), path.resolve(here, '../..')]) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return path.resolve(here, '..');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const root = findRepoRoot();
  let version = '0.0.0';
  try {
    version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  } catch {
    // Version is informational only.
  }
  const vaultDir = path.resolve(env.HAKDOC_VAULT ?? path.join(os.homedir(), 'Documents', 'hakdoc-vault'));
  fs.mkdirSync(vaultDir, { recursive: true });
  const dataDir = path.resolve(env.HAKDOC_DATA_DIR ?? path.join(os.homedir(), '.local', 'share', 'hakdoc'));
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return {
    host: env.HAKDOC_HOST ?? '127.0.0.1',
    port: Number(env.HAKDOC_PORT ?? 14296),
    vaultDir,
    vaultName: env.HAKDOC_VAULT_NAME?.trim() || undefined,
    dataDir,
    webDir: path.resolve(env.HAKDOC_WEB_DIR ?? path.join(root, 'dist', 'web')),
    version,
    followSymlinks: env.HAKDOC_FOLLOW_SYMLINKS === '1',
    allowedHosts: (env.HAKDOC_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
    proxyAllowHosts: (env.HAKDOC_PROXY_ALLOW ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
    agent: agentOptionsFromEnv(env),
    mcp: mcpOptionsFromEnv(env),
  };
}
