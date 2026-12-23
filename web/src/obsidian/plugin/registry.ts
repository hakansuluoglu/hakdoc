// Client for the public community registry (vault-format §5). Every request goes through
// `requestUrl`, i.e. the server's request proxy, straight to the public GitHub locations; nothing is
// sent anywhere else (in particular not the theme download counter upstream posts to).
import type * as O from 'obsidian';
import { apiVersion } from '../base/api-version';
import { requestUrl } from '../base/request';

export interface RegistryEndpoints {
  /** Origin of raw repository files: `<raw>/<owner>/<repo>/HEAD/<path>`. */
  raw: string;
  /** Origin of release assets: `<github>/<owner>/<repo>/releases/download/<tag>/<file>`. */
  github: string;
}

const DEFAULT_ENDPOINTS: RegistryEndpoints = { raw: 'https://raw.githubusercontent.com', github: 'https://github.com' };
/** localStorage key that redirects the registry to a stub (`{"raw": "...", "github": "..."}`); used by tests only. */
export const ENDPOINTS_STORAGE_KEY = 'hakdoc-registry-endpoints';
const REGISTRY_REPO = 'obsidianmd/obsidian-releases';
const LIST_CACHE_MS = 5 * 60 * 1000;

let endpointOverride: RegistryEndpoints | null = null;

/** Points the registry at other origins (a local stub in tests); `null` restores the public ones. */
export function setRegistryEndpoints(endpoints: Partial<RegistryEndpoints> | null): void {
  endpointOverride = endpoints ? { ...DEFAULT_ENDPOINTS, ...endpoints } : null;
  cache.clear();
}

export function getRegistryEndpoints(): RegistryEndpoints {
  if (endpointOverride) return endpointOverride;
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(ENDPOINTS_STORAGE_KEY);
    if (stored) return { ...DEFAULT_ENDPOINTS, ...(JSON.parse(stored) as Partial<RegistryEndpoints>) };
  } catch {
    // An unreadable override means "no override".
  }
  return DEFAULT_ENDPOINTS;
}

export interface RegistryPlugin {
  id: string;
  name: string;
  author: string;
  description: string;
  repo: string;
}

export interface RegistryPluginStats {
  downloads: number;
  updated: number;
}

export interface RegistryTheme {
  name: string;
  author: string;
  repo: string;
  screenshot?: string;
  modes?: Array<'dark' | 'light'>;
  legacy?: boolean;
}

export interface ThemeManifest {
  name: string;
  version?: string;
  minAppVersion?: string;
  author?: string;
  authorUrl?: string;
  fundingUrl?: string;
}

export interface PluginRelease {
  manifest: O.PluginManifest;
  manifestText: string;
  mainJs: string;
  /** `null` when the release has no stylesheet. */
  stylesCss: string | null;
}

export interface ThemeDownload {
  manifest: ThemeManifest;
  manifestText: string;
  css: string;
}

/** A request that produced an HTTP error status (as opposed to no response at all). */
export class RegistryHttpError extends Error {
  status: number;
  url: string;

  constructor(status: number, url: string) {
    super(`Request failed, status ${status} (${url})`);
    this.status = status;
    this.url = url;
  }
}

export function rawUrl(repo: string, path: string): string {
  return `${getRegistryEndpoints().raw}/${repo}/HEAD/${path}`;
}

export function releaseUrl(repo: string, version: string, file: string): string {
  // The tag is the bare version string; no `v` prefix is added.
  return `${getRegistryEndpoints().github}/${repo}/releases/download/${version}/${file}`;
}

async function fetchText(url: string): Promise<string> {
  const response = await requestUrl({ url, throw: false });
  if (response.status >= 400) throw new RegistryHttpError(response.status, url);
  return response.text;
}

async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T;
}

const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < LIST_CACHE_MS) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  // A failed download must not be remembered for five minutes.
  value.catch(() => cache.delete(key));
  return value;
}

export function fetchPluginList(): Promise<RegistryPlugin[]> {
  return cached('plugins', async () => {
    const list = await fetchJson<unknown>(rawUrl(REGISTRY_REPO, 'community-plugins.json'));
    return Array.isArray(list) ? (list.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.repo === 'string') as RegistryPlugin[]) : [];
  });
}

/** Download counts and last-update times; decoration only, so a failure yields an empty map. */
export function fetchPluginStats(): Promise<Record<string, RegistryPluginStats>> {
  return cached('plugin-stats', async () => {
    try {
      return (await fetchJson<Record<string, RegistryPluginStats>>(rawUrl(REGISTRY_REPO, 'community-plugin-stats.json'))) ?? {};
    } catch {
      return {};
    }
  });
}

export function fetchThemeList(): Promise<RegistryTheme[]> {
  return cached('themes', async () => {
    const list = await fetchJson<unknown>(rawUrl(REGISTRY_REPO, 'community-css-themes.json'));
    return Array.isArray(list) ? (list.filter((entry) => entry && typeof entry.name === 'string' && typeof entry.repo === 'string') as RegistryTheme[]) : [];
  });
}

/** Plugin id -> versions that must not be enabled; a failure yields "nothing is blocked". */
export function fetchDeprecations(): Promise<Record<string, string[]>> {
  return cached('deprecations', async () => {
    try {
      return (await fetchJson<Record<string, string[]>>(rawUrl(REGISTRY_REPO, 'community-plugin-deprecation.json'))) ?? {};
    } catch {
      return {};
    }
  });
}

export function fetchReadme(repo: string): Promise<string> {
  return fetchText(rawUrl(repo, 'README.md'));
}

export function fetchHeadManifest<T = O.PluginManifest>(repo: string): Promise<T> {
  return fetchJson<T>(rawUrl(repo, 'manifest.json'));
}

function versionParts(version: unknown): number[] | null {
  if (typeof version !== 'string') return null;
  const core = version.trim().split(/[-+]/)[0] as string;
  const numbers = core.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  return numbers.length === 0 || numbers.some(Number.isNaN) ? null : numbers;
}

/**
 * Numeric comparison per dot-separated component. An unparsable right-hand side counts as "not
 * newer" (the result is 0), an unparsable left-hand side as older.
 */
export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  if (!right) return 0;
  if (!left) return -1;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Chooses the version to install from a repo (vault-format §5.3): the HEAD manifest's version when
 * its `minAppVersion` is satisfied, otherwise the highest entry of `versions.json` that is.
 * Resolves to `null` when nothing fits or `versions.json` cannot be read.
 */
export async function resolveVersion(repo: string, headManifest: { version?: string; minAppVersion?: string }, appVersion: string = apiVersion): Promise<string | null> {
  const min = headManifest.minAppVersion;
  if (!min || compareVersions(appVersion, min) >= 0) return headManifest.version ?? null;
  let versions: Record<string, string>;
  try {
    versions = await fetchJson<Record<string, string>>(rawUrl(repo, 'versions.json'));
  } catch {
    return null;
  }
  if (!versions || typeof versions !== 'object') return null;
  let best: string | null = null;
  for (const [version, required] of Object.entries(versions)) {
    if (typeof required !== 'string' || compareVersions(appVersion, required) < 0) continue;
    if (best === null || compareVersions(version, best) > 0) best = version;
  }
  return best;
}

/**
 * Removes inline base64 source-map comment lines. The installer stores `main.js` without them and
 * marks the file, so the loader does not have to scan megabytes again (plugin-loader §2.5).
 */
export function stripSourceMap(source: string): string {
  return source.replace(/^[ \t]*\/\/[#@][ \t]*sourceMappingURL=data:[^\n]*(?:\n|$)/gm, '');
}

export const NO_SOURCEMAP_MARKER = '/* nosourcemap */';

/** Downloads the three release assets of one plugin version; a missing `styles.css` is not an error. */
export async function downloadPluginRelease(repo: string, version: string): Promise<PluginRelease> {
  const manifestText = await fetchText(releaseUrl(repo, version, 'manifest.json'));
  const mainJs = await fetchText(releaseUrl(repo, version, 'main.js'));
  let stylesCss: string | null = null;
  try {
    stylesCss = await fetchText(releaseUrl(repo, version, 'styles.css'));
  } catch (error) {
    // Any HTTP error status means "this release has no stylesheet"; only a transport failure aborts.
    if (!(error instanceof RegistryHttpError)) throw error;
  }
  return { manifest: JSON.parse(manifestText) as O.PluginManifest, manifestText, mainJs, stylesCss };
}

/** Downloads a theme (vault-format §5.5): release assets, the files at HEAD when the release has none, or the legacy single file. */
export async function downloadTheme(entry: RegistryTheme): Promise<ThemeDownload> {
  let head: ThemeManifest | null = null;
  try {
    head = await fetchHeadManifest<ThemeManifest>(entry.repo);
  } catch (error) {
    if (!(error instanceof RegistryHttpError) && !(error instanceof SyntaxError)) throw error;
  }
  if (!head) {
    // Legacy theme: no readable manifest at HEAD. The stylesheet is `obsidian.css`, the manifest is synthesised.
    const css = await fetchText(rawUrl(entry.repo, 'obsidian.css'));
    const manifest: ThemeManifest = { name: entry.name, version: '0.0.0', minAppVersion: '0.16.0', author: entry.author };
    return { manifest, manifestText: JSON.stringify(manifest, null, 4), css };
  }
  const version = await resolveVersion(entry.repo, head);
  let manifestText: string | null = null;
  let css: string | null = null;
  if (version) {
    try {
      manifestText = await fetchText(releaseUrl(entry.repo, version, 'manifest.json'));
      css = await fetchText(releaseUrl(entry.repo, version, 'theme.css'));
    } catch (error) {
      if (!(error instanceof RegistryHttpError)) throw error;
      manifestText = null;
      css = null;
    }
  }
  if (manifestText === null || css === null) {
    manifestText = await fetchText(rawUrl(entry.repo, 'manifest.json'));
    css = await fetchText(rawUrl(entry.repo, 'theme.css'));
  }
  const manifest = JSON.parse(manifestText) as ThemeManifest;
  if (manifest.name !== entry.name) throw new Error(`Theme manifest names “${String(manifest.name)}”, expected “${entry.name}”`);
  return { manifest, manifestText, css };
}

/** A theme name is a folder name: non-empty, no path separator, no `..`, not hidden (vault-format §1.10). */
export function isValidThemeName(name: unknown): name is string {
  return typeof name === 'string' && name !== '' && !/[\\/]/.test(name) && !name.includes('..') && !name.startsWith('.');
}

/** URL of a theme's screenshot inside its repository. */
export function themeScreenshotUrl(entry: RegistryTheme): string | null {
  return entry.screenshot ? rawUrl(entry.repo, entry.screenshot) : null;
}
