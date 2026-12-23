// Runs the layout and hands positions to the view: in a worker, or in small slices on the page
// when a worker cannot be started. Either way the page's thread never does a long stretch of work.
import { Simulation, type ForceParams } from './layout';
import type { FromWorker, ToWorker } from './worker';

export interface LayoutInput {
  n: number;
  /** Pairs of node indices. */
  links: Uint32Array;
  /** Start positions; `NaN` for nodes that have none yet. */
  x: Float32Array;
  y: Float32Array;
  params: ForceParams;
  /** How much the layout may still move: 1 for a new graph, less when most nodes keep their place. */
  alpha: number;
}

export type TickListener = (x: Float32Array, y: Float32Array, active: boolean) => void;

/** How long the page may spend on layout per frame when there is no worker. */
const INLINE_SLICE_MS = 6;

export class LayoutEngine {
  /** `worker` or `inline`; tests and the hand-off read it. */
  mode: 'worker' | 'inline';
  private worker: Worker | null = null;
  private sim: Simulation | null = null;
  private frame = 0;
  private generation = 0;
  private readonly onTick: TickListener;

  constructor(onTick: TickListener) {
    this.onTick = onTick;
    this.mode = 'inline';
    try {
      // The `new Worker(new URL(…, import.meta.url))` form is what Vite recognises and bundles.
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.mode = 'worker';
      this.worker.onmessage = (event: MessageEvent<FromWorker>) => {
        const message = event.data;
        if (message.generation === this.generation) this.onTick(message.x, message.y, message.active);
      };
      this.worker.onerror = () => this.fallBack();
    } catch {
      this.worker = null;
    }
  }

  private input: LayoutInput | null = null;

  start(input: LayoutInput): void {
    this.input = input;
    this.generation += 1;
    if (this.worker) {
      this.send({ type: 'init', ...input });
      return;
    }
    this.sim = new Simulation(input.n, input.links, input.x, input.y);
    this.sim.setParams(input.params);
    this.sim.alpha = input.alpha;
    this.onTick(this.sim.x, this.sim.y, this.sim.active);
    this.loop();
  }

  setParams(params: ForceParams): void {
    if (this.input) this.input = { ...this.input, params };
    if (this.worker) this.send({ type: 'params', params });
    else if (this.sim) {
      this.sim.setParams(params);
      this.sim.alpha = Math.max(this.sim.alpha, 0.5);
      this.loop();
    }
  }

  pin(index: number, x: number, y: number): void {
    if (this.worker) this.send({ type: 'pin', index, x, y });
    else if (this.sim) {
      this.sim.pin(index, x, y);
      this.sim.alphaTarget = 0.3;
      this.loop();
    }
  }

  unpin(): void {
    if (this.worker) this.send({ type: 'unpin' });
    else if (this.sim) {
      this.sim.unpin();
      this.sim.alphaTarget = 0;
      this.loop();
    }
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.sim = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private send(message: ToWorker): void {
    this.worker?.postMessage(message);
  }

  /** The worker script failed to load or crashed: carry on on the page with what was last started. */
  private fallBack(): void {
    this.worker?.terminate();
    this.worker = null;
    this.mode = 'inline';
    if (this.input) this.start(this.input);
  }

  private loop(): void {
    if (this.frame || !this.sim) return;
    const tick = (): void => {
      this.frame = 0;
      const sim = this.sim;
      if (!sim || !sim.active) return;
      const started = performance.now();
      do sim.step();
      while (sim.active && performance.now() - started < INLINE_SLICE_MS);
      this.onTick(sim.x, sim.y, sim.active);
      if (sim.active) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}
