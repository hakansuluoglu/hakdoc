// Module-mocking cases, kept apart from loaders.test.ts so the real libraries there stay untouched.
import { afterEach, describe, expect, it, vi } from 'vitest';

const g = window as unknown as Record<string, any>;

afterEach(() => {
  vi.doUnmock('mermaid');
  vi.resetModules();
});

describe('lazy loaders — failure and pre-existing globals', () => {
  it('forgets a failed load, so the next call tries again and can succeed', async () => {
    let attempts = 0;
    vi.doMock('mermaid', () => {
      attempts++;
      if (attempts === 1) throw new Error('chunk failed to load');
      return {
        default: {},
        createMermaid: () => ({
          initialize: () => undefined,
          render: async () => ({ svg: '<svg></svg>', diagramType: 'stub' }),
          parse: async () => ({ diagramType: 'stub' }),
        }),
      };
    });
    const { loadMermaid } = await import('./loaders');

    const first = loadMermaid();
    await expect(first).rejects.toThrow();
    expect(g.mermaid).toBeUndefined();

    // A new attempt, not the cached rejection.
    vi.resetModules();
    const second = loadMermaid();
    expect(second).not.toBe(first);
    const mermaid = await second;
    expect(typeof mermaid.render).toBe('function');
    expect(loadMermaid()).toBe(second);
    delete g.mermaid;
  });

  it('keeps an existing window.mermaid and still resolves with its own instance', async () => {
    const existing = { own: 'build' };
    g.mermaid = existing;
    try {
      const { loadMermaid } = await import('./loaders');
      const mermaid = await loadMermaid();
      expect(g.mermaid).toBe(existing);
      expect(mermaid).not.toBe(existing);
      expect(typeof mermaid.render).toBe('function');
    } finally {
      delete g.mermaid;
    }
  });

  it('treats a null window.mermaid as absent', async () => {
    g.mermaid = null;
    try {
      const { loadMermaid } = await import('./loaders');
      const mermaid = await loadMermaid();
      expect(g.mermaid).toBe(mermaid);
    } finally {
      delete g.mermaid;
    }
  });

  it('keeps an existing Prism object but still forces manual mode before loading', async () => {
    const { loadPrism } = await import('./loaders');
    g.Prism = { manual: false, custom: 1 };
    const pending = loadPrism();
    expect(g.Prism).toMatchObject({ manual: true, custom: 1 });
    const prism = await pending;
    expect(prism.manual).toBe(true);
    expect(typeof prism.highlight).toBe('function');
    delete g.Prism;
  });
});
