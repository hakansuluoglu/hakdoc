// The layout worker: runs the force simulation off the page's thread and reports positions.
/// <reference lib="webworker" />
import { Simulation, type ForceParams } from './layout';

export type ToWorker =
  | { type: 'init'; n: number; links: Uint32Array; x: Float32Array; y: Float32Array; params: ForceParams; alpha: number }
  | { type: 'params'; params: ForceParams }
  | { type: 'pin'; index: number; x: number; y: number }
  | { type: 'unpin' }
  | { type: 'stop' };

export interface FromWorker {
  type: 'tick';
  /** Which `init` these positions belong to. */
  generation: number;
  x: Float32Array;
  y: Float32Array;
  active: boolean;
}

/** How long one slice of steps may run before the worker looks at its messages again. */
const SLICE_MS = 12;

let sim: Simulation | null = null;
let generation = 0;
let scheduled = false;

function post(): void {
  if (!sim) return;
  const x = sim.x.slice();
  const y = sim.y.slice();
  const message: FromWorker = { type: 'tick', generation, x, y, active: sim.active };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, [x.buffer, y.buffer]);
}

function run(): void {
  scheduled = false;
  if (!sim || !sim.active) return;
  const started = performance.now();
  do sim.step();
  while (sim.active && performance.now() - started < SLICE_MS);
  post();
  schedule();
}

function schedule(): void {
  if (scheduled || !sim || !sim.active) return;
  scheduled = true;
  setTimeout(run, 0);
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'init':
      generation += 1;
      sim = new Simulation(message.n, message.links, message.x, message.y);
      sim.setParams(message.params);
      sim.alpha = message.alpha;
      post();
      break;
    case 'params':
      if (!sim) return;
      sim.setParams(message.params);
      sim.alpha = Math.max(sim.alpha, 0.5);
      break;
    case 'pin':
      if (!sim) return;
      sim.pin(message.index, message.x, message.y);
      sim.alphaTarget = 0.3;
      break;
    case 'unpin':
      if (!sim) return;
      sim.unpin();
      sim.alphaTarget = 0;
      break;
    case 'stop':
      sim = null;
      return;
  }
  schedule();
};
