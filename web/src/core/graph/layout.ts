// A force-directed layout that stays cheap at thousands of nodes: link springs, a pull towards the
// centre, and repulsion between all nodes approximated with a Barnes-Hut quadtree, so one step is
// O(n log n). Everything lives in typed arrays; a step allocates nothing. No DOM: the same code
// runs in a worker and on the page.

export interface ForceParams {
  /** 0..1: how strongly nodes are pulled to the middle (`graph.json` `centerStrength`). */
  centerStrength: number;
  /** 0..20: how strongly nodes push each other away (`repelStrength`). */
  repelStrength: number;
  /** 0..1: how stiff links are (`linkStrength`). */
  linkStrength: number;
  /** 30..500: how long links want to be (`linkDistance`). */
  linkDistance: number;
}

export const DEFAULT_FORCES: ForceParams = { centerStrength: 0.518713248970312, repelStrength: 10, linkStrength: 1, linkDistance: 250 };

const THETA2 = 0.81;
const ALPHA_MIN = 0.002;
const ALPHA_DECAY = 0.0228;
const VELOCITY_DECAY = 0.6;
const MIN_DISTANCE2 = 1;

export class Simulation {
  readonly n: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  /** Pairs of node indices. */
  private readonly links: Uint32Array;
  private readonly degree: Uint32Array;
  /** -1, or the node is held where the user dragged it. */
  private pinned = -1;
  private pinX = 0;
  private pinY = 0;
  /** Force evaluations of the last step (a body or a whole cell against a node); tests read it. */
  interactions = 0;
  alpha = 1;
  /** What `alpha` settles at: above zero while a node is dragged, so the layout keeps moving. */
  alphaTarget = 0;
  private params: ForceParams = { ...DEFAULT_FORCES };

  // The quadtree, rebuilt every step. A cell is a leaf (holds a chain of bodies) or has children.
  private capacity = 0;
  private child = new Int32Array(0);
  private body = new Int32Array(0);
  private mass = new Float32Array(0);
  private cx = new Float32Array(0);
  private cy = new Float32Array(0);
  private size = new Float32Array(0);
  private nextBody: Int32Array;
  private cells = 0;
  private stack = new Int32Array(256);

  /**
   * `links` holds pairs of node indices. Positions given in `x` / `y` are kept (`NaN` marks a node
   * without one); the rest start on a spiral around the middle, which unfolds without tangles.
   */
  constructor(n: number, links: Uint32Array, x?: Float32Array, y?: Float32Array) {
    this.n = n;
    this.links = links;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.degree = new Uint32Array(n);
    this.nextBody = new Int32Array(n);
    for (let i = 0; i < links.length; i++) this.degree[links[i] as number]! += 1;
    const radius = 10;
    const angle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const px = x ? (x[i] as number) : NaN;
      const py = y ? (y[i] as number) : NaN;
      if (Number.isFinite(px) && Number.isFinite(py)) {
        this.x[i] = px;
        this.y[i] = py;
      } else {
        const r = radius * Math.sqrt(0.5 + i);
        this.x[i] = r * Math.cos(i * angle);
        this.y[i] = r * Math.sin(i * angle);
      }
    }
  }

  setParams(params: ForceParams): void {
    this.params = { ...params };
  }

  /** Holds a node at a position (while it is dragged). */
  pin(index: number, x: number, y: number): void {
    this.pinned = index;
    this.pinX = x;
    this.pinY = y;
  }

  unpin(): void {
    this.pinned = -1;
  }

  /** Whether another step would still move anything noticeably. */
  get active(): boolean {
    return this.alpha >= ALPHA_MIN || this.alphaTarget > 0;
  }

  step(): void {
    const { n, x, y, vx, vy } = this;
    if (n === 0) return;
    this.alpha += (this.alphaTarget - this.alpha) * ALPHA_DECAY;
    const alpha = this.alpha;
    const { centerStrength, repelStrength, linkStrength, linkDistance } = this.params;

    // Links: a spring per link, softer at well-connected nodes so hubs do not collapse.
    const links = this.links;
    const distance = 30 + linkDistance * 0.16;
    const degree = this.degree;
    for (let i = 0; i < links.length; i += 2) {
      const a = links[i] as number;
      const b = links[i + 1] as number;
      let dx = (x[b] as number) + (vx[b] as number) - (x[a] as number) - (vx[a] as number);
      let dy = (y[b] as number) + (vy[b] as number) - (y[a] as number) - (vy[a] as number);
      if (dx === 0 && dy === 0) {
        dx = ((i * 0.618) % 1) - 0.5 || 0.1;
        dy = ((i * 0.382) % 1) - 0.5 || 0.1;
      }
      const length = Math.sqrt(dx * dx + dy * dy);
      const da = degree[a] as number;
      const db = degree[b] as number;
      const k = ((length - distance) / length) * alpha * (linkStrength / Math.min(da, db));
      dx *= k;
      dy *= k;
      const bias = da / (da + db);
      vx[b]! -= dx * bias;
      vy[b]! -= dy * bias;
      vx[a]! += dx * (1 - bias);
      vy[a]! += dy * (1 - bias);
    }

    // Repulsion between every pair, far groups taken as one body.
    this.interactions = 0;
    if (repelStrength > 0) {
      this.buildTree();
      const strength = -repelStrength * 12 * alpha;
      for (let i = 0; i < n; i++) this.repel(i, strength);
    }

    // The pull to the middle keeps unconnected parts from drifting off.
    const gravity = centerStrength * 0.12 * alpha;
    for (let i = 0; i < n; i++) {
      vx[i] = ((vx[i] as number) - (x[i] as number) * gravity) * VELOCITY_DECAY;
      vy[i] = ((vy[i] as number) - (y[i] as number) * gravity) * VELOCITY_DECAY;
      x[i]! += vx[i] as number;
      y[i]! += vy[i] as number;
    }
    if (this.pinned >= 0 && this.pinned < n) {
      x[this.pinned] = this.pinX;
      y[this.pinned] = this.pinY;
      vx[this.pinned] = 0;
      vy[this.pinned] = 0;
    }
  }

  private grow(): void {
    const capacity = Math.max(64, this.capacity * 2, this.n * 3);
    const child = new Int32Array(capacity * 4);
    child.set(this.child);
    const body = new Int32Array(capacity);
    body.set(this.body);
    const mass = new Float32Array(capacity);
    const cx = new Float32Array(capacity);
    const cy = new Float32Array(capacity);
    const size = new Float32Array(capacity);
    size.set(this.size);
    this.child = child;
    this.body = body;
    this.mass = mass;
    this.cx = cx;
    this.cy = cy;
    this.size = size;
    this.capacity = capacity;
  }

  private newCell(size: number): number {
    if (this.cells >= this.capacity) this.grow();
    const cell = this.cells++;
    const at = cell * 4;
    this.child[at] = this.child[at + 1] = this.child[at + 2] = this.child[at + 3] = -1;
    this.body[cell] = -1;
    this.size[cell] = size;
    return cell;
  }

  private buildTree(): void {
    const { n, x, y } = this;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const px = x[i] as number;
      const py = y[i] as number;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const extent = Math.max(maxX - minX, maxY - minY, 1);
    this.cells = 0;
    this.newCell(extent);
    for (let i = 0; i < n; i++) {
      let cell = 0;
      let x0 = minX;
      let y0 = minY;
      let half = extent / 2;
      const px = x[i] as number;
      const py = y[i] as number;
      for (;;) {
        const at = cell * 4;
        const isLeaf = this.child[at] === -1 && this.child[at + 1] === -1 && this.child[at + 2] === -1 && this.child[at + 3] === -1;
        if (isLeaf) {
          const held = this.body[cell] as number;
          // An empty leaf takes the body; so does a leaf too small to split (coincident nodes).
          if (held === -1 || half < 1e-3) {
            this.nextBody[i] = held;
            this.body[cell] = i;
            break;
          }
          // Split: the body that was here moves one level down, then this one follows.
          this.body[cell] = -1;
          const hx = x[held] as number;
          const hy = y[held] as number;
          const hq = (hx >= x0 + half ? 1 : 0) + (hy >= y0 + half ? 2 : 0);
          const moved = this.newCell(half);
          this.child[cell * 4 + hq] = moved;
          this.body[moved] = held;
        }
        const right = px >= x0 + half;
        const down = py >= y0 + half;
        const quadrant = (right ? 1 : 0) + (down ? 2 : 0);
        let next = this.child[cell * 4 + quadrant] as number;
        if (next === -1) {
          next = this.newCell(half);
          this.child[cell * 4 + quadrant] = next;
        }
        if (right) x0 += half;
        if (down) y0 += half;
        half /= 2;
        cell = next;
      }
    }
    // Children are created after their parents, so one backwards pass sums the masses upwards.
    for (let cell = this.cells - 1; cell >= 0; cell--) {
      let m = 0;
      let sx = 0;
      let sy = 0;
      for (let b = this.body[cell] as number; b !== -1; b = this.nextBody[b] as number) {
        m += 1;
        sx += x[b] as number;
        sy += y[b] as number;
      }
      const at = cell * 4;
      for (let q = 0; q < 4; q++) {
        const c = this.child[at + q] as number;
        if (c === -1) continue;
        const cm = this.mass[c] as number;
        m += cm;
        sx += (this.cx[c] as number) * cm;
        sy += (this.cy[c] as number) * cm;
      }
      this.mass[cell] = m;
      this.cx[cell] = m > 0 ? sx / m : 0;
      this.cy[cell] = m > 0 ? sy / m : 0;
    }
  }

  private repel(i: number, strength: number): void {
    const px = this.x[i] as number;
    const py = this.y[i] as number;
    let fx = 0;
    let fy = 0;
    let top = 0;
    let count = 0;
    let stack = this.stack;
    stack[top++] = 0;
    while (top > 0) {
      const cell = stack[--top] as number;
      const m = this.mass[cell] as number;
      if (m === 0) continue;
      const at = cell * 4;
      const isLeaf = this.child[at] === -1 && this.child[at + 1] === -1 && this.child[at + 2] === -1 && this.child[at + 3] === -1;
      if (isLeaf) {
        for (let b = this.body[cell] as number; b !== -1; b = this.nextBody[b] as number) {
          if (b === i) continue;
          let dx = (this.x[b] as number) - px;
          let dy = (this.y[b] as number) - py;
          let d2 = dx * dx + dy * dy;
          if (d2 === 0) {
            // Nodes on one spot push apart in a direction that depends on their indices.
            dx = ((i * 0.37 + b * 0.61) % 1) - 0.5 || 0.1;
            dy = ((i * 0.73 + b * 0.19) % 1) - 0.5 || 0.1;
            d2 = dx * dx + dy * dy;
          }
          if (d2 < MIN_DISTANCE2) d2 = Math.sqrt(MIN_DISTANCE2 * d2);
          const f = strength / d2;
          fx += dx * f;
          fy += dy * f;
          count += 1;
        }
        continue;
      }
      const dx = (this.cx[cell] as number) - px;
      const dy = (this.cy[cell] as number) - py;
      let d2 = dx * dx + dy * dy;
      const s = this.size[cell] as number;
      if (s * s < THETA2 * d2) {
        if (d2 < MIN_DISTANCE2) d2 = Math.sqrt(MIN_DISTANCE2 * d2);
        const f = (strength * m) / d2;
        fx += dx * f;
        fy += dy * f;
        count += 1;
        continue;
      }
      if (top + 4 > stack.length) {
        const bigger = new Int32Array(stack.length * 2);
        bigger.set(stack);
        this.stack = stack = bigger;
      }
      for (let q = 0; q < 4; q++) {
        const c = this.child[at + q] as number;
        if (c !== -1) stack[top++] = c;
      }
    }
    this.vx[i]! += fx;
    this.vy[i]! += fy;
    this.interactions += count;
  }
}
