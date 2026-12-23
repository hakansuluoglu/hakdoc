// HakDoc service worker: the app shell, offline and fast.
//
// - The files the first screen needs (the precache list, written in by the build) are stored at
//   install time under a cache named after the build version and answered from there, so the app
//   opens without waiting for the network and also when the server cannot be reached.
// - Chunks that are loaded on demand (diagrams, maths, the PDF reader, code languages) are stored
//   the first time they are used.
// - Nothing under /api/ is ever touched: vault data always goes to the server.
// - A new build is a new version of this file. It installs next to the running one and waits; the
//   page tells the user and switches over when they say so (message `SKIP_WAITING`).
//
// The object below is replaced by tools/vite/shell-plugin.mjs at build time.
const BUILD = /*__HAKDOC_BUILD__*/ { version: 'dev', precache: [], assets: [] } /*__END__*/;

const PREFIX = 'hakdoc-';
const SHELL_CACHE = `${PREFIX}shell-${BUILD.version}`;
const RUNTIME_CACHE = `${PREFIX}runtime`;
const SHELL_URL = '/';
// Unhashed files of the shell: fetched fresh at install and refreshed in the background when used.
const STATIC_FILES = [SHELL_URL, '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/icons/favicon.svg'];
const PRECACHE = [...STATIC_FILES, ...BUILD.precache];

const isAsset = (pathname) => pathname.startsWith('/assets/');
const isHtml = (response) => (response.headers.get('content-type') || '').includes('text/html');

/** Whether a response for a hashed file may be stored: a real file, not the page served in its place. */
function storable(response) {
  return response.ok && response.type === 'basic' && !isHtml(response);
}

async function precacheOne(cache, url) {
  if (await cache.match(url)) return;
  if (isAsset(url)) {
    // A hashed file kept from the previous version is the same file: no need to download it again.
    const kept = await caches.match(url);
    if (kept) {
      await cache.put(url, kept);
      return;
    }
  }
  const response = await fetch(new Request(url, { cache: isAsset(url) ? 'default' : 'reload', credentials: 'same-origin' }));
  if (!response.ok || (isAsset(url) && isHtml(response))) throw new Error(`precache ${url}: ${response.status}`);
  await cache.put(url, response);
}

/** The build version of the worker that serves the open pages now; `null` when there is none or it does not say. */
function activeVersion() {
  const active = self.registration && self.registration.active;
  if (!active) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 2000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve((event.data && event.data.version) || null);
    };
    active.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
  });
}

/**
 * Shell caches of versions that will never run: a waiting version replaced by a newer deployment
 * never activates, so `activate` never clears its cache, and a failed install leaves a partial one.
 * The active version's cache stays: the open pages still load from it.
 */
async function dropSupersededShells() {
  const active = await activeVersion();
  if (!active) return;
  const keep = new Set([SHELL_CACHE, `${PREFIX}shell-${active}`]);
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith(`${PREFIX}shell-`) && !keep.has(name)).map((name) => caches.delete(name)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.all(PRECACHE.map((url) => precacheOne(cache, url))))
      // Only now: precaching copies unchanged files from the older caches.
      .then(() => dropSupersededShells().catch(() => undefined)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== SHELL_CACHE && name !== RUNTIME_CACHE).map((name) => caches.delete(name)));
      // On-demand chunks of earlier builds that this build no longer has.
      const current = new Set(BUILD.assets);
      const runtime = await caches.open(RUNTIME_CACHE);
      for (const request of await runtime.keys()) {
        if (!current.has(new URL(request.url).pathname.slice('/assets/'.length))) await runtime.delete(request);
      }
      // The very first install takes over the page that registered it, so that on-demand chunks
      // are stored from the first visit on. (An update only activates when the page asks.)
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'SKIP_WAITING') void self.skipWaiting();
  else if (type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage({ version: BUILD.version });
});

/** The app page, from the cache; the network only when the cache is gone. */
async function shellPage(request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(SHELL_URL)) || fetch(request);
}

/** A hashed file: whatever copy exists, else the network, kept for next time. */
async function hashedFile(request) {
  const cached = await caches.match(request.url);
  if (cached) return cached;
  const response = await fetch(request);
  // The server answers unknown paths with the page; for a script that is a missing file.
  if (response.ok && isHtml(response)) return new Response('', { status: 404, statusText: 'Not Found' });
  if (storable(response)) {
    const copy = response.clone();
    void caches.open(RUNTIME_CACHE).then((cache) => cache.put(request.url, copy));
  }
  return response;
}

/** An unhashed shell file (manifest, icons): the cached copy now, a fresh one for next time. */
async function staticFile(event, pathname) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(pathname);
  const fresh = fetch(event.request).then((response) => {
    if (response.ok && !isHtml(response)) void cache.put(pathname, response.clone());
    return response;
  });
  if (!cached) return fresh;
  event.waitUntil(fresh.catch(() => undefined));
  return cached;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Vault data, the event stream and the agent: never from a cache.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(shellPage(request));
    return;
  }
  if (isAsset(url.pathname)) {
    event.respondWith(hashedFile(request));
    return;
  }
  if (STATIC_FILES.includes(url.pathname) && url.pathname !== SHELL_URL) event.respondWith(staticFile(event, url.pathname));
});
