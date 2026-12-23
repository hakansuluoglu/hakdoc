// Time-slicing helpers. Everything the metadata cache does in bulk (adopting persisted records,
// applying parse results, resolving links) runs in slices of a few milliseconds with a yield in
// between, so a cold index of thousands of notes never holds the main thread for long.

/** Monotonic clock in milliseconds. */
export function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** How long one slice of bulk work may run before it yields. Well under a 50 ms long task. */
export const SLICE_MS = 10;

let channel: MessageChannel | null = null;
const waiting: Array<() => void> = [];

function flush(): void {
  const resolve = waiting.shift();
  if (resolve) resolve();
}

/**
 * Resolves in a later macrotask, letting input, rendering and other tasks run first. A message
 * channel rather than `setTimeout(0)`, which is clamped to 4 ms once nested; and rather than
 * `scheduler.yield()`, whose continuation jumps ahead of the page's other tasks.
 */
export function yieldToMain(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => setTimeout(resolve, 0));
  if (channel === null) {
    channel = new MessageChannel();
    channel.port1.onmessage = flush;
    // Under Node (unit tests) an open port would keep the process alive.
    (channel.port1 as unknown as { unref?: () => void }).unref?.();
  }
  return new Promise((resolve) => {
    waiting.push(resolve);
    channel!.port2.postMessage(0);
  });
}

/**
 * A slice timer: `await slice.pause()` returns at once while the slice still has time and yields
 * to the main thread when it has run out. `longest` is the longest stretch that ran without a
 * yield, for tests and for the report after the first pass.
 */
export class Slicer {
  longest = 0;
  yields = 0;
  private started = now();
  private running = true;

  constructor(private readonly budget: number = SLICE_MS) {}

  /** Whether the current slice is used up. */
  due(): boolean {
    return this.running && now() - this.started >= this.budget;
  }

  /** Marks the start of a new stretch of work, after something else was awaited. */
  restart(): void {
    this.started = now();
    this.running = true;
  }

  /** Ends the current stretch without yielding (before awaiting something else). */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    const ran = now() - this.started;
    if (ran > this.longest) this.longest = ran;
  }

  async pause(): Promise<void> {
    if (!this.due()) return;
    await this.yield();
  }

  async yield(): Promise<void> {
    this.stop();
    this.yields += 1;
    await yieldToMain();
    this.restart();
  }
}
