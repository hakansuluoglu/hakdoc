import type * as O from 'obsidian';
import { Component } from '../base/component';
import { Scope } from '../base/keymap';
import { keymapOf, overlayDocument } from './dom-util';
import { placeDropdown, viewportSize, type RectLike } from './position';

/**
 * The life of a hover popover. The typings export the enum without members; these are ours:
 * `Showing` (waiting out the hover delay), `Shown`, `Hiding` (the pointer left, grace period
 * running), `Hidden` (gone for good; a new popover is created for the next hover).
 */
const State = { Showing: 0, Shown: 1, Hiding: 2, Hidden: 3 } as const;
export const PopoverState = { ...State, 0: 'Showing', 1: 'Shown', 2: 'Hiding', 3: 'Hidden' } as unknown as typeof O.PopoverState & typeof State;
export type PopoverState = O.PopoverState;

const asState = (value: number): O.PopoverState => value as unknown as O.PopoverState;

/** Default wait before a hovered link shows its popover. */
const DEFAULT_WAIT = 300;
/** Time the pointer may spend outside target and popover (on its way from one to the other) before the popover goes. */
const HIDE_DELAY = 300;
const GAP = 4;

/** Popovers that are waiting, shown or hiding; used to keep a popover open while a popover opened from inside it is in use. */
const livePopovers = new Set<HoverPopover>();

/**
 * A panel shown for a hovered element: `div.popover.hover-popover` on `body` [DC §7.8]. The caller
 * fills `hoverEl` (and may hand the popover to `MarkdownRenderer.render` as the owning component);
 * the popover shows itself after `waitTime` if the pointer is still on the target, stays while the
 * pointer is on the target, on itself or on a popover opened from inside it, and loads/unloads as
 * a `Component` with its visibility.
 */
export class HoverPopover extends Component implements O.HoverPopover {
  hoverEl: HTMLElement;
  state: O.PopoverState;
  /** The owner; its `hoverPopover` points here until this popover hides. */
  parent: O.HoverParent | null;
  targetEl: HTMLElement | null;
  waitTime: number;
  staticPos: O.Point | null;
  private timer: number | null;
  /** Whether the pointer has been on the popover or its target since it showed. */
  private entered: boolean;
  private stopListening: (() => void) | null;
  private resizeObserver: ResizeObserver | null;

  constructor(parent: O.HoverParent, targetEl: HTMLElement | null, waitTime?: number, staticPos?: O.Point | null) {
    super();
    this.parent = parent ?? null;
    this.targetEl = targetEl ?? null;
    this.waitTime = typeof waitTime === 'number' && waitTime >= 0 ? waitTime : DEFAULT_WAIT;
    this.staticPos = staticPos ?? null;
    this.hoverEl = createDiv('popover hover-popover');
    this.state = asState(State.Showing);
    this.timer = null;
    this.entered = this.targetEl !== null;
    this.stopListening = null;
    this.resizeObserver = null;

    // One popover per owner: the new one replaces whatever the owner was showing.
    if (this.parent) {
      const previous = this.parent.hoverPopover;
      if (previous && previous !== this && typeof (previous as HoverPopover).hide === 'function') (previous as HoverPopover).hide();
      this.parent.hoverPopover = this;
    }
    livePopovers.add(this);
    this.listen();
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.show();
    }, this.waitTime);
  }

  /** Called when the popover is put on screen. For subclasses. */
  onShow(): void {}

  /** Called when the popover is removed. For subclasses. */
  onHide(): void {}

  /** Attaches and positions the popover now, without waiting for the rest of the delay. */
  show(): void {
    if (this.state !== asState(State.Showing)) return;
    this.clearTimer();
    if (this.targetEl && !this.targetEl.isConnected) {
      this.hide();
      return;
    }
    const doc = this.targetEl?.ownerDocument ?? overlayDocument();
    doc.body.appendChild(this.hoverEl);
    this.state = asState(State.Shown);
    this.position();
    const win = doc.defaultView;
    if (win && typeof win.ResizeObserver === 'function') {
      // Content arrives after the popover shows (rendered Markdown, embeds); keep it in the viewport.
      this.resizeObserver = new win.ResizeObserver(() => this.position());
      this.resizeObserver.observe(this.hoverEl);
    }
    this.load();
    this.onShow();
  }

  /** Removes the popover for good and unloads it. */
  hide(): void {
    if (this.state === asState(State.Hidden)) return;
    const wasShown = this.state !== asState(State.Showing);
    this.state = asState(State.Hidden);
    this.clearTimer();
    this.stopListening?.();
    this.stopListening = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    livePopovers.delete(this);
    // Popovers opened from links inside this one go with it.
    for (const other of Array.from(livePopovers)) {
      if (other.targetEl && this.hoverEl.contains(other.targetEl)) other.hide();
    }
    this.hoverEl.detach();
    if (this.parent && this.parent.hoverPopover === this) this.parent.hoverPopover = null;
    this.unload();
    if (wasShown) this.onHide();
  }

  /** Places the popover under its target (or at the static position), flipping above and clamping as needed. */
  position(): void {
    if (!this.hoverEl.isConnected) return;
    const win = this.hoverEl.ownerDocument.defaultView ?? window;
    const anchor: RectLike = this.staticPos
      ? { left: this.staticPos.x, right: this.staticPos.x, top: this.staticPos.y, bottom: this.staticPos.y }
      : (this.targetEl?.getBoundingClientRect() ?? { left: 0, right: 0, top: 0, bottom: 0 });
    const size = this.hoverEl.getBoundingClientRect();
    const placed = placeDropdown(
      { x: anchor.left, y: anchor.bottom + GAP, flipY: anchor.top - GAP },
      { width: size.width, height: size.height },
      viewportSize(win),
    );
    this.hoverEl.style.left = `${placed.left}px`;
    this.hoverEl.style.top = `${placed.top}px`;
  }

  /** Whether the node counts as "on the popover": its target, itself, or a popover opened from inside it. */
  private covers(node: Node, withTarget: boolean): boolean {
    if (withTarget && this.targetEl?.contains(node)) return true;
    if (this.hoverEl.contains(node)) return true;
    for (const other of livePopovers) {
      if (other !== this && other.targetEl && this.hoverEl.contains(other.targetEl) && other.covers(node, false)) return true;
    }
    return false;
  }

  private listen(): void {
    const doc = this.targetEl?.ownerDocument ?? overlayDocument();
    const onMove = (evt: MouseEvent): void => {
      const inside = evt.target instanceof Node && this.covers(evt.target, true);
      if (inside) {
        this.entered = true;
        if (this.state === asState(State.Hiding)) {
          this.clearTimer();
          this.state = asState(State.Shown);
        }
        return;
      }
      if (this.state === asState(State.Showing)) {
        // The pointer moved on before the delay ran out: no hover intent.
        if (this.targetEl) this.hide();
      } else if (this.state === asState(State.Shown) && this.entered) {
        this.state = asState(State.Hiding);
        this.timer = window.setTimeout(() => {
          this.timer = null;
          this.hide();
        }, HIDE_DELAY);
      }
    };
    // A press anywhere else dismisses: the only way out on touch, and a click on the link itself navigates.
    const onPress = (evt: Event): void => {
      if (evt.target instanceof Node && this.covers(evt.target, false)) return;
      this.hide();
    };
    const onKey = (evt: KeyboardEvent): void => {
      if (evt.key === 'Escape') this.hide();
    };
    const onLeave = (): void => {
      if (this.state === asState(State.Showing) && this.targetEl) this.hide();
    };
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('pointerdown', onPress, true);
    doc.addEventListener('keydown', onKey, true);
    this.targetEl?.addEventListener('mouseleave', onLeave);
    this.stopListening = () => {
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('pointerdown', onPress, true);
      doc.removeEventListener('keydown', onKey, true);
      this.targetEl?.removeEventListener('mouseleave', onLeave);
    };
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * A small panel anchored to an element or a rectangle: `div.popover` on `body`. Not part of the
 * public module; for host code that needs a transient panel that is neither a menu nor a hover
 * preview. Closes on Escape and on a press outside.
 */
export class Popover extends Component {
  app: O.App | null;
  /** `div.popover`. */
  popoverEl: HTMLElement;
  scope: Scope;
  isOpen: boolean;
  private stopListening: (() => void) | null;
  private hideCallbacks: Array<() => unknown>;

  constructor(app?: O.App | null) {
    super();
    this.app = app ?? null;
    this.popoverEl = createDiv('popover');
    this.scope = new Scope((app as Partial<O.App> | null | undefined)?.scope);
    this.isOpen = false;
    this.stopListening = null;
    this.hideCallbacks = [];
    this.scope.register([], 'Escape', () => {
      this.hide();
      return false;
    });
  }

  /** Shows the panel under the anchor (above it when there is no room), inside the viewport. */
  show(anchor: HTMLElement | RectLike): this {
    const doc = anchor instanceof HTMLElement ? anchor.ownerDocument : overlayDocument();
    const win = doc.defaultView ?? window;
    if (!this.isOpen) {
      this.isOpen = true;
      doc.body.appendChild(this.popoverEl);
      keymapOf(this.app)?.pushScope(this.scope);
      const onPress = (evt: Event): void => {
        const target = evt.target;
        if (target instanceof Node && (this.popoverEl.contains(target) || (anchor instanceof HTMLElement && anchor.contains(target)))) return;
        this.hide();
      };
      doc.addEventListener('pointerdown', onPress, true);
      this.stopListening = () => doc.removeEventListener('pointerdown', onPress, true);
      this.load();
    }
    const rect: RectLike = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
    const size = this.popoverEl.getBoundingClientRect();
    const placed = placeDropdown({ x: rect.left, y: rect.bottom + GAP, flipY: rect.top - GAP }, { width: size.width, height: size.height }, viewportSize(win));
    this.popoverEl.style.left = `${placed.left}px`;
    this.popoverEl.style.top = `${placed.top}px`;
    return this;
  }

  hide(): this {
    if (!this.isOpen) return this;
    this.isOpen = false;
    this.stopListening?.();
    this.stopListening = null;
    keymapOf(this.app)?.popScope(this.scope);
    this.popoverEl.detach();
    this.unload();
    for (const callback of this.hideCallbacks.slice()) callback();
    return this;
  }

  onHide(callback: () => unknown): this {
    this.hideCallbacks.push(callback);
    return this;
  }
}
