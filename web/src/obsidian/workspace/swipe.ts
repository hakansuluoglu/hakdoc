// Opening and closing the drawers by touch: a swipe that starts at a screen edge pulls a drawer in, a
// swipe on an open overlay drawer (or its scrim) pushes it out. The drawer follows the finger; on
// release it settles open or closed. Elements marked `data-ignore-swipe` never start a swipe (DC §9).
import type { WorkspaceMobileDrawer } from './items';
import type { Workspace } from './workspace';

/** A touch that starts within this many px of the left or right edge can open that side's drawer. */
export const SWIPE_EDGE_PX = 28;
const START_SLOP_PX = 10;
const FLING_PX_PER_MS = 0.4;

interface Swipe {
  drawer: WorkspaceMobileDrawer;
  opening: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  width: number;
  progress: number;
  active: boolean;
}

export function installDrawerSwipe(workspace: Workspace): void {
  const el = workspace.containerEl;
  let swipe: Swipe | null = null;

  const paint = (current: Swipe): void => {
    const { drawer, progress } = current;
    const sign = drawer.side === 'left' ? -1 : 1;
    drawer.containerEl.style.transform = `translateX(${sign * (1 - progress) * 100}%)`;
    const backdrop = workspace.drawerBackdropEl;
    if (!drawer.isDocked()) {
      backdrop.style.display = '';
      backdrop.style.opacity = String(progress);
    }
  };

  const clear = (current: Swipe): void => {
    const { drawer } = current;
    drawer.containerEl.style.transform = '';
    drawer.containerEl.removeClass('is-swiping');
    workspace.drawerBackdropEl.style.opacity = '';
  };

  el.addEventListener(
    'touchstart',
    (evt) => {
      swipe = null;
      const left = workspace.leftSplit;
      const right = workspace.rightSplit;
      if (!left || !right || evt.touches.length !== 1) return;
      const target = evt.target as Element | null;
      if (target?.closest?.('[data-ignore-swipe]')) return;
      const touch = evt.touches[0] as Touch;
      const rect = el.getBoundingClientRect();
      const open = [left, right].find((drawer) => !drawer.collapsed && !drawer.isDocked());
      let drawer: WorkspaceMobileDrawer | null = null;
      let opening = false;
      if (open) {
        drawer = open;
      } else if (left.collapsed && touch.clientX - rect.left <= SWIPE_EDGE_PX) {
        drawer = left;
        opening = true;
      } else if (right.collapsed && rect.right - touch.clientX <= SWIPE_EDGE_PX) {
        drawer = right;
        opening = true;
      }
      if (!drawer) return;
      swipe = {
        drawer,
        opening,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastTime: evt.timeStamp,
        velocity: 0,
        width: 0,
        progress: opening ? 0 : 1,
        active: false,
      };
    },
    { passive: true },
  );

  el.addEventListener(
    'touchmove',
    (evt) => {
      const current = swipe;
      if (!current || evt.touches.length !== 1) return;
      const touch = evt.touches[0] as Touch;
      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      const { drawer } = current;
      // Towards the screen centre for the left drawer, away from it for the right one.
      const inward = drawer.side === 'left' ? dx : -dx;
      if (!current.active) {
        if (Math.abs(dx) < START_SLOP_PX && Math.abs(dy) < START_SLOP_PX) return;
        // A vertical move is a scroll; a move the wrong way is not for this drawer.
        if (Math.abs(dy) > Math.abs(dx) || (current.opening ? inward <= 0 : inward >= 0)) {
          swipe = null;
          return;
        }
        current.active = true;
        drawer.containerEl.addClass('is-swiping');
        if (current.opening) drawer.containerEl.style.display = '';
        current.width = drawer.containerEl.getBoundingClientRect().width || el.getBoundingClientRect().width * 0.84;
      }
      if (evt.cancelable) evt.preventDefault();
      const travelled = current.opening ? inward : current.width + inward;
      current.progress = Math.max(0, Math.min(1, travelled / current.width));
      const dt = evt.timeStamp - current.lastTime;
      if (dt > 0) current.velocity = (touch.clientX - current.lastX) / dt;
      current.lastX = touch.clientX;
      current.lastTime = evt.timeStamp;
      paint(current);
    },
    { passive: false },
  );

  const end = (): void => {
    const current = swipe;
    swipe = null;
    if (!current || !current.active) return;
    const { drawer } = current;
    const inwardVelocity = drawer.side === 'left' ? current.velocity : -current.velocity;
    let open = current.progress > 0.5;
    if (inwardVelocity > FLING_PX_PER_MS) open = true;
    else if (inwardVelocity < -FLING_PX_PER_MS) open = false;
    clear(current);
    if (open) {
      drawer.expand();
    } else if (drawer.collapsed) {
      // It was only pulled part of the way in and never opened.
      drawer.containerEl.style.display = 'none';
    } else {
      drawer.collapse();
    }
    workspace.updateDrawerState();
    workspace.trigger('swipe', drawer.side, open);
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
}
