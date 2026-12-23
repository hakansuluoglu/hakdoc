// Where note text goes with a given provider, said exactly: to a cloud provider, or to a model on
// the owner's own machines.
import type { AgentStatus, ProviderStatus } from '@shared/agent/protocol.ts';
import { t } from './strings';

/** Host part of a provider address, for display. */
export function hostOf(baseUrl: string | undefined): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * True when the address is on the owner's own machines: loopback, a private or link-local range,
 * the tailnet range, or a name without a public suffix (`pi`, `box.local`, `mac.tailnet.ts.net`).
 */
export function isOwnMachine(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  host = host.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(':')) return /^f[cd]/.test(host) || host.startsWith('fe80');
  return !host.includes('.') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal') || host.endsWith('.ts.net');
}

export type PrivacyContext = 'welcome' | 'settings';

/** One sentence for the provider a chat uses. */
export function providerPrivacy(provider: ProviderStatus | undefined, context: PrivacyContext): string {
  if (!provider || !provider.configured) return context === 'settings' ? t('settings.privacy.none') : '';
  if (provider.id === 'openai') {
    const host = hostOf(provider.baseUrl) || provider.label;
    if (isOwnMachine(provider.baseUrl)) return t(context === 'settings' ? 'settings.privacy.local' : 'welcome.privacy.local', { host });
    return t(context === 'settings' ? 'settings.privacy.openai' : 'welcome.privacy.openai', { host });
  }
  return t(context === 'settings' ? 'settings.privacy.cloud' : 'welcome.privacy.cloud', { provider: provider.label });
}

/** The provider entries of a status, tolerating a server that predates the list. */
export function providersOf(status: AgentStatus | null): ProviderStatus[] {
  if (!status) return [];
  if (status.providers && status.providers.length > 0) return status.providers;
  return [{ id: status.provider, label: status.provider === 'openai' ? 'OpenAI-compatible' : 'Claude API', configured: status.keyConfigured, model: status.model || null }];
}

export function configuredProviders(status: AgentStatus | null): ProviderStatus[] {
  return providersOf(status).filter((provider) => provider.configured);
}

/**
 * Whether the agent is kept away from a path: inside a dot-folder, or inside a folder the owner
 * excluded in the agent settings. The server enforces this; the pane uses it so that it does not
 * offer, or send along, a note the server would refuse (design/agent.md §7.1).
 */
export function isHiddenFromAgent(path: string, excludedFolders: readonly string[]): boolean {
  if (path.split('/').some((segment) => segment.startsWith('.'))) return true;
  return excludedFolders.some((folder) => folder !== '' && (path === folder || path.startsWith(`${folder}/`)));
}
