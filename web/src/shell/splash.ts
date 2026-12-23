// The screen shown until the workspace is there, and the two shown instead when start-up fails.
//
// index.html already carries the splash (so it is painted before any script has loaded) and this
// module adopts that element; a page without it (tests, embedders) gets the same element built
// here. It uses plain DOM calls and a few inline declarations on purpose: it must work before the
// global helpers exist and stay readable when the stylesheet itself is what failed to load.
import { t } from './strings';

export interface SplashFailOptions {
  /**
   * Asks the server whether it answers. Given for the "server cannot be reached" screen, which
   * then keeps asking in the background and reloads by itself when the answer is yes.
   */
  probe?: () => Promise<boolean>;
  /** Called instead of `location.reload()`; tests pass a stub. */
  reload?: () => void;
}

export interface Splash {
  /** The status line under the mark. */
  set(message: string): void;
  /** A determinate bar under the status line; `total <= 0` hides it. */
  progress(done: number, total: number): void;
  /** The workspace is there: fades the splash away. */
  done(): void;
  /** Start-up failed: replaces the splash with a screen that says why and how to go on. */
  fail(error: unknown, options?: SplashFailOptions): void;
}

/** Pause between background checks of an unreachable server: quick at first, then every 15 s. */
const RETRY_DELAYS_MS = [2000, 3000, 5000, 8000, 15_000];
const FADE_MS = 160;

// The mark of the app icon (tools/icons/render.mjs draws the same paths).
const MARK =
  '<svg class="app-splash-mark" viewBox="0 0 512 512" width="72" height="72" aria-hidden="true">' +
  '<defs><linearGradient id="hd-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#30386b"/><stop offset="1" stop-color="#171b38"/></linearGradient>' +
  '<linearGradient id="hd-l" x1=".9" y1="0" x2=".1" y2="1"><stop offset="0" stop-color="#ffa02e"/><stop offset="1" stop-color="#ff5a1f"/></linearGradient>' +
  '<linearGradient id="hd-r" x1=".1" y1="0" x2=".9" y2="1"><stop offset="0" stop-color="#ffc83d"/><stop offset="1" stop-color="#ff9320"/></linearGradient></defs>' +
  '<rect x="16" y="16" width="480" height="480" rx="108" fill="url(#hd-g)"/>' +
  '<g transform="translate(256 256) scale(.94) translate(-256 -256)" fill="none" stroke-width="50" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M214 150 108 256l106 106" stroke="url(#hd-l)"/><path d="M298 150l106 106-106 106" stroke="url(#hd-r)"/></g></svg>';

const BASE_STYLE =
  'position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;' +
  'padding:max(24px, env(safe-area-inset-top, 0px)) 24px max(24px, env(safe-area-inset-bottom, 0px));text-align:center;' +
  // Theme colours when the stylesheet is there, system colours when it is not.
  'background:var(--background-primary, Canvas);color:var(--text-normal, CanvasText);';

function isOffline(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'EOFFLINE';
}

function build(doc: Document): HTMLElement {
  const el = doc.createElement('div');
  el.className = 'app-splash';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.innerHTML = MARK;
  const title = el.appendChild(doc.createElement('div'));
  title.className = 'app-splash-title';
  title.textContent = 'HakDoc';
  el.appendChild(doc.createElement('div')).className = 'app-splash-message';
  return el;
}

/** Adopts the splash that index.html painted, or builds it. */
export function createSplash(containerEl: HTMLElement, message: string = ''): Splash {
  const doc = containerEl.ownerDocument;
  let el = containerEl.querySelector<HTMLElement>(':scope > .app-splash');
  if (!el || el.classList.contains('mod-error')) {
    el?.remove();
    el = containerEl.appendChild(build(doc));
  }
  const splashEl = el;
  // Inline, so the screen is complete even without the stylesheet (see the note at the top).
  splashEl.style.cssText = BASE_STYLE;
  const messageEl = splashEl.querySelector<HTMLElement>('.app-splash-message') ?? splashEl.appendChild(doc.createElement('div'));
  messageEl.className = 'app-splash-message';
  if (message) messageEl.textContent = message;
  let barEl: HTMLElement | null = null;
  let stopRetrying: (() => void) | null = null;

  return {
    set(text: string): void {
      messageEl.textContent = text;
    },

    progress(done: number, total: number): void {
      if (total <= 0) {
        barEl?.remove();
        barEl = null;
        return;
      }
      if (!barEl) {
        barEl = doc.createElement('div');
        barEl.className = 'app-splash-progress';
        barEl.setAttribute('role', 'progressbar');
        barEl.setAttribute('aria-valuemin', '0');
        barEl.style.cssText = 'width:min(240px,60vw);height:4px;border-radius:2px;overflow:hidden;background:var(--background-modifier-border, GrayText);';
        const fill = barEl.appendChild(doc.createElement('div'));
        fill.className = 'app-splash-progress-fill';
        fill.style.cssText = 'height:100%;width:0;background:var(--interactive-accent, Highlight);';
        splashEl.appendChild(barEl);
      }
      const ratio = Math.max(0, Math.min(1, done / total));
      barEl.setAttribute('aria-valuemax', String(total));
      barEl.setAttribute('aria-valuenow', String(Math.min(done, total)));
      (barEl.firstElementChild as HTMLElement).style.width = `${(ratio * 100).toFixed(1)}%`;
    },

    done(): void {
      stopRetrying?.();
      const view = doc.defaultView;
      const still = !view || typeof view.matchMedia !== 'function' || view.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (still || typeof splashEl.animate !== 'function') {
        splashEl.remove();
        return;
      }
      // No longer "the splash" for anything that looks for it: it is only fading out.
      splashEl.className = 'app-splash-out';
      splashEl.removeAttribute('role');
      splashEl.removeAttribute('aria-live');
      splashEl.setAttribute('aria-hidden', 'true');
      splashEl.style.pointerEvents = 'none';
      const fade = splashEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: 'ease-out', fill: 'forwards' });
      const remove = (): void => splashEl.remove();
      fade.addEventListener('finish', remove);
      fade.addEventListener('cancel', remove);
      setTimeout(remove, FADE_MS + 100);
    },

    fail(error: unknown, options: SplashFailOptions = {}): void {
      stopRetrying?.();
      const offline = isOffline(error);
      const reload = options.reload ?? ((): void => doc.defaultView?.location.reload());
      splashEl.textContent = '';
      barEl = null;
      splashEl.className = offline ? 'app-splash mod-error mod-offline' : 'app-splash mod-error';
      splashEl.setAttribute('role', 'alert');
      splashEl.removeAttribute('aria-live');
      splashEl.style.cssText = BASE_STYLE + 'overflow:auto;';

      const add = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string, parent: HTMLElement = splashEl): HTMLElementTagNameMap[K] => {
        const child = parent.appendChild(doc.createElement(tag));
        child.className = cls;
        if (text !== undefined) child.textContent = text;
        return child;
      };

      add('h1', 'app-splash-title', t(offline ? 'start.offline-title' : 'start.failed-title')).style.cssText = 'margin:0;font-size:1.25em;';
      add('p', 'app-splash-message', t(offline ? 'start.offline-hint' : 'start.failed-hint')).style.cssText = 'margin:0;max-width:34em;';
      const statusEl = offline && options.probe ? add('p', 'app-splash-status', t('start.offline-waiting')) : null;
      if (statusEl) {
        statusEl.setAttribute('aria-live', 'polite');
        statusEl.style.cssText = 'margin:0;max-width:34em;min-height:1.5em;opacity:0.75;';
      }

      const retry = add('button', 'mod-cta', t('start.retry'));
      retry.type = 'button';
      retry.style.cssText = 'min-height:44px;min-width:120px;font-size:16px;';
      retry.addEventListener('click', reload);

      const details = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      const preStyle = 'max-width:100%;max-height:40vh;overflow:auto;text-align:left;white-space:pre-wrap;user-select:text;-webkit-user-select:text;font-size:12px;';
      if (offline) {
        // Not a fault of the app: the cause is one line, kept out of the way.
        const disclosure = add('details', 'app-splash-disclosure');
        disclosure.style.cssText = 'max-width:100%;font-size:13px;opacity:0.75;';
        add('summary', 'app-splash-summary', t('start.details'), disclosure).style.cssText = 'cursor:pointer;min-height:44px;line-height:44px;';
        add('pre', 'app-splash-details', error instanceof Error ? error.message : details, disclosure).style.cssText = preStyle;
      } else {
        add('pre', 'app-splash-details', details).style.cssText = preStyle;
      }
      retry.focus();

      if (!statusEl || !options.probe) return;
      const probe = options.probe;
      const view = doc.defaultView;
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;
      let checking = false;
      const check = async (): Promise<void> => {
        if (stopped || checking) return;
        if (!splashEl.isConnected) {
          stop();
          return;
        }
        checking = true;
        if (timer) clearTimeout(timer);
        timer = null;
        let answered = false;
        try {
          answered = await probe();
        } catch {
          answered = false;
        }
        checking = false;
        if (stopped) return;
        if (answered) {
          stop();
          reload();
          return;
        }
        const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] as number;
        attempt += 1;
        timer = setTimeout(() => void check(), delay);
      };
      // Coming back to the app, or the device finding a network, is the best moment to look again.
      const wake = (): void => {
        if (doc.visibilityState === 'hidden') return;
        attempt = 0;
        void check();
      };
      const stop = (): void => {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
        view?.removeEventListener('online', wake);
        doc.removeEventListener('visibilitychange', wake);
      };
      stopRetrying = stop;
      view?.addEventListener('online', wake);
      doc.addEventListener('visibilitychange', wake);
      timer = setTimeout(() => void check(), RETRY_DELAYS_MS[0]);
    },
  };
}
