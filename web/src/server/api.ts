/**
 * Typed client for the HakDoc server (see design/server-api.md).
 * No DOM dependencies: it only needs `fetch`, so it also runs under Node in tests.
 */

export interface Stat {
  type: 'file' | 'folder';
  ctime: number;
  mtime: number;
  size: number;
}

export interface TreeEntry extends Stat {
  path: string;
}

export interface ListedFiles {
  files: string[];
  folders: string[];
}

export interface WriteOptions {
  ctime?: number;
  mtime?: number;
  /** Fail with `ECONFLICT` unless the file's current mtime equals this (0 = must not exist yet). */
  ifMtime?: number;
}

export interface SearchMatch {
  line: number;
  col: number;
  text: string;
}

export interface SearchFileResult {
  path: string;
  nameMatch: boolean;
  matches: SearchMatch[];
}

export interface ProxiedRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | Uint8Array;
}

export interface ProxiedResponse {
  status: number;
  headers: Record<string, string>;
  arrayBuffer: ArrayBuffer;
}

export type ApiErrorCode =
  | 'EINVAL'
  | 'EACCES'
  | 'ENOENT'
  | 'EEXIST'
  | 'EISDIR'
  | 'ENOTDIR'
  | 'ENOTEMPTY'
  | 'ECONFLICT'
  | 'ETOOBIG'
  | 'EUPSTREAM'
  | 'EIO'
  /** The server could not be reached at all. */
  | 'EOFFLINE';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ApiErrorCode, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const CLIENT_HEADER = 'X-Hakdoc-Client';

function randomId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function toBytes(data: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export class ServerApi {
  /** Identifies this tab to the server so change events caused by it can be recognised. */
  readonly clientId: string;
  private readonly base: string;

  /** @param base Origin of the server (`''` for same origin, which is the normal case). */
  constructor(base = '', clientId: string = randomId()) {
    this.base = base.replace(/\/$/, '');
    this.clientId = clientId;
  }

  /** URL that serves a vault file's bytes; usable in `<img src>`, `<audio>`, `<iframe>`. */
  fileUrl(path: string, cacheBust?: number): string {
    const suffix = cacheBust === undefined ? '' : `&v=${cacheBust}`;
    return `${this.base}/api/fs/file?path=${encodeURIComponent(path)}${suffix}`;
  }

  eventsUrl(): string {
    const origin = this.base || (typeof location !== 'undefined' ? location.origin : '');
    return origin.replace(/^http/, 'ws') + '/api/events';
  }

  async health(): Promise<{ ok: boolean; name: string; version: string; vault: string; vaultName: string; appId: string }> {
    return this.json('GET', '/api/health');
  }

  /** Every stored secret (`app.secretStorage`); kept on the server outside the vault. */
  async secrets(): Promise<Record<string, string>> {
    return (await this.json<{ secrets: Record<string, string> }>('GET', '/api/secrets')).secrets;
  }

  async setSecret(id: string, value: string): Promise<void> {
    await this.json('PUT', `/api/secrets/${encodeURIComponent(id)}`, { value });
  }

  async deleteSecret(id: string): Promise<void> {
    await this.json('DELETE', `/api/secrets/${encodeURIComponent(id)}`);
  }

  async tree(): Promise<TreeEntry[]> {
    return (await this.json<{ entries: TreeEntry[] }>('GET', '/api/fs/tree')).entries;
  }

  async list(path: string): Promise<ListedFiles> {
    const response = await this.send('GET', `/api/fs/list?path=${encodeURIComponent(path)}&quiet=1`);
    return (await response.json()) as ListedFiles;
  }

  async stat(path: string): Promise<Stat | null> {
    return (await this.json<{ stat: Stat | null }>('GET', `/api/fs/stat?path=${encodeURIComponent(path)}`)).stat;
  }

  async readBinary(path: string): Promise<{ data: ArrayBuffer; mtime: number; ctime: number; size: number }> {
    const response = await this.send('GET', `/api/fs/file?path=${encodeURIComponent(path)}&quiet=1`);
    return {
      data: await response.arrayBuffer(),
      mtime: Number(response.headers.get('x-hakdoc-mtime') ?? 0),
      ctime: Number(response.headers.get('x-hakdoc-ctime') ?? 0),
      size: Number(response.headers.get('x-hakdoc-size') ?? 0),
    };
  }

  async readText(path: string): Promise<{ data: string; mtime: number; ctime: number; size: number }> {
    const result = await this.readBinary(path);
    return { ...result, data: new TextDecoder().decode(result.data) };
  }

  /** UTF-8 text of many files in one round trip. Missing files map to `null`. */
  async readMany(paths: string[]): Promise<Record<string, { data: string; mtime: number; size: number } | null>> {
    if (paths.length === 0) return {};
    return (await this.json<{ files: Record<string, { data: string; mtime: number; size: number } | null> }>(
      'POST',
      '/api/fs/read-many',
      { paths },
    )).files;
  }

  async write(path: string, data: string | ArrayBuffer | Uint8Array, options: WriteOptions = {}): Promise<Stat> {
    return (await this.raw<{ stat: Stat }>('PUT', '/api/fs/file', path, data, options)).stat;
  }

  async append(path: string, data: string | ArrayBuffer | Uint8Array, options: WriteOptions = {}): Promise<Stat> {
    return (await this.raw<{ stat: Stat }>('POST', '/api/fs/append', path, data, options)).stat;
  }

  async mkdir(path: string): Promise<Stat> {
    return (await this.json<{ stat: Stat }>('POST', '/api/fs/mkdir', { path })).stat;
  }

  async rename(from: string, to: string): Promise<Stat> {
    return (await this.json<{ stat: Stat }>('POST', '/api/fs/rename', { from, to })).stat;
  }

  async copy(from: string, to: string): Promise<Stat> {
    return (await this.json<{ stat: Stat }>('POST', '/api/fs/copy', { from, to })).stat;
  }

  async remove(path: string): Promise<void> {
    await this.json('POST', '/api/fs/remove', { path });
  }

  async rmdir(path: string, recursive: boolean): Promise<void> {
    await this.json('POST', '/api/fs/rmdir', { path, recursive });
  }

  /** Move into the vault's `.trash/` folder; resolves to the trashed path. */
  async trash(path: string): Promise<string> {
    return (await this.json<{ trashedTo: string }>('POST', '/api/fs/trash', { path })).trashedTo;
  }

  async search(
    query: string,
    options: { caseSensitive?: boolean; limit?: number } = {},
  ): Promise<{ results: SearchFileResult[]; truncated: boolean }> {
    return this.json('POST', '/api/fs/search', { query, ...options });
  }

  /**
   * First pass of the search view: which notes contain which of these texts, compared the way
   * `shared/text/fold.ts` folds them. Bit `i` of a file's mask stands for `terms[i]`. `skipped`
   * names the notes the index does not cover (too large, unreadable); nothing is known about them.
   */
  async searchTerms(terms: string[]): Promise<{ files: Array<[path: string, mask: number]>; indexed: number; skipped: string[] }> {
    return this.json('POST', '/api/fs/search', { terms });
  }

  /** HTTP request made by the server, free of browser cross-origin limits (backs `requestUrl`). */
  async request(request: ProxiedRequest): Promise<ProxiedResponse> {
    const payload = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: request.body === undefined ? undefined : toBase64(toBytes(request.body)),
    };
    const response = await this.send('POST', '/api/request', {
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const newline = bytes.indexOf(10);
    if (newline === -1) throw new ApiError('EUPSTREAM', 'malformed proxy response', 502);
    const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(0, newline))) as {
      status: number;
      headers: Record<string, string>;
    };
    return { status: meta.status, headers: meta.headers, arrayBuffer: bytes.slice(newline + 1).buffer };
  }

  private async raw<T>(
    method: string,
    route: string,
    path: string,
    data: string | ArrayBuffer | Uint8Array,
    options: WriteOptions,
  ): Promise<T> {
    const query = new URLSearchParams({ path });
    for (const key of ['mtime', 'ctime', 'ifMtime'] as const) {
      const value = options[key];
      if (value !== undefined) query.set(key, String(value));
    }
    const response = await this.send(method, `${route}?${query}`, {
      body: toBytes(data) as Uint8Array<ArrayBuffer>,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    return (await response.json()) as T;
  }

  private async json<T>(method: string, route: string, body?: unknown): Promise<T> {
    const response = await this.send(
      method,
      route,
      body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } },
    );
    return (await response.json()) as T;
  }

  private async send(
    method: string,
    route: string,
    init: { body?: BodyInit; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(this.base + route, {
        method,
        body: init.body,
        headers: { [CLIENT_HEADER]: this.clientId, ...init.headers },
        cache: 'no-store',
      });
    } catch (error) {
      throw new ApiError('EOFFLINE', `server unreachable: ${(error as Error).message}`, 0);
    }
    // A probe for something that is not there, answered without an error status (see `quiet=1`).
    if (response.status === 204 && response.headers.get('x-hakdoc-missing') === '1') {
      throw new ApiError('ENOENT', 'no such file or folder', 404);
    }
    if (response.ok) return response;
    let code: ApiErrorCode = 'EIO';
    let message = `HTTP ${response.status}`;
    let details: unknown;
    try {
      const parsed = (await response.json()) as { error?: { code?: ApiErrorCode; message?: string; details?: unknown } };
      if (parsed.error?.code) code = parsed.error.code;
      if (parsed.error?.message) message = parsed.error.message;
      details = parsed.error?.details;
    } catch {
      // Non-JSON error body (a proxy in between, for example): keep the generic message.
    }
    throw new ApiError(code, message, response.status, details);
  }
}
