import type * as O from 'obsidian';
import { makeButtonLike, overlayDocument, prefersReducedMotion, setContent } from './dom-util';

/** How long a notice stays when no duration is given. `0` means "until dismissed". */
const DEFAULT_DURATION = 5000;
const EXIT_DURATION = 150;

/** The shared `div.notice-container` of a document: created for the first notice, removed with the last [DC §7.6]. */
function noticeContainer(doc: Document): HTMLElement {
  const existing = doc.body.querySelector<HTMLElement>(':scope > .notice-container');
  if (existing) return existing;
  return doc.body.createDiv({ cls: 'notice-container', attr: { role: 'status', 'aria-live': 'polite' } });
}

/**
 * A short message in the corner: `div.notice` > `div.notice-message` [DC §7.6]. Shown on
 * construction, removed after `duration` ms, by a click, or by `hide()`.
 */
export class Notice implements O.Notice {
  /** @deprecated The same element as `messageEl`. */
  noticeEl: HTMLElement;
  /** `div.notice`. */
  containerEl: HTMLElement;
  /** `div.notice-message`. */
  messageEl: HTMLElement;
  /** `div.notice-button-container`, created by `addButton`. */
  buttonContainerEl: HTMLElement | null;
  private duration: number;
  private timer: number | null;
  private hiding: boolean;

  constructor(message: string | DocumentFragment, duration?: number) {
    const doc = overlayDocument();
    this.containerEl = noticeContainer(doc).createDiv('notice');
    this.messageEl = this.containerEl.createDiv('notice-message');
    this.noticeEl = this.messageEl;
    this.buttonContainerEl = null;
    this.duration = typeof duration === 'number' && duration >= 0 ? duration : DEFAULT_DURATION;
    this.timer = null;
    this.hiding = false;
    this.setMessage(message);

    this.containerEl.addEventListener('click', () => this.hide());
    // Reading a notice with the pointer on it must not race its timer.
    this.containerEl.addEventListener('pointerenter', () => this.stopTimer());
    this.containerEl.addEventListener('pointerleave', () => this.startTimer());
    this.startTimer();
  }

  setMessage(message: string | DocumentFragment): this {
    setContent(this.messageEl, message);
    return this;
  }

  /**
   * Adds an action to the notice: `div.notice-cta[role=button]` inside `.notice-button-container`
   * [DC §7.6]. Not in the typings; the signature is ours. The click also dismisses the notice.
   */
  addButton(text: string, callback: (evt: MouseEvent) => unknown): this {
    if (!this.buttonContainerEl) this.buttonContainerEl = this.containerEl.createDiv('notice-button-container');
    const button = this.buttonContainerEl.createDiv({ cls: 'notice-cta', text });
    makeButtonLike(button);
    button.addEventListener('click', (evt) => void callback(evt));
    return this;
  }

  hide(): void {
    if (this.hiding) return;
    this.hiding = true;
    this.stopTimer();
    const el = this.containerEl;
    let removed = false;
    const remove = (): void => {
      if (removed) return;
      removed = true;
      const container = el.parentElement;
      el.remove();
      if (container && container.classList.contains('notice-container') && container.childElementCount === 0) container.remove();
    };
    // The exit is animated from here because a stylesheet cannot animate a removal. Removal never
    // waits on CSS: without a working animation the notice goes at once.
    if (!el.isConnected || typeof el.animate !== 'function' || prefersReducedMotion()) {
      remove();
      return;
    }
    try {
      const animation = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: EXIT_DURATION, easing: 'ease-in' });
      animation.finished.then(remove, remove);
      // Animations stand still in a hidden tab; the timer does not.
      window.setTimeout(remove, EXIT_DURATION + 100);
    } catch {
      remove();
    }
  }

  private startTimer(): void {
    this.stopTimer();
    if (this.duration === 0 || this.hiding) return;
    this.timer = window.setTimeout(() => this.hide(), this.duration);
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}
