// Start-up status, and the two screens shown instead when start-up fails.
//
// web/index.html paints its own splash before any script has loaded, and hands over without the
// app having to know: a script there mirrors the messages of the status element built here
// (`.app-splash`), leaves when that element leaves, and steps aside at once when it turns into a
// failure screen (`mod-error`). So this module only has to keep that element truthful.
// It uses plain DOM calls and a few inline declarations on purpose: it must work before the global
// helpers exist and stay readable when the stylesheet itself is what failed to load.
import { applyUpdate } from './service-worker';
import { t } from './strings';

export interface SplashFailOptions {
  /**
   * Asks the server whether it answers. Given for the "server cannot be reached" screen, which
   * then keeps asking in the background and reloads by itself when the answer is yes.
   */
  probe?: () => Promise<boolean>;
  /**
   * Called instead of the default, which switches to a version that waits and otherwise reloads: a
   * plain reload stays with the active service worker and starts its cached, failing build again.
   * Tests pass a stub.
   */
  reload?: () => void;
}

export interface Splash {
  /** The status line under the mark. */
  set(message: string): void;
  /** A determinate bar under the status line; `total <= 0` hides it. */
  progress(done: number, total: number): void;
  /** The workspace is there: takes the status element away. */
  done(): void;
  /** Start-up failed: replaces the splash with a screen that says why and how to go on. */
  fail(error: unknown, options?: SplashFailOptions): void;
}

/** Pause between background checks of an unreachable server: quick at first, then every 15 s. */
const RETRY_DELAYS_MS = [2000, 3000, 5000, 8000, 15_000];

// One layer below the splash index.html paints (1000), which lies over this element and shows its
// messages until start-up is done; above everything the app itself puts on screen.
const BASE_STYLE =
  'position:fixed;inset:0;z-index:999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;' +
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
  const title = el.appendChild(doc.createElement('div'));
  title.className = 'app-splash-title';
  title.textContent = 'HakDoc';
  el.appendChild(doc.createElement('div')).className = 'app-splash-message';
  return el;
}

/** The id and class names of the splash index.html paints; its progress bar is driven from here. */
const PAINTED_SPLASH_ID = 'hakdoc-splash';

/** Builds the status element (replacing one a previous, failed start left behind). */
export function createSplash(containerEl: HTMLElement, message: string = ''): Splash {
  const doc = containerEl.ownerDocument;
  containerEl.querySelector(':scope > .app-splash')?.remove();
  const el = containerEl.appendChild(build(doc));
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
      // The bar the user sees is the one of the painted splash that lies over this element.
      const painted = doc.getElementById(PAINTED_SPLASH_ID);
      const track = painted?.querySelector<HTMLElement>('.hakdoc-splash-progress');
      const fill = painted?.querySelector<HTMLElement>('.hakdoc-splash-progress-bar');
      if (track && fill) {
        track.classList.toggle('is-visible', total > 0);
        if (total > 0) fill.style.width = `${Math.round(Math.max(0, Math.min(1, done / total)) * 100)}%`;
      }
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
      // The painted splash sees this element go and fades away over the app.
      splashEl.remove();
    },

    fail(error: unknown, options: SplashFailOptions = {}): void {
      stopRetrying?.();
      const offline = isOffline(error);
      const reload = options.reload ?? ((): void => void applyUpdate());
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

      // Title, message and details are styled by the stylesheet (`.app-splash.mod-error`, base.css).
      add('h1', 'app-splash-title', t(offline ? 'start.offline-title' : 'start.failed-title'));
      add('p', 'app-splash-message', t(offline ? 'start.offline-hint' : 'start.failed-hint'));
      const statusEl = offline && options.probe ? add('p', 'app-splash-status', t('start.offline-waiting')) : null;
      if (statusEl) {
        statusEl.setAttribute('aria-live', 'polite');
        statusEl.style.cssText = 'margin:0;max-width:46ch;';
      }

      const retry = add('button', 'mod-cta', t('start.retry'));
      retry.type = 'button';
      retry.style.cssText = 'min-height:44px;min-width:120px;font-size:16px;';
      retry.addEventListener('click', reload);

      const details = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      const preStyle = 'max-width:100%;max-height:40vh;overflow:auto;text-align:left;white-space:pre-wrap;user-select:text;-webkit-user-select:text;';
      if (offline) {
        // Not a fault of the app: the cause is one line, kept out of the way.
        const disclosure = add('details', 'app-splash-disclosure');
        disclosure.style.cssText = 'max-width:100%;';
        add('summary', 'app-splash-summary', t('start.details'), disclosure).style.cssText = 'cursor:pointer;';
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
