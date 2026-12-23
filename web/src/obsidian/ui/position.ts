// Geometry for the layers ui/ puts on `body`. All coordinates are viewport coordinates: the layers
// are expected to be `position: fixed` (or absolute inside a body that never scrolls).

export interface Size {
  width: number;
  height: number;
}

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Distance every floating layer keeps from the viewport edge. */
export const VIEWPORT_MARGIN = 8;

/** The visible viewport: excludes the on-screen keyboard where the browser reports it. */
export function viewportSize(win: Window): Size {
  const visual = win.visualViewport;
  const width = win.innerWidth || win.document.documentElement.clientWidth;
  const height = win.innerHeight || win.document.documentElement.clientHeight;
  if (!visual || visual.scale !== 1) return { width, height };
  return { width: Math.min(width, visual.width), height: Math.min(height, visual.height + visual.offsetTop) };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

export type Side = 'bottom' | 'top' | 'left' | 'right';

/**
 * Where a box of `size` goes when it should sit on `side` of `anchor`, `gap` pixels away and
 * centred on the cross axis. Flips to the opposite side when it does not fit there but fits on the
 * other one, then clamps into the viewport. Returns the side finally used.
 */
export function placeBeside(anchor: RectLike, size: Size, side: Side, gap: number, viewport: Size): { left: number; top: number; side: Side } {
  const fits = (candidate: Side): boolean => {
    switch (candidate) {
      case 'bottom':
        return anchor.bottom + gap + size.height <= viewport.height - VIEWPORT_MARGIN;
      case 'top':
        return anchor.top - gap - size.height >= VIEWPORT_MARGIN;
      case 'right':
        return anchor.right + gap + size.width <= viewport.width - VIEWPORT_MARGIN;
      case 'left':
        return anchor.left - gap - size.width >= VIEWPORT_MARGIN;
    }
  };
  const opposite: Record<Side, Side> = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' };
  const used = !fits(side) && fits(opposite[side]) ? opposite[side] : side;

  const centerX = (anchor.left + anchor.right) / 2 - size.width / 2;
  const centerY = (anchor.top + anchor.bottom) / 2 - size.height / 2;
  let left: number;
  let top: number;
  switch (used) {
    case 'bottom':
      left = centerX;
      top = anchor.bottom + gap;
      break;
    case 'top':
      left = centerX;
      top = anchor.top - gap - size.height;
      break;
    case 'right':
      left = anchor.right + gap;
      top = centerY;
      break;
    case 'left':
      left = anchor.left - gap - size.width;
      top = centerY;
      break;
  }
  return {
    left: Math.round(clamp(left, VIEWPORT_MARGIN, viewport.width - VIEWPORT_MARGIN - size.width)),
    top: Math.round(clamp(top, VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - size.height)),
    side: used,
  };
}

/**
 * Where a drop-down box goes: its top-left corner at (`x`, `y`) when it fits, otherwise flipped
 * above `flipY` and/or to the left of `flipX`, and finally clamped into the viewport.
 */
export function placeDropdown(
  at: { x: number; y: number; flipX?: number; flipY?: number; preferLeft?: boolean },
  size: Size,
  viewport: Size,
): { left: number; top: number; above: boolean } {
  const flipX = at.flipX ?? at.x;
  const flipY = at.flipY ?? at.y;
  const fitsRight = at.x + size.width <= viewport.width - VIEWPORT_MARGIN;
  const fitsLeft = flipX - size.width >= VIEWPORT_MARGIN;
  const toLeft = at.preferLeft ? fitsLeft || !fitsRight : !fitsRight && fitsLeft;
  const left = toLeft ? flipX - size.width : at.x;

  const fitsBelow = at.y + size.height <= viewport.height - VIEWPORT_MARGIN;
  const fitsAbove = flipY - size.height >= VIEWPORT_MARGIN;
  const above = !fitsBelow && fitsAbove;
  const top = above ? flipY - size.height : at.y;
  return {
    left: Math.round(clamp(left, VIEWPORT_MARGIN, viewport.width - VIEWPORT_MARGIN - size.width)),
    top: Math.round(clamp(top, VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - size.height)),
    above,
  };
}
