import type * as O from 'obsidian';
import { addClassList } from './dom-util';
import { placeBeside, viewportSize, type Side } from './position';

// One tooltip at a time, a direct child of `body` [DC §7.7]. It is shown either by the delegated
// `[aria-label]` handler that `installTooltipHandler` puts on `body` [GD §12.3] or by `displayTooltip`.

/** Wait before a hovered element shows its tooltip, unless `data-tooltip-delay` says otherwise. */
const DEFAULT_DELAY = 500;
/** A tooltip that follows another one within this time shows without waiting. */
const WARM_WINDOW = 400;
const DEFAULT_GAP = 6;

interface ActiveTooltip {
  el: HTMLElement;
  target: HTMLElement;
  stop: () => void;
}

let active: ActiveTooltip | null = null;
let pending: { target: HTMLElement; timer: number } | null = null;
let lastHiddenAt = -Infinity;

/**
 * Sets the tooltip of an element: `aria-label` plus `data-tooltip-position`, `-delay`, `-classes`
 * and `-gap` for the options that are given [DC §7.7]. The delegated handler does the showing.
 */
export function setTooltip(el: HTMLElement, tooltip: string, options?: O.TooltipOptions): void {
  if (tooltip) el.setAttribute('aria-label', tooltip);
  else el.removeAttribute('aria-label');
  if (!options) return;
  if (options.placement) el.setAttribute('data-tooltip-position', options.placement);
  if (options.delay !== undefined) el.setAttribute('data-tooltip-delay', String(options.delay));
  if (options.classes && options.classes.length > 0) el.setAttribute('data-tooltip-classes', options.classes.join(' '));
  if (options.gap !== undefined) el.setAttribute('data-tooltip-gap', String(options.gap));
}

/** Shows a tooltip over the element right away. It goes when the pointer leaves the element, on any press or key, or when the element leaves the document. */
export function displayTooltip(newTargetEl: HTMLElement, content: string | DocumentFragment, options?: O.TooltipOptions): void {
  cancelPending();
  hideTooltip();
  if (!newTargetEl.isConnected) return;
  if (typeof content === 'string' && content === '') return;

  const doc = newTargetEl.ownerDocument;
  const win = doc.defaultView ?? window;
  const el = doc.createElement('div');
  el.className = 'tooltip';
  el.setAttribute('role', 'tooltip');
  if (typeof content === 'string') el.appendChild(doc.createTextNode(content));
  else el.appendChild(content);
  const arrow = doc.createElement('div');
  arrow.className = 'tooltip-arrow';
  el.appendChild(arrow);
  for (const cls of options?.classes ?? []) addClassList(el, cls);
  doc.body.appendChild(el);

  const placement: Side = options?.placement ?? 'bottom';
  const gap = options?.gap ?? DEFAULT_GAP;
  const anchor = newTargetEl.getBoundingClientRect();
  const size = el.getBoundingClientRect();
  const placed = placeBeside(anchor, { width: size.width, height: size.height }, placement, gap, viewportSize(win));
  // Bottom is the unmarked default [DC §7.7].
  if (placed.side !== 'bottom') el.classList.add(`mod-${placed.side}`);
  el.style.left = `${placed.left}px`;
  el.style.top = `${placed.top}px`;

  const hide = (): void => hideTooltip();
  const onPointerOut = (evt: PointerEvent): void => {
    const to = evt.relatedTarget;
    if (!(to instanceof win.Node) || !newTargetEl.contains(to)) hide();
  };
  // A pressed menu item or closed modal removes the target without any pointer event.
  const observer =
    typeof win.MutationObserver === 'function'
      ? new win.MutationObserver(() => {
          if (!newTargetEl.isConnected) hide();
        })
      : null;
  observer?.observe(doc.body, { childList: true, subtree: true });
  newTargetEl.addEventListener('pointerout', onPointerOut);
  newTargetEl.addEventListener('blur', hide);
  doc.addEventListener('pointerdown', hide, true);
  doc.addEventListener('keydown', hide, true);
  doc.addEventListener('wheel', hide, { capture: true, passive: true });
  win.addEventListener('blur', hide);
  active = {
    el,
    target: newTargetEl,
    stop: () => {
      observer?.disconnect();
      newTargetEl.removeEventListener('pointerout', onPointerOut);
      newTargetEl.removeEventListener('blur', hide);
      doc.removeEventListener('pointerdown', hide, true);
      doc.removeEventListener('keydown', hide, true);
      doc.removeEventListener('wheel', hide, { capture: true });
      win.removeEventListener('blur', hide);
    },
  };
}

/** Removes the tooltip that is showing, if any. Not part of the public module. */
export function hideTooltip(): void {
  if (!active) return;
  const current = active;
  active = null;
  current.stop();
  current.el.remove();
  lastHiddenAt = Date.now();
}

function cancelPending(): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending = null;
}

function optionsFromAttributes(el: HTMLElement): O.TooltipOptions {
  const options: O.TooltipOptions = {};
  const position = el.getAttribute('data-tooltip-position');
  if (position === 'top' || position === 'bottom' || position === 'left' || position === 'right') options.placement = position;
  const classes = el.getAttribute('data-tooltip-classes');
  if (classes) options.classes = classes.split(/\s+/).filter(Boolean);
  const gap = Number(el.getAttribute('data-tooltip-gap'));
  if (el.hasAttribute('data-tooltip-gap') && Number.isFinite(gap)) options.gap = gap;
  return options;
}

function tooltipDelay(el: HTMLElement): number {
  const raw = el.getAttribute('data-tooltip-delay');
  const delay = raw === null || raw === '' ? NaN : Number(raw);
  if (Number.isFinite(delay) && delay >= 0) return delay;
  // A negative difference means the clock was set back; that is not "just now".
  const sinceLast = Date.now() - lastHiddenAt;
  return sinceLast >= 0 && sinceLast < WARM_WINDOW ? 0 : DEFAULT_DELAY;
}

function suppressed(el: HTMLElement): boolean {
  const doc = el.ownerDocument;
  if (doc.body.classList.contains('is-grabbing')) return true;
  const view = doc.defaultView;
  if (!view) return false;
  return view.getComputedStyle(el).getPropertyValue('--no-tooltip').trim() === 'true';
}

/**
 * Installs the delegated tooltip handler on a `body`: any element with a non-empty `aria-label`
 * shows it as a tooltip while the mouse rests on it [GD §12.3]. Idempotent per body; returns the
 * function that removes it.
 */
export function installTooltipHandler(body: HTMLElement = document.body): () => void {
  const marked = body as HTMLElement & { _tooltipHandler?: () => void };
  if (marked._tooltipHandler) return marked._tooltipHandler;

  const onOver = (evt: PointerEvent, target: HTMLElement): void => {
    // A finger has no hover; showing a tooltip on tap would cover what was tapped.
    if (evt.pointerType === 'touch') return;
    if (active?.target === target || pending?.target === target) return;
    cancelPending();
    const label = target.getAttribute('aria-label');
    if (!label || suppressed(target)) return;
    const show = (): void => {
      pending = null;
      const text = target.getAttribute('aria-label');
      if (!text || !target.isConnected || suppressed(target)) return;
      displayTooltip(target, text, optionsFromAttributes(target));
    };
    const delay = tooltipDelay(target);
    if (delay === 0) show();
    else pending = { target, timer: window.setTimeout(show, delay) };
  };
  const onOut = (evt: PointerEvent, target: HTMLElement): void => {
    const to = evt.relatedTarget;
    if (to instanceof Node && target.contains(to)) return;
    if (pending?.target === target) cancelPending();
    if (active?.target === target) hideTooltip();
  };
  const onDown = (): void => {
    cancelPending();
  };

  body.on('pointerover', '[aria-label]', onOver);
  body.on('pointerout', '[aria-label]', onOut);
  body.addEventListener('pointerdown', onDown, true);
  const remove = (): void => {
    body.off('pointerover', '[aria-label]', onOver);
    body.off('pointerout', '[aria-label]', onOut);
    body.removeEventListener('pointerdown', onDown, true);
    cancelPending();
    hideTooltip();
    delete marked._tooltipHandler;
  };
  marked._tooltipHandler = remove;
  return remove;
}
