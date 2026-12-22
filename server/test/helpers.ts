import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHakdocServer, type HakdocServer } from '../app.ts';
import type { ServerConfig } from '../config.ts';

/** A fetch Response whose JSON body is loosely typed, which keeps assertions readable. */
export type ApiResponse = Omit<Response, 'json'> & { json(): Promise<any> };

export interface TestServer {
  hakdoc: HakdocServer;
  vaultDir: string;
  base: string;
  /** JSON API call with the headers a real client sends. */
  call(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse>;
  stop(): Promise<void>;
}

export async function startTestServer(overrides: Partial<ServerConfig> = {}): Promise<TestServer> {
  // realpath: macOS temp folders live behind a symlink, and the vault root must be canonical.
  const vaultDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-vault-')));
  const hakdoc = createHakdocServer({
    host: '127.0.0.1',
    port: 0,
    vaultDir,
    dataDir: await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-data-'))),
    webDir: path.join(vaultDir, '__no_web__'),
    version: 'test',
    followSymlinks: false,
    proxyAllowHosts: [],
    ...overrides,
  });
  const { port } = await hakdoc.listen();
  const base = `http://127.0.0.1:${port}`;
  return {
    hakdoc,
    vaultDir,
    base,
    call(method, route, body, headers = {}) {
      const isRaw = typeof body === 'string' || body instanceof Uint8Array;
      return fetch(base + route, {
        method,
        headers: {
          'x-hakdoc-client': 'test-client',
          ...(body !== undefined && !isRaw ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : isRaw ? (body as string | Uint8Array<ArrayBuffer>) : JSON.stringify(body),
      });
    },
    async stop() {
      await hakdoc.close();
      await fs.rm(vaultDir, { recursive: true, force: true });
    },
  };
}
