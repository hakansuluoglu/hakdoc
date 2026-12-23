// Draws the graph on a 2D canvas. Links go into two paths (plain and highlighted) and nodes into one
// path per colour, so a frame costs a handful of fills and strokes however many nodes there are.
import type { GraphNode } from './data';

export interface Paint {
  /** A CSS colour. */
  color: string;
  opacity: number;
}

/** The colours of the theme, read from the `.graph-view.color-*` probe elements. */
export interface GraphColors {
  fill: Paint;
  fillTag: Paint;
  fillAttachment: Paint;
  fillUnresolved: Paint;
  fillFocused: Paint;
  fillHighlight: Paint;
  line: Paint;
  lineHighlight: Paint;
  arrow: Paint;
  text: Paint;
  circle: Paint;
  font: string;
}

export interface Scene {
  nodes: GraphNode[];
  /** Pairs of node indices. */
  links: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  /** A colour per node from the colour groups, or `null` for the type's colour. */
  groupColors: Array<string | null>;
  /** Node indices by descending weight: labels go to the important nodes first. */
  labelOrder: Uint32Array;
  /** Screen = world * scale + pan (CSS pixels). */
  scale: number;
  panX: number;
  panY: number;
  width: number;
  height: number;
  dpr: number;
  /** The node under the pointer or being dragged, or -1. */
  active: number;
  /** The nodes linked to the active one. */
  neighbours: Set<number>;
  nodeSize: number;
  lineSize: number;
  textFade: number;
  showArrow: boolean;
}

/** How many labels a frame draws at most. */
const MAX_LABELS = 400;

/** Characters a label keeps before it is cut: a sentence-long title would cover its neighbours. */
const LABEL_LENGTH = 40;

/** The room, in CSS pixels, between a label and its node and around every label. */
const LABEL_GAP = 3;

/** The line box of a label as a share of its font size. */
const LABEL_LINE = 1.2;

/** Label widths at a font size of 1, by text; measured once per font, then scaled. */
const labelWidths = new Map<string, number>();
let labelWidthFont = '';

function labelWidth(ctx: CanvasRenderingContext2D, text: string, family: string, fontSize: number): number {
  if (family !== labelWidthFont) {
    labelWidths.clear();
    labelWidthFont = family;
  }
  let unit = labelWidths.get(text);
  if (unit === undefined) {
    unit = ctx.measureText(text).width / fontSize;
    labelWidths.set(text, unit);
  }
  return unit * fontSize;
}

/** Whether a box overlaps one already taken; `boxes` holds left, top, right, bottom per box. */
function overlaps(boxes: number[], left: number, top: number, right: number, bottom: number): boolean {
  for (let k = 0; k < boxes.length; k += 4) {
    if (left < (boxes[k + 2] as number) && right > (boxes[k] as number) && top < (boxes[k + 3] as number) && bottom > (boxes[k + 1] as number)) return true;
  }
  return false;
}

/** A node's radius in world units: it grows slowly with the number of links. */
export function nodeRadius(weight: number, nodeSize: number): number {
  return nodeSize * Math.min(18, 3.5 + Math.sqrt(weight) * 1.4);
}

/** How visible labels are at a zoom level: nothing far out, everything close up. */
export function labelOpacity(scale: number, textFade: number): number {
  const threshold = 0.65 * 2 ** -textFade;
  return Math.min(1, Math.max(0, (scale - threshold) / (threshold * 0.6)));
}

function typeColor(node: GraphNode, colors: GraphColors): Paint {
  if (node.focused) return colors.fillFocused;
  if (node.type === 'tag') return colors.fillTag;
  if (node.type === 'attachment') return colors.fillAttachment;
  if (node.type === 'unresolved') return colors.fillUnresolved;
  return colors.fill;
}

export function draw(ctx: CanvasRenderingContext2D, scene: Scene, colors: GraphColors): void {
  const { nodes, links, x, y, scale, panX, panY, width, height, dpr, active, neighbours } = scene;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const n = Math.min(nodes.length, x.length);
  if (n === 0) return;
  const highlighting = active >= 0 && active < n;
  const dim = highlighting ? 0.25 : 1;
  const sx = (i: number): number => (x[i] as number) * scale + panX;
  const sy = (i: number): number => (y[i] as number) * scale + panY;
  const margin = 40;
  const visible = (px: number, py: number): boolean => px > -margin && py > -margin && px < width + margin && py < height + margin;

  // Links.
  const lineWidth = Math.max(0.4, scene.lineSize * Math.min(1.2, 0.5 + scale * 0.5));
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  for (let i = 0; i < links.length; i += 2) {
    const a = links[i] as number;
    const b = links[i + 1] as number;
    if (a >= n || b >= n) continue;
    if (highlighting && (a === active || b === active)) continue;
    const ax = sx(a);
    const ay = sy(a);
    const bx = sx(b);
    const by = sy(b);
    if (!visible(ax, ay) && !visible(bx, by)) continue;
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.strokeStyle = colors.line.color;
  ctx.globalAlpha = colors.line.opacity * dim;
  ctx.stroke();

  if (highlighting) {
    ctx.beginPath();
    for (let i = 0; i < links.length; i += 2) {
      const a = links[i] as number;
      const b = links[i + 1] as number;
      if (a >= n || b >= n || (a !== active && b !== active)) continue;
      ctx.moveTo(sx(a), sy(a));
      ctx.lineTo(sx(b), sy(b));
    }
    ctx.strokeStyle = colors.lineHighlight.color;
    ctx.globalAlpha = colors.lineHighlight.opacity;
    ctx.lineWidth = lineWidth * 1.5;
    ctx.stroke();
  }

  // Arrow heads, once the zoom makes them readable.
  if (scene.showArrow && scale > 0.35) {
    const head = Math.max(3, 5 * Math.min(1.5, scale)) * Math.max(0.6, scene.lineSize);
    ctx.beginPath();
    for (let i = 0; i < links.length; i += 2) {
      const a = links[i] as number;
      const b = links[i + 1] as number;
      if (a >= n || b >= n) continue;
      const bx = sx(b);
      const by = sy(b);
      if (!visible(bx, by)) continue;
      const dx = bx - sx(a);
      const dy = by - sy(a);
      const length = Math.hypot(dx, dy);
      const radius = nodeRadius((nodes[b] as GraphNode).weight, scene.nodeSize) * scale;
      if (length < radius + head * 2) continue;
      const ux = dx / length;
      const uy = dy / length;
      const tipX = bx - ux * (radius + 1);
      const tipY = by - uy * (radius + 1);
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX - ux * head - uy * head * 0.5, tipY - uy * head + ux * head * 0.5);
      ctx.lineTo(tipX - ux * head + uy * head * 0.5, tipY - uy * head - ux * head * 0.5);
      ctx.closePath();
    }
    ctx.fillStyle = colors.arrow.color;
    ctx.globalAlpha = colors.arrow.opacity * dim;
    ctx.fill();
  }

  // Nodes, one path per colour.
  const batches = new Map<string, { paint: Paint; lit: number[]; dimmed: number[] }>();
  for (let i = 0; i < n; i++) {
    const px = sx(i);
    const py = sy(i);
    if (!visible(px, py)) continue;
    const node = nodes[i] as GraphNode;
    const group = scene.groupColors[i];
    const paint = i === active ? colors.fillHighlight : group && !node.focused ? { color: group, opacity: 1 } : typeColor(node, colors);
    const key = `${paint.color}|${paint.opacity}`;
    let batch = batches.get(key);
    if (!batch) batches.set(key, (batch = { paint, lit: [], dimmed: [] }));
    (!highlighting || i === active || neighbours.has(i) ? batch.lit : batch.dimmed).push(i);
  }
  const fillNodes = (indices: number[], paint: Paint, alpha: number): void => {
    if (indices.length === 0) return;
    ctx.beginPath();
    for (const i of indices) {
      const radius = Math.max(1.2, nodeRadius((nodes[i] as GraphNode).weight, scene.nodeSize) * scale);
      const px = sx(i);
      const py = sy(i);
      ctx.moveTo(px + radius, py);
      ctx.arc(px, py, radius, 0, Math.PI * 2);
    }
    ctx.fillStyle = paint.color;
    ctx.globalAlpha = paint.opacity * alpha;
    ctx.fill();
  };
  for (const batch of batches.values()) {
    fillNodes(batch.dimmed, batch.paint, dim);
    fillNodes(batch.lit, batch.paint, 1);
  }
  if (highlighting) {
    // A ring around the node in hand tells it from its neighbours without relying on colour alone.
    const radius = Math.max(1.2, nodeRadius((nodes[active] as GraphNode).weight, scene.nodeSize) * scale) + 2;
    ctx.beginPath();
    ctx.arc(sx(active), sy(active), radius, 0, Math.PI * 2);
    ctx.strokeStyle = colors.circle.color;
    ctx.globalAlpha = colors.circle.opacity;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Labels: all of them once zoomed in, only the node in hand and its neighbours when far out.
  const base = labelOpacity(scale, scene.textFade);
  if (base <= 0.02 && !highlighting) {
    ctx.globalAlpha = 1;
    return;
  }
  const fontSize = Math.max(9, Math.min(14, 11 * Math.sqrt(scale)));
  ctx.font = `${fontSize}px ${colors.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = colors.text.color;
  let drawn = 0;
  // Labels never cover one another: each goes under its node, else over it, else waits for more
  // zoom. The node in hand and its neighbours always show, and the rest make room for them.
  // A crowded frame stops looking for room after a few times the labels it may draw.
  const taken: number[] = [];
  const lineHeight = fontSize * LABEL_LINE;
  let tried = 0;
  const label = (i: number, alpha: number, always: boolean): void => {
    const px = sx(i);
    const py = sy(i);
    if (!visible(px, py)) return;
    tried += 1;
    const node = nodes[i] as GraphNode;
    const radius = Math.max(1.2, nodeRadius(node.weight, scene.nodeSize) * scale);
    const text = node.label.length > LABEL_LENGTH ? `${node.label.slice(0, LABEL_LENGTH - 1).trimEnd()}…` : node.label;
    const half = labelWidth(ctx, text, colors.font, fontSize) / 2 + LABEL_GAP;
    const left = px - half;
    const right = px + half;
    let top = py + radius + LABEL_GAP;
    if (!always && overlaps(taken, left, top, right, top + lineHeight)) {
      top = py - radius - LABEL_GAP - lineHeight;
      if (overlaps(taken, left, top, right, top + lineHeight)) return;
    }
    taken.push(left, top, right, top + lineHeight);
    ctx.globalAlpha = colors.text.opacity * alpha;
    ctx.fillText(text, px, top);
    drawn += 1;
  };
  if (highlighting) {
    label(active, 1, true);
    for (const i of neighbours) if (i < n) label(i, 1, true);
  }
  const rest = highlighting ? base * dim : base;
  if (rest > 0.02) {
    const order = scene.labelOrder;
    for (let k = 0; k < order.length && drawn < MAX_LABELS && tried < MAX_LABELS * 4; k++) {
      const i = order[k] as number;
      if (i >= n || (highlighting && (i === active || neighbours.has(i)))) continue;
      label(i, rest, false);
    }
  }
  ctx.globalAlpha = 1;
}
