import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The layout itself is tested in layout.test.ts; here only what the view asks of it matters.
const { engines, FakeEngine } = vi.hoisted(() => {
  const engines: Array<InstanceType<typeof FakeEngine>> = [];
  class FakeEngine {
    mode = 'worker';
    starts: Array<{ n: number; x: Float32Array; alpha: number }> = [];
    constructor(readonly onTick: (x: Float32Array, y: Float32Array, active: boolean) => void) {
      engines.push(this);
    }
    start(input: { n: number; x: Float32Array; alpha: number }): void {
      this.starts.push(input);
    }
    setParams(): void {}
    pin(): void {}
    unpin(): void {}
    destroy(): void {}
  }
  return { engines, FakeEngine };
});
type FakeEngine = InstanceType<typeof FakeEngine>;
vi.mock('./engine', () => ({ LayoutEngine: FakeEngine }));
vi.mock('./controls', () => ({ buildControls: () => ({ refresh: () => {} }) }));

import { Events } from '@obsidian';
import type { GraphSource } from './data';
import { DEFAULT_OPTIONS, normalizeOptions } from './options';
import { GraphView } from './view';

/* eslint-disable @typescript-eslint/no-explicit-any */

function sourceOf(paths: string[], links: Record<string, string[]>, tags: Record<string, string[]> = {}): GraphSource {
  const resolvedLinks: Record<string, Record<string, number>> = {};
  for (const [from, targets] of Object.entries(links)) resolvedLinks[from] = Object.fromEntries(targets.map((to) => [to, 1]));
  return { files: paths.map((path) => ({ path, note: true, tags: tags[path] ?? [] })), resolvedLinks, unresolvedLinks: {} };
}

async function openView(initial: GraphSource) {
  const metadataCache = new Events();
  const app: any = { metadataCache, vault: new Events(), workspace: new Events() };
  const view: any = new GraphView({ app } as any, { options: normalizeOptions({ ...DEFAULT_OPTIONS }), hadStoredScale: false, requestSaveOptions: () => {} });
  let source = initial;
  view.source = () => source;
  let size = { width: 800, height: 600 };
  view.contentEl.getBoundingClientRect = () => ({ ...size, top: 0, left: 0, right: size.width, bottom: size.height, x: 0, y: 0 });
  await view.open(document.body.createDiv());
  const engine = engines.at(-1) as FakeEngine;
  /** The layout reports positions for the nodes it was last started with. */
  const settle = (): void => {
    const n = (engine.starts.at(-1) as { n: number }).n;
    const x = Float32Array.from({ length: n }, (_unused, index) => index * 10);
    engine.onTick(x, x.slice(), false);
  };
  return {
    view,
    engine,
    settle,
    setSource: (next: GraphSource) => (source = next),
    resize: (width: number, height: number) => {
      size = { width, height };
      view.onResize();
    },
    resolved: () => metadataCache.trigger('resolved'),
  };
}

beforeEach(() => {
  engines.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const NOTES = ['A.md', 'B.md', 'C.md'];

describe('graph view rebuilds', () => {
  it('does not restart the layout or drop what is drawn when a save changed nothing it shows', async () => {
    const graph = await openView(sourceOf(NOTES, { 'A.md': ['B.md'] }));
    expect(graph.engine.starts).toHaveLength(1);
    graph.settle();
    graph.view.setActive(0);
    const before = graph.view.screenPosition('B.md');

    // A note was saved: the metadata cache reparsed it and announced `resolved`.
    graph.resolved();
    await vi.advanceTimersByTimeAsync(300);
    expect(graph.engine.starts).toHaveLength(1);
    expect(graph.view.screenPosition('B.md')).toEqual(before);
    expect(graph.view.active).toBe(0);
  });

  it('takes the new data of the same nodes without a restart', async () => {
    const graph = await openView(sourceOf(NOTES, { 'A.md': ['B.md'] }));
    graph.settle();
    graph.setSource(sourceOf(NOTES, { 'A.md': ['B.md'] }, { 'C.md': ['#idea'] }));
    graph.resolved();
    await vi.advanceTimersByTimeAsync(300);
    expect(graph.engine.starts).toHaveLength(1);
    expect(graph.view.model.nodes.find((node: any) => node.id === 'C.md').tags).toEqual(['#idea']);
  });

  it('restarts for a new link, keeping the places of the nodes that stay', async () => {
    const graph = await openView(sourceOf(NOTES, { 'A.md': ['B.md'] }));
    graph.settle();
    graph.setSource(sourceOf(NOTES, { 'A.md': ['B.md', 'C.md'] }));
    graph.resolved();
    await vi.advanceTimersByTimeAsync(300);
    expect(graph.engine.starts).toHaveLength(2);
    expect(Array.from((graph.engine.starts[1] as { x: Float32Array }).x)).toEqual([0, 10, 20]);
  });

  it('keeps the dragged node in hand when a rebuild reorders the nodes', async () => {
    const graph = await openView(sourceOf(NOTES, { 'A.md': ['B.md'] }));
    graph.settle();
    graph.view.drag = { pointerId: 1, node: 1, lastX: 0, lastY: 0, startX: 0, startY: 0, moved: true, touch: false };
    graph.setSource(sourceOf(['0.md', ...NOTES], { 'A.md': ['B.md'] }));
    graph.view.rebuild();
    expect(graph.view.model.nodes[graph.view.drag.node].id).toBe('B.md');
  });

  it('waits while the view is hidden and catches up once it is shown again', async () => {
    const graph = await openView(sourceOf(NOTES, { 'A.md': ['B.md'] }));
    graph.settle();
    graph.resize(0, 0);
    graph.setSource(sourceOf(NOTES, { 'A.md': ['B.md', 'C.md'] }));
    graph.resolved();
    await vi.advanceTimersByTimeAsync(300);
    expect(graph.engine.starts).toHaveLength(1);
    graph.resize(800, 600);
    expect(graph.engine.starts).toHaveLength(2);
    expect(graph.view.model.links).toHaveLength(2);
  });

  it('keeps a zoom chosen earlier in the session when the graph is opened again, though the file read at start had none', () => {
    const app: any = { metadataCache: new Events(), vault: new Events(), workspace: new Events() };
    // The file said "scale": 1 when it was read (no choice); the user then zoomed, which the shared options carry.
    const host = { options: normalizeOptions({ ...DEFAULT_OPTIONS, scale: 3.5 }), hadStoredScale: false, requestSaveOptions: () => {} };
    const again: any = new GraphView({ app } as any, host);
    expect(again.keepScale).toBe(true);
    expect(again.scale).toBe(3.5);
    const fresh: any = new GraphView({ app } as any, { ...host, options: normalizeOptions({ ...DEFAULT_OPTIONS }) });
    expect(fresh.keepScale).toBe(false);
  });
});
