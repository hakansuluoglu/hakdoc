// The graph views: the whole vault (`graph`) and the surroundings of one note (`localgraph`).
// The layout runs in `LayoutEngine`, drawing is `renderer.ts`; this file is the glue: data from
// the metadata cache, pointer / wheel / touch / keyboard interaction, the settings panel.
import { debounce, getAllTags, ItemView, Keymap, setIcon, TFile } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { buildControls, type ControlsHandle } from './controls';
import { buildGraph, queryTargetOf, type GraphModel, type GraphSource, type LocalScope } from './data';
import { LayoutEngine } from './engine';
import { forcesOf, hasChosenScale, type GraphOptions, type LocalOptions, DEFAULT_LOCAL, DEFAULT_OPTIONS, LIMITS, normalizeLocal, normalizeOptions } from './options';
import { parseQuery } from './query';
import { draw, nodeRadius, type GraphColors, type Paint, type Scene } from './renderer';
import { count, t } from './strings';

export const GRAPH_VIEW_TYPE = 'graph';
export const LOCAL_GRAPH_VIEW_TYPE = 'localgraph';

const NOTE_EXTENSIONS = new Set(['md', 'canvas', 'base']);

/** What the views need from the plugin: the shared options of the global graph. */
export interface GraphHost {
  options: GraphOptions;
  /** Whether `graph.json` held a zoom level somebody chose when it was read. */
  hadStoredScale: boolean;
  requestSaveOptions(): void;
}

// The probe elements themes style (`.graph-view.color-fill { color: … }`), by scene colour.
const PROBES: Array<[keyof Omit<GraphColors, 'font'>, string]> = [
  ['fill', 'color-fill'],
  ['fillTag', 'color-fill-tag'],
  ['fillAttachment', 'color-fill-attachment'],
  ['fillUnresolved', 'color-fill-unresolved'],
  ['fillFocused', 'color-fill-focused'],
  ['fillHighlight', 'color-fill-highlight'],
  ['line', 'color-line'],
  ['lineHighlight', 'color-line-highlight'],
  ['arrow', 'color-arrow'],
  ['text', 'color-text'],
  ['circle', 'color-circle'],
];

interface Drag {
  pointerId: number;
  /** The node being dragged, or -1 when the background is. */
  node: number;
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
  moved: boolean;
  touch: boolean;
}

interface Pinch {
  distance: number;
  scale: number;
  /** The world point under the middle of the two fingers when the pinch began. */
  worldX: number;
  worldY: number;
}

export abstract class GraphViewBase extends ItemView {
  protected readonly host: GraphHost;
  abstract options: GraphOptions;

  canvasEl!: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null = null;
  private emptyEl!: HTMLElement;
  private probeEls = new Map<string, HTMLElement>();
  private controls: ControlsHandle | null = null;
  private engine: LayoutEngine | null = null;
  private resizeObserver: ResizeObserver | null = null;

  model: GraphModel = { nodes: [], links: [] };
  private linkPairs = new Uint32Array(0);
  private x: Float32Array = new Float32Array(0);
  private y: Float32Array = new Float32Array(0);
  private adjacency: number[][] = [];
  private groupColors: Array<string | null> = [];
  private labelOrder = new Uint32Array(0);
  private colors: GraphColors | null = null;

  scale = 1;
  private panX = 0;
  private panY = 0;
  private width = 0;
  private height = 0;
  /** Until the user moves or zooms, the view keeps the whole graph in sight. */
  private autoFit = true;
  /** Start with the zoom level that was saved instead of fitting. */
  protected keepScale = false;
  private active = -1;
  private neighbours = new Set<number>();
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: Drag | null = null;
  private pinch: Pinch | null = null;
  private frame = 0;
  /** Whether the layout is still moving; e2e and the hand-off read it. */
  layoutActive = false;
  /** Whether the layout was started once: until then even an empty model is laid out. */
  private built = false;
  /** A rebuild came while the view was hidden; it runs when the view is shown again. */
  private stale = false;

  private readonly requestRebuild = debounce(() => this.rebuildWhenShown(), 250, true);
  private readonly requestSaveScale = debounce(() => this.persistScale(), 800, true);

  constructor(leaf: O.WorkspaceLeaf, host: GraphHost) {
    super(leaf);
    this.host = host;
    this.icon = 'lucide-git-fork';
  }

  /** The note a local graph is about, with its reach; `null` for the whole vault; `undefined` when there is nothing to show. */
  protected abstract graphScope(): LocalScope | null | undefined;
  /** Saves `options` wherever this view keeps them. */
  abstract persist(): void;
  /** The local graph's own options, when this is one. */
  abstract local: LocalOptions | null;
  protected abstract emptyText(): string;

  get layoutMode(): string {
    return this.engine?.mode ?? 'none';
  }

  // --- Lifecycle -----------------------------------------------------------------------------------

  protected async onOpen(): Promise<void> {
    const contentEl = this.contentEl;
    contentEl.empty();
    contentEl.addClass('graph-view-content');
    this.canvasEl = contentEl.createEl('canvas', { cls: 'graph-view-canvas', attr: { tabindex: '0', role: 'img' } });
    this.ctx = this.canvasEl.getContext('2d');
    this.emptyEl = contentEl.createDiv({ cls: 'graph-view-empty' });
    for (const [, cls] of PROBES) this.probeEls.set(cls, contentEl.createDiv({ cls: `graph-view ${cls}`, attr: { 'aria-hidden': 'true' } }));
    this.controls = buildControls(this, contentEl);

    this.engine = new LayoutEngine((x, y, active) => this.onTick(x, y, active));
    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(contentEl);
    this.bindPointer();

    const cache = this.app.metadataCache;
    this.registerEvent(cache.on('resolved', () => this.requestRebuild()));
    this.registerEvent(this.app.vault.on('delete', () => this.requestRebuild()));
    this.registerEvent(this.app.vault.on('rename', () => this.requestRebuild()));
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        this.colors = null;
        this.requestRender();
      }),
    );
    this.measure();
    this.rebuild();
  }

  protected async onClose(): Promise<void> {
    this.requestRebuild.cancel();
    this.requestSaveScale.run();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.engine?.destroy();
    this.engine = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.controls = null;
    this.contentEl.empty();
  }

  onResize(): void {
    this.measure();
  }

  // --- Data ----------------------------------------------------------------------------------------

  private source(): GraphSource {
    const cache = this.app.metadataCache;
    const files = this.app.vault.getFiles().map((file) => {
      const note = NOTE_EXTENSIONS.has(file.extension);
      const meta = note && file.extension === 'md' ? cache.getFileCache(file) : null;
      const tags = meta ? Array.from(new Set(getAllTags(meta) ?? [])) : [];
      return { path: file.path, note, tags };
    });
    return { files, resolvedLinks: cache.resolvedLinks, unresolvedLinks: cache.unresolvedLinks };
  }

  /** A hidden view (a background tab, a closed sidebar) has nothing to lay out until it is shown. */
  private rebuildWhenShown(): void {
    if (this.width === 0 || this.height === 0) this.stale = true;
    else this.rebuild();
  }

  /** Whether `model` has the drawn nodes in the same order, joined by the same links. */
  private sameShape(model: GraphModel): boolean {
    const { nodes, links } = model;
    if (nodes.length !== this.model.nodes.length || links.length !== this.model.links.length) return false;
    if (nodes.some((node, index) => node.id !== (this.model.nodes[index] as GraphModel['nodes'][number]).id)) return false;
    const n = nodes.length;
    const pairs = new Set(this.model.links.map(([from, to]) => from * n + to));
    return links.every(([from, to]) => pairs.has(from * n + to));
  }

  /** Rebuilds the model from the vault and restarts the layout; nodes that stay keep their place. */
  rebuild(): void {
    if (!this.engine) return;
    this.stale = false;
    const scope = this.graphScope();
    const model = scope === undefined ? { nodes: [], links: [] } : buildGraph(this.source(), this.options, scope);
    // Every save of a note announces `resolved`; most change no node and no link. Then the picture
    // only takes the new tags, and the layout, the hover and a drag in progress are left alone.
    if (this.built && this.sameShape(model)) {
      this.model = model;
      this.updateGroupColors();
      this.requestRender();
      return;
    }
    this.built = true;
    const previous = new Map<string, [number, number]>();
    this.model.nodes.forEach((node, index) => {
      if (index < this.x.length) previous.set(node.id, [this.x[index] as number, this.y[index] as number]);
    });
    const dragged = this.drag && this.drag.node >= 0 ? this.model.nodes[this.drag.node]?.id : undefined;
    this.model = model;
    const { nodes, links } = this.model;
    // The node in hand is found by its id: the order of the nodes may have changed.
    if (this.drag && dragged !== undefined) {
      this.drag.node = nodes.findIndex((node) => node.id === dragged);
      if (this.drag.node === -1) this.drag = null;
    }
    const n = nodes.length;
    const x = new Float32Array(n).fill(NaN);
    const y = new Float32Array(n).fill(NaN);
    let kept = 0;
    nodes.forEach((node, index) => {
      const at = previous.get(node.id);
      if (!at) return;
      x[index] = at[0];
      y[index] = at[1];
      kept += 1;
    });
    this.linkPairs = new Uint32Array(links.length * 2);
    this.adjacency = nodes.map(() => []);
    links.forEach(([from, to], index) => {
      this.linkPairs[index * 2] = from;
      this.linkPairs[index * 2 + 1] = to;
      (this.adjacency[from] as number[]).push(to);
      (this.adjacency[to] as number[]).push(from);
    });
    this.labelOrder = Uint32Array.from(
      nodes.map((_node, index) => index).sort((a, b) => (nodes[b] as GraphModel['nodes'][number]).weight - (nodes[a] as GraphModel['nodes'][number]).weight),
    );
    this.updateGroupColors();
    this.setActive(-1);
    // Until the first positions arrive nothing of the old picture may be drawn against the new model.
    this.x = new Float32Array(0);
    this.y = new Float32Array(0);
    // A graph that mostly existed already only needs to make room for what is new.
    const alpha = n > 0 && kept / n > 0.7 ? 0.3 : 1;
    this.engine.start({ n, links: this.linkPairs.slice(), x, y, params: forcesOf(this.options), alpha });
    this.emptyEl.setText(n === 0 ? this.emptyText() : '');
    this.emptyEl.toggle(n === 0);
    this.canvasEl.setAttribute('aria-label', t('canvas.label', { nodes: count('nodes', n), links: count('links', links.length) }));
    this.requestRender();
  }

  private updateGroupColors(): void {
    const groups = this.options.colorGroups
      .map((group) => ({ matcher: parseQuery(group.query), color: `rgba(${(group.color.rgb >> 16) & 255}, ${(group.color.rgb >> 8) & 255}, ${group.color.rgb & 255}, ${group.color.a})` }))
      .filter((group) => group.matcher !== null);
    this.groupColors = this.model.nodes.map((node) => {
      if (groups.length === 0) return null;
      const target = queryTargetOf(node);
      return groups.find((group) => group.matcher!(target))?.color ?? null;
    });
  }

  // --- What the settings panel calls -------------------------------------------------------------

  /** A filter changed: the set of nodes is different. */
  onFilterChange(): void {
    this.persist();
    this.requestRebuild();
  }

  /** Colours or sizes changed: the same nodes are drawn differently. */
  onDisplayChange(): void {
    this.persist();
    this.updateGroupColors();
    this.requestRender();
  }

  onForcesChange(): void {
    this.persist();
    this.engine?.setParams(forcesOf(this.options));
  }

  /** The options object was replaced from outside (another device, "restore defaults"). */
  onOptionsReplaced(): void {
    this.controls?.refresh();
    this.engine?.setParams(forcesOf(this.options));
    this.rebuild();
  }

  restoreDefaults(): void {
    const keep = { close: this.options.close };
    Object.assign(this.options, normalizeOptions({ ...DEFAULT_OPTIONS, ...keep, scale: this.options.scale }));
    if (this.local) Object.assign(this.local, DEFAULT_LOCAL);
    this.persist();
    this.onOptionsReplaced();
  }

  // --- Layout ticks and drawing ------------------------------------------------------------------

  private onTick(x: Float32Array, y: Float32Array, active: boolean): void {
    if (x.length !== this.model.nodes.length) return;
    // The node in hand is where the pointer is, not where the layout last reported it.
    if (this.drag && this.drag.node >= 0 && this.drag.moved && this.drag.node < this.x.length) {
      x[this.drag.node] = this.x[this.drag.node] as number;
      y[this.drag.node] = this.y[this.drag.node] as number;
    }
    this.x = x;
    this.y = y;
    this.layoutActive = active;
    if (this.autoFit) this.fit(false);
    this.requestRender();
  }

  private measure(): void {
    const rect = this.contentEl.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width === this.width && height === this.height) return;
    const first = this.width === 0 || this.height === 0;
    // The middle of the picture stays in the middle when the pane is resized.
    if (!first) {
      this.panX += (width - this.width) / 2;
      this.panY += (height - this.height) / 2;
    }
    this.width = width;
    this.height = height;
    const dpr = window.devicePixelRatio || 1;
    this.canvasEl.width = Math.max(1, Math.round(width * dpr));
    this.canvasEl.height = Math.max(1, Math.round(height * dpr));
    if (first && this.autoFit) this.fit(false);
    this.requestRender();
    if (this.stale && width > 0 && height > 0) this.rebuild();
  }

  /** Brings the whole graph into view; `animate` is reserved for the button (the change is instant either way). */
  fit(byUser: boolean): void {
    const n = this.x.length;
    if (byUser) {
      this.autoFit = true;
      this.keepScale = false;
    }
    if (n === 0 || this.width === 0 || this.height === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const px = this.x[i] as number;
      const py = this.y[i] as number;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const pad = 60;
    // A label is centred under its node and wider than it: the nodes at the sides keep room for theirs.
    const padX = Math.max(pad, Math.min(160, this.width * 0.3));
    if (!this.keepScale) {
      const fitted = Math.min((this.width - padX) / Math.max(1, maxX - minX), (this.height - pad) / Math.max(1, maxY - minY));
      this.scale = Math.min(1.4, Math.max(LIMITS.scale[0], fitted));
    }
    this.panX = this.width / 2 - ((minX + maxX) / 2) * this.scale;
    this.panY = this.height / 2 - ((minY + maxY) / 2) * this.scale;
    if (byUser) this.requestSaveScale();
    this.requestRender();
  }

  private readColors(): GraphColors {
    const paint = (cls: string): Paint => {
      const style = getComputedStyle(this.probeEls.get(cls) as HTMLElement);
      const opacity = Number.parseFloat(style.opacity);
      return { color: style.color, opacity: Number.isFinite(opacity) ? opacity : 1 };
    };
    const colors = { font: getComputedStyle(this.contentEl).fontFamily || 'sans-serif' } as GraphColors;
    for (const [key, cls] of PROBES) colors[key] = paint(cls);
    return colors;
  }

  requestRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    if (!this.ctx || this.width === 0 || this.height === 0) return;
    this.colors ??= this.readColors();
    const scene: Scene = {
      nodes: this.model.nodes,
      links: this.linkPairs,
      x: this.x,
      y: this.y,
      groupColors: this.groupColors,
      labelOrder: this.labelOrder,
      scale: this.scale,
      panX: this.panX,
      panY: this.panY,
      width: this.width,
      height: this.height,
      dpr: window.devicePixelRatio || 1,
      active: this.active,
      neighbours: this.neighbours,
      nodeSize: this.options.nodeSizeMultiplier,
      lineSize: this.options.lineSizeMultiplier,
      textFade: this.options.textFadeMultiplier,
      showArrow: this.options.showArrow,
    };
    draw(this.ctx, scene, this.colors);
  }

  // --- Interaction ---------------------------------------------------------------------------------

  /** The node at a point of the canvas (CSS pixels), or -1. `slack` widens the target for fingers. */
  nodeAt(px: number, py: number, slack: number = 5): number {
    const n = Math.min(this.x.length, this.model.nodes.length);
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < n; i++) {
      const dx = (this.x[i] as number) * this.scale + this.panX - px;
      const dy = (this.y[i] as number) * this.scale + this.panY - py;
      const reach = nodeRadius((this.model.nodes[i] as GraphModel['nodes'][number]).weight, this.options.nodeSizeMultiplier) * this.scale + slack;
      const distance = dx * dx + dy * dy;
      if (distance <= reach * reach && distance < bestDistance) {
        best = i;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Where a node is drawn, in CSS pixels relative to the canvas; e2e uses it to aim. */
  screenPosition(id: string): { x: number; y: number } | null {
    const index = this.model.nodes.findIndex((node) => node.id === id);
    if (index === -1 || index >= this.x.length) return null;
    return { x: (this.x[index] as number) * this.scale + this.panX, y: (this.y[index] as number) * this.scale + this.panY };
  }

  private setActive(index: number): void {
    if (index === this.active) return;
    this.active = index;
    this.neighbours = new Set(index >= 0 ? this.adjacency[index] : []);
    this.canvasEl?.toggleClass('is-hovering-node', index >= 0);
    this.requestRender();
  }

  private userMoved(): void {
    this.autoFit = false;
  }

  /** Zooms by `factor` keeping the point (`px`, `py`) of the canvas where it is. */
  zoomAt(px: number, py: number, factor: number): void {
    const next = Math.min(LIMITS.scale[1], Math.max(LIMITS.scale[0], this.scale * factor));
    if (next === this.scale) return;
    const worldX = (px - this.panX) / this.scale;
    const worldY = (py - this.panY) / this.scale;
    this.scale = next;
    this.panX = px - worldX * next;
    this.panY = py - worldY * next;
    this.userMoved();
    this.requestSaveScale();
    this.requestRender();
  }

  private local2(evt: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = this.canvasEl.getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  private bindPointer(): void {
    const canvas = this.canvasEl;
    canvas.addEventListener('pointerdown', (evt) => {
      if (evt.pointerType === 'mouse' && evt.button !== 0 && evt.button !== 1) return;
      const at = this.local2(evt);
      canvas.setPointerCapture?.(evt.pointerId);
      this.pointers.set(evt.pointerId, at);
      if (this.pointers.size === 2) {
        // A second finger turns whatever the first one was doing into a pinch.
        if (this.drag && this.drag.node >= 0 && this.drag.moved) this.engine?.unpin();
        this.drag = null;
        const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        this.pinch = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale: this.scale, worldX: (midX - this.panX) / this.scale, worldY: (midY - this.panY) / this.scale };
        this.setActive(-1);
        return;
      }
      if (this.pointers.size > 2) return;
      const touch = evt.pointerType !== 'mouse';
      const node = this.nodeAt(at.x, at.y, touch ? 14 : 5);
      this.drag = { pointerId: evt.pointerId, node, lastX: at.x, lastY: at.y, startX: at.x, startY: at.y, moved: false, touch };
      if (node >= 0) this.setActive(node);
    });

    canvas.addEventListener('pointermove', (evt) => {
      const at = this.local2(evt);
      if (this.pointers.has(evt.pointerId)) this.pointers.set(evt.pointerId, at);
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        this.scale = Math.min(LIMITS.scale[1], Math.max(LIMITS.scale[0], (this.pinch.scale * distance) / this.pinch.distance));
        // The point that was between the fingers stays between them: zoom and pan in one gesture.
        this.panX = (a.x + b.x) / 2 - this.pinch.worldX * this.scale;
        this.panY = (a.y + b.y) / 2 - this.pinch.worldY * this.scale;
        this.userMoved();
        this.requestSaveScale();
        this.requestRender();
        return;
      }
      const drag = this.drag;
      if (drag && drag.pointerId === evt.pointerId) {
        if (!drag.moved && Math.hypot(at.x - drag.startX, at.y - drag.startY) > (drag.touch ? 8 : 4)) drag.moved = true;
        if (!drag.moved) return;
        if (drag.node >= 0 && drag.node < this.x.length) {
          const worldX = (at.x - this.panX) / this.scale;
          const worldY = (at.y - this.panY) / this.scale;
          this.x[drag.node] = worldX;
          this.y[drag.node] = worldY;
          this.engine?.pin(drag.node, worldX, worldY);
        } else {
          this.panX += at.x - drag.lastX;
          this.panY += at.y - drag.lastY;
        }
        drag.lastX = at.x;
        drag.lastY = at.y;
        this.userMoved();
        this.requestRender();
        return;
      }
      // A mouse that merely passes over a node lights up the node and its neighbours.
      if (evt.pointerType === 'mouse' && this.pointers.size === 0) this.setActive(this.nodeAt(at.x, at.y));
    });

    const release = (evt: PointerEvent, cancelled: boolean): void => {
      this.pointers.delete(evt.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      const drag = this.drag;
      if (!drag || drag.pointerId !== evt.pointerId) return;
      this.drag = null;
      if (drag.node >= 0 && drag.moved) this.engine?.unpin();
      else if (drag.node >= 0 && !cancelled) this.openNode(drag.node, evt);
      if (drag.touch) this.setActive(-1);
    };
    canvas.addEventListener('pointerup', (evt) => release(evt, false));
    canvas.addEventListener('pointercancel', (evt) => release(evt, true));
    canvas.addEventListener('pointerleave', (evt) => {
      if (evt.pointerType === 'mouse' && !this.drag) this.setActive(-1);
    });

    canvas.addEventListener(
      'wheel',
      (evt) => {
        evt.preventDefault();
        const at = this.local2(evt);
        // A pinch on a trackpad arrives as a wheel event with the control key set, in small steps.
        const lines = evt.deltaMode === 1 ? 16 : 1;
        const factor = Math.exp(-evt.deltaY * lines * (evt.ctrlKey ? 0.01 : 0.0018));
        this.zoomAt(at.x, at.y, factor);
      },
      { passive: false },
    );
    // Safari on a Mac reports a trackpad pinch through its own gesture events instead of a wheel
    // event with the control key. Fingers on a touch screen are handled above; skip those here.
    let gestureScale = 1;
    let gestureAt = { x: 0, y: 0 };
    canvas.addEventListener('gesturestart', (evt) => {
      evt.preventDefault();
      if (this.pointers.size > 0) return;
      gestureScale = this.scale;
      gestureAt = this.local2(evt as unknown as MouseEvent);
    });
    canvas.addEventListener('gesturechange', (evt) => {
      evt.preventDefault();
      if (this.pointers.size > 0) return;
      const factor = (evt as unknown as { scale?: number }).scale;
      if (typeof factor === 'number' && factor > 0) this.zoomAt(gestureAt.x, gestureAt.y, (gestureScale * factor) / this.scale);
    });
    canvas.addEventListener('gestureend', (evt) => evt.preventDefault());

    canvas.addEventListener('dblclick', (evt) => {
      const at = this.local2(evt);
      if (this.nodeAt(at.x, at.y) === -1) this.fit(true);
    });

    canvas.addEventListener('keydown', (evt) => {
      const step = 60;
      const centre = (): void => this.setActive(this.nodeAt(this.width / 2, this.height / 2, 40));
      switch (evt.key) {
        case 'ArrowLeft':
          this.panX += step;
          break;
        case 'ArrowRight':
          this.panX -= step;
          break;
        case 'ArrowUp':
          this.panY += step;
          break;
        case 'ArrowDown':
          this.panY -= step;
          break;
        case '+':
        case '=':
          this.zoomAt(this.width / 2, this.height / 2, 1.25);
          break;
        case '-':
        case '_':
          this.zoomAt(this.width / 2, this.height / 2, 0.8);
          break;
        case '0':
          this.fit(true);
          break;
        case 'Enter':
          if (this.active >= 0) this.openNode(this.active, evt);
          break;
        default:
          return;
      }
      evt.preventDefault();
      if (evt.key.startsWith('Arrow')) this.userMoved();
      // The node nearest to the middle of the view is the one Enter opens.
      if (evt.key !== 'Enter') centre();
      this.requestRender();
    });
    canvas.addEventListener('blur', () => {
      if (!this.drag) this.setActive(-1);
    });
  }

  private openNode(index: number, evt: MouseEvent | KeyboardEvent): void {
    const node = this.model.nodes[index];
    if (!node) return;
    const newLeaf = Keymap.isModEvent(evt as MouseEvent);
    if (node.type === 'tag') {
      const search = asInternal(this.app).internalPlugins.getEnabledPluginById('global-search') as { openGlobalSearch?: (query: string) => void } | null;
      search?.openGlobalSearch?.(`tag:${node.id}`);
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(node.id);
    if (file instanceof TFile) void this.targetLeaf(newLeaf).openFile(file, { active: true });
    // A note that does not exist yet is created by following the link, as in a note.
    else void this.app.workspace.openLinkText(node.id, '', newLeaf || this.opensElsewhere());
  }

  /** Whether a click opens the note in another tab by default (the local graph sits next to its note). */
  protected opensElsewhere(): boolean {
    return false;
  }

  private targetLeaf(newLeaf: O.PaneType | boolean): O.WorkspaceLeaf {
    if (newLeaf || !this.opensElsewhere()) return this.app.workspace.getLeaf(newLeaf);
    // From a sidebar the note opens in the main area, in the tab the user last worked in.
    return this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit) ?? this.app.workspace.getLeaf(false);
  }

  private persistScale(): void {
    if (Math.abs(this.options.scale - this.scale) < 0.001) return;
    this.options.scale = this.scale;
    this.persist();
  }
}

export class GraphView extends GraphViewBase {
  options: GraphOptions;
  local: LocalOptions | null = null;

  constructor(leaf: O.WorkspaceLeaf, host: GraphHost) {
    super(leaf, host);
    this.options = host.options;
    this.scale = host.options.scale;
    // The shared options carry a zoom chosen earlier in this session (the file's flag is only as
    // fresh as the last read of the file): coming back to the graph must not fit it again.
    this.keepScale = host.hadStoredScale || hasChosenScale(host.options);
  }

  getViewType(): string {
    return GRAPH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('view.title');
  }

  protected graphScope(): null {
    return null;
  }

  protected emptyText(): string {
    return t('empty.global');
  }

  persist(): void {
    this.host.requestSaveOptions();
  }

  /** The plugin read new options (another device changed `graph.json`). */
  adoptOptions(options: GraphOptions): void {
    this.options = options;
    this.onOptionsReplaced();
  }
}

export class LocalGraphView extends GraphViewBase {
  options: GraphOptions;
  local: LocalOptions;
  private file: O.TFile | null = null;

  constructor(leaf: O.WorkspaceLeaf, host: GraphHost) {
    super(leaf, host);
    // Its own copy: the local graph is filtered and sized independently of the global one.
    this.options = normalizeOptions({ ...DEFAULT_OPTIONS, close: true });
    this.local = { ...DEFAULT_LOCAL };
    this.navigation = false;
  }

  getViewType(): string {
    return LOCAL_GRAPH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? t('view.localTitle', { name: this.file.basename }) : t('view.localEmpty');
  }

  protected async onOpen(): Promise<void> {
    await super.onOpen();
    this.registerEvent(this.app.workspace.on('file-open', (file) => this.follow(file)));
    if (!this.file) this.follow(this.app.workspace.getActiveFile());
  }

  getState(): Record<string, unknown> {
    return { file: this.file?.path ?? null, options: { ...this.options, ...this.local } };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    const data = (state && typeof state === 'object' ? state : {}) as { file?: unknown; options?: unknown };
    if (data.options && typeof data.options === 'object') {
      this.options = normalizeOptions(data.options);
      this.local = normalizeLocal(data.options);
      this.scale = this.options.scale;
      this.keepScale = hasChosenScale(data.options);
    }
    const file = typeof data.file === 'string' ? this.app.vault.getAbstractFileByPath(data.file) : null;
    if (file instanceof TFile) this.file = file;
    await super.setState(state, result);
    if (this.canvasEl) this.onOptionsReplaced();
  }

  /** Shows the surroundings of the note the user just opened. */
  private follow(file: O.TFile | null): void {
    if (!file || file === this.file || file.extension !== 'md') return;
    this.file = file;
    (this.leaf as O.WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
    this.titleEl.setText(this.getDisplayText());
    if (this.canvasEl) this.rebuild();
    this.app.workspace.requestSaveLayout();
  }

  protected graphScope(): LocalScope | undefined {
    if (!this.file) return undefined;
    return { path: this.file.path, depth: this.local.localJumps, backlinks: this.local.localBacklinks, forelinks: this.local.localForelinks, interlinks: this.local.localInterlinks };
  }

  protected emptyText(): string {
    return t('empty.local');
  }

  protected opensElsewhere(): boolean {
    return true;
  }

  persist(): void {
    this.app.workspace.requestSaveLayout();
  }
}

/** A small icon button of the graph (`.graph-controls-button`). */
export function controlButton(parent: HTMLElement, modifier: string, icon: string, label: string, onClick: () => void): HTMLElement {
  const el = parent.createEl('button', { cls: `clickable-icon graph-controls-button ${modifier}`, attr: { type: 'button', 'aria-label': label } });
  setIcon(el, icon);
  el.addEventListener('click', onClick);
  return el;
}
