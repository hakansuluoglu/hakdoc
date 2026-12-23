// @vitest-environment node
// The service worker (web/public/sw.js) run against a stand-in for its global scope: Cache Storage,
// fetch and the registration, with the build object the build step writes in.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SOURCE = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/sw.js'), 'utf8');

class FakeResponse {
  readonly ok = true;
  readonly status = 200;
  readonly type = 'basic';
  readonly headers = { get: (): string => 'text/javascript' };
  clone(): FakeResponse {
    return new FakeResponse();
  }
}

function cacheStorage(names: string[]) {
  const stores = new Map<string, Map<string, unknown>>(names.map((name) => [name, new Map()]));
  const key = (request: unknown): string => (typeof request === 'string' ? request : (request as { url: string }).url);
  const cache = (store: Map<string, unknown>) => ({
    match: async (request: unknown) => store.get(key(request)),
    put: async (request: unknown, response: unknown) => void store.set(key(request), response),
    keys: async () => [...store.keys()].map((url) => ({ url: `https://hakdoc.test${url}` })),
    delete: async (request: unknown) => store.delete(key(request)),
  });
  return {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return cache(stores.get(name)!);
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (request: unknown) => {
      for (const store of stores.values()) if (store.has(key(request))) return store.get(key(request));
      return undefined;
    },
  };
}

/** Loads sw.js for build `version`; `active` stands for the worker that serves the page now. */
function load(version: string, caches: ReturnType<typeof cacheStorage>, active: { postMessage: (message: unknown, ports: MessagePort[]) => void } | null) {
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    registration: { active },
    location: { origin: 'https://hakdoc.test' },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const build = JSON.stringify({ version, precache: ['/assets/index-abc.js'], assets: ['index-abc.js'] });
  const code = SOURCE.replace(/\/\*__HAKDOC_BUILD__\*\/[\s\S]*?\/\*__END__\*\//, () => build);
  vm.runInNewContext(code, {
    self,
    caches,
    fetch: async () => new FakeResponse(),
    Request: class {
      url: string;
      constructor(url: string) {
        this.url = url;
      }
    },
    URL,
    MessageChannel,
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  });
  return {
    async install(): Promise<void> {
      let done: Promise<unknown> = Promise.resolve();
      listeners.get('install')!({ waitUntil: (promise: Promise<unknown>) => (done = promise) });
      await done;
    },
  };
}

/** An active worker that answers GET_VERSION the way sw.js does. */
function activeWorker(version: string) {
  return {
    postMessage: (message: unknown, ports: MessagePort[]) => {
      if ((message as { type?: string }).type === 'GET_VERSION') {
        ports[0]!.postMessage({ version });
        ports[0]!.close();
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('installing a new version', () => {
  it('removes the cache of a waiting version it replaces, and keeps the one the open pages still use', async () => {
    // v2 installed and waited; nobody applied it before v3 was deployed, so v2 never activates.
    const caches = cacheStorage(['hakdoc-shell-v1', 'hakdoc-shell-v2', 'hakdoc-runtime']);
    await load('v3', caches, activeWorker('v1')).install();
    expect((await caches.keys()).sort()).toEqual(['hakdoc-runtime', 'hakdoc-shell-v1', 'hakdoc-shell-v3']);
  });

  it('also removes what a failed install left behind', async () => {
    const caches = cacheStorage(['hakdoc-shell-v1', 'hakdoc-shell-broken', 'hakdoc-runtime']);
    await load('v3', caches, activeWorker('v1')).install();
    expect((await caches.keys()).sort()).toEqual(['hakdoc-runtime', 'hakdoc-shell-v1', 'hakdoc-shell-v3']);
  });

  it('removes nothing when the active version does not say which it is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const caches = cacheStorage(['hakdoc-shell-v1', 'hakdoc-shell-v2', 'hakdoc-runtime']);
    const installing = load('v3', caches, { postMessage: () => undefined }).install();
    await vi.advanceTimersByTimeAsync(5000);
    await installing;
    expect((await caches.keys()).sort()).toEqual(['hakdoc-runtime', 'hakdoc-shell-v1', 'hakdoc-shell-v2', 'hakdoc-shell-v3']);
  });
});
