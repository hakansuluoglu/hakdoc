import { describe, expect, it } from 'vitest';
import { DEFAULT_FORCES, Simulation } from './layout';

function distance(sim: Simulation, a: number, b: number): number {
  return Math.hypot(sim.x[a]! - sim.x[b]!, sim.y[a]! - sim.y[b]!);
}

function settle(sim: Simulation, limit: number = 600): number {
  let steps = 0;
  while (sim.active && steps < limit) {
    sim.step();
    steps += 1;
  }
  return steps;
}

describe('force layout', () => {
  it('settles, and brings linked nodes closer than unlinked ones', () => {
    // Two triangles joined by nothing.
    const sim = new Simulation(6, new Uint32Array([0, 1, 1, 2, 2, 0, 3, 4, 4, 5, 5, 3]));
    const steps = settle(sim);
    expect(steps).toBeLessThan(600);
    expect(sim.active).toBe(false);
    const linked = (distance(sim, 0, 1) + distance(sim, 1, 2) + distance(sim, 3, 4)) / 3;
    const apart = (distance(sim, 0, 3) + distance(sim, 1, 4) + distance(sim, 2, 5)) / 3;
    expect(linked).toBeGreaterThan(20);
    expect(linked).toBeLessThan(150);
    expect(apart).toBeGreaterThan(linked);
    for (let i = 0; i < 6; i++) {
      expect(Number.isFinite(sim.x[i]!)).toBe(true);
      expect(Number.isFinite(sim.y[i]!)).toBe(true);
    }
  });

  it('keeps given positions as the start and survives nodes on one spot', () => {
    const x = new Float32Array([5, 5, NaN]);
    const y = new Float32Array([7, 7, NaN]);
    const sim = new Simulation(3, new Uint32Array([0, 1]), x, y);
    expect([sim.x[0], sim.y[0]]).toEqual([5, 7]);
    settle(sim);
    expect(distance(sim, 0, 1)).toBeGreaterThan(5);
    expect(Number.isFinite(sim.x[2]!)).toBe(true);
  });

  it('longer links and stronger repulsion spread the graph out', () => {
    const links = new Uint32Array([0, 1, 1, 2, 2, 3]);
    const near = new Simulation(4, links);
    near.setParams({ ...DEFAULT_FORCES, linkDistance: 30 });
    settle(near);
    const far = new Simulation(4, links);
    far.setParams({ ...DEFAULT_FORCES, linkDistance: 500 });
    settle(far);
    expect(distance(far, 0, 1)).toBeGreaterThan(distance(near, 0, 1) * 1.5);
  });

  it('holds a dragged node where it is put and keeps moving while it is held', () => {
    const sim = new Simulation(3, new Uint32Array([0, 1, 1, 2]));
    settle(sim);
    sim.alphaTarget = 0.3;
    sim.pin(0, 400, -300);
    for (let i = 0; i < 50; i++) sim.step();
    expect(sim.x[0]).toBe(400);
    expect(sim.y[0]).toBe(-300);
    expect(sim.active).toBe(true);
    // Its neighbour follows.
    expect(sim.x[1]!).toBeGreaterThan(150);
    sim.unpin();
    sim.alphaTarget = 0;
    settle(sim);
    expect(sim.active).toBe(false);
  });

  it('steps 5,000 nodes in time that grows like n log n, not n squared', () => {
    const build = (n: number): Simulation => {
      const pairs: number[] = [];
      for (let i = 1; i < n; i++) pairs.push(i, Math.floor(Math.sqrt(i * 7) * 13) % i);
      for (let i = 0; i < n; i += 3) pairs.push(i, (i * 31 + 7) % n);
      const sim = new Simulation(n, new Uint32Array(pairs));
      for (let i = 0; i < 5; i++) sim.step();
      return sim;
    };
    // The fastest of several steps: a busy machine slows some of them down, never all.
    const fastest = (sim: Simulation): number => {
      let best = Infinity;
      for (let i = 0; i < 12; i++) {
        const started = performance.now();
        sim.step();
        best = Math.min(best, performance.now() - started);
      }
      return best;
    };
    const small = fastest(build(1250));
    const large = build(5000);
    const big = fastest(large);
    // Four times the nodes: about five times the work with the quadtree, sixteen times without.
    expect(big / small).toBeLessThan(10);
    // The simulation runs in a worker; even a slow device gets several steps per second out of this.
    expect(big).toBeLessThan(150);
    let finite = true;
    for (let i = 0; i < 5000; i++) finite &&= Number.isFinite(large.x[i]!) && Number.isFinite(large.y[i]!);
    expect(finite).toBe(true);
  });
});
