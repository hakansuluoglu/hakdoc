// The page's half of the service worker (web/public/sw.js): registration, noticing that a new
// version is waiting, and switching over to it when the user decides to.
//
// A new deployment installs next to the running version and waits. Nothing here ever reloads the
// page by itself: `applyUpdate()` is called from a button.

/** `ready`: a new version waits to be applied here. `elsewhere`: another window applied it; this page still runs the old code. */
export type UpdateState = 'none' | 'ready' | 'elsewhere';

type Listener = (state: UpdateState) => void;

/** Not more often than this, however many times the app comes to the foreground. */
const CHECK_INTERVAL_MS = 10 * 60_000;
/** While the app stays open and visible. */
const BACKGROUND_CHECK_MS = 60 * 60_000;

let registration: ServiceWorkerRegistration | null = null;
let state: UpdateState = 'none';
let reloadRequested = false;
let lastCheck = 0;
let reloadPage: () => void = () => window.location.reload();
const listeners = new Set<Listener>();

function setState(next: UpdateState): void {
  if (state === next) return;
  state = next;
  for (const listener of [...listeners]) listener(next);
}

/** What is known about a newer version right now. */
export function updateState(): UpdateState {
  return state;
}

/** Calls `listener` whenever the update state changes; returns the function that unsubscribes. */
export function onUpdateState(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a service worker serves this page (the app can open without the server). */
export function isControlled(nav: Navigator = navigator): boolean {
  return 'serviceWorker' in nav && !!nav.serviceWorker.controller;
}

/**
 * Registers the service worker once the page has loaded and follows its updates. Safe to call
 * where service workers do not exist (plain http on another host, private windows of some browsers).
 */
export function registerServiceWorker(win: Window = window): void {
  const nav = win.navigator;
  if (!('serviceWorker' in nav)) return;
  const container = nav.serviceWorker;
  reloadPage = () => win.location.reload();
  let claimedOnce = !!container.controller;

  container.addEventListener('controllerchange', () => {
    if (reloadRequested) {
      reloadPage();
      return;
    }
    // The first install takes over the page that registered it. That is not an update.
    if (!claimedOnce) {
      claimedOnce = true;
      return;
    }
    setState('elsewhere');
  });

  const follow = (reg: ServiceWorkerRegistration, worker: ServiceWorker | null): void => {
    if (!worker) return;
    const look = (): void => {
      // `installed` with an older version still active is a version that waits; on a first
      // install there is no active version yet.
      if (worker.state === 'installed' && reg.active && reg.active !== worker) setState('ready');
    };
    worker.addEventListener('statechange', look);
    look();
  };

  const register = (): void => {
    container
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        registration = reg;
        lastCheck = Date.now();
        follow(reg, reg.waiting);
        follow(reg, reg.installing);
        reg.addEventListener('updatefound', () => follow(reg, reg.installing));
      })
      .catch(() => {
        // The offline shell is an enhancement; the app works without it.
      });
  };
  if (win.document.readyState === 'complete') register();
  else win.addEventListener('load', register, { once: true });

  // An installed app stays open for days: look for a new version when it comes to the front.
  const wake = (): void => {
    if (win.document.visibilityState === 'hidden' || Date.now() - lastCheck < CHECK_INTERVAL_MS) return;
    void checkForUpdate();
  };
  win.document.addEventListener('visibilitychange', wake);
  win.addEventListener('online', wake);
  win.setInterval(() => {
    if (win.document.visibilityState !== 'hidden') void checkForUpdate();
  }, BACKGROUND_CHECK_MS);
}

/** Asks the server for a newer service worker. Resolves `true` when one is waiting afterwards. */
export async function checkForUpdate(): Promise<boolean> {
  lastCheck = Date.now();
  try {
    await registration?.update();
  } catch {
    // Unreachable server: nothing new to know.
  }
  if (registration?.waiting && registration.active) setState('ready');
  return state !== 'none';
}

/**
 * Switches to the waiting version and reloads. `beforeReload` runs first (saving open editors);
 * the reload follows once the new version controls the page.
 */
export async function applyUpdate(beforeReload?: () => Promise<void>): Promise<void> {
  try {
    await beforeReload?.();
  } catch (error) {
    console.error(error);
  }
  const waiting = registration?.waiting;
  if (!waiting) {
    reloadPage();
    return;
  }
  reloadRequested = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
  // `controllerchange` does the reload; this is for a browser that never fires it.
  setTimeout(reloadPage, 4000);
}

/** The build version of the service worker that serves this page; `null` without one. */
export function servedVersion(nav: Navigator = navigator): Promise<string | null> {
  const controller = 'serviceWorker' in nav ? nav.serviceWorker.controller : null;
  if (!controller) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1500);
    channel.port1.onmessage = (event: MessageEvent<{ version?: string }>) => {
      clearTimeout(timer);
      resolve(event.data?.version ?? null);
    };
    controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
  });
}
