import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppInternal } from '../internal';
import { FoldManager } from './fold-manager';
import { fakeFile } from './testing/fake-app';

const app = { appId: 'vault-1' } as unknown as AppInternal;

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('FoldManager', () => {
  it('stores fold info under <appId>-note-fold-<path> as JSON', () => {
    const manager = new FoldManager(app);
    const info = { folds: [{ from: 0, to: 4 }, { from: 7, to: 9 }], lines: 12 };
    manager.save(fakeFile('Notes/One.md'), info);
    expect(JSON.parse(window.localStorage.getItem('vault-1-note-fold-Notes/One.md')!)).toEqual(info);
    expect(manager.load(fakeFile('Notes/One.md'))).toEqual(info);
    expect(manager.loadPath('Notes/One.md')).toEqual(info);
    expect(manager.loadPath('Other.md')).toBeNull();
  });

  it('reads the app id at call time', () => {
    const late = { appId: '' } as unknown as AppInternal;
    const manager = new FoldManager(late);
    (late as { appId: string }).appId = 'later';
    manager.savePath('a.md', { folds: [{ from: 1, to: 2 }], lines: 3 });
    expect(window.localStorage.getItem('later-note-fold-a.md')).not.toBeNull();
  });

  it('removes the entry for an info without folds or null', () => {
    const manager = new FoldManager(app);
    manager.savePath('a.md', { folds: [{ from: 1, to: 2 }], lines: 3 });
    manager.savePath('a.md', { folds: [], lines: 3 });
    expect(window.localStorage.getItem('vault-1-note-fold-a.md')).toBeNull();
    manager.savePath('a.md', { folds: [{ from: 1, to: 2 }], lines: 3 });
    manager.save(fakeFile('a.md'), null);
    expect(manager.loadPath('a.md')).toBeNull();
  });

  it('answers null for unreadable or mis-shaped JSON', () => {
    const manager = new FoldManager(app);
    window.localStorage.setItem('vault-1-note-fold-bad.md', '{not json');
    window.localStorage.setItem('vault-1-note-fold-shape.md', JSON.stringify({ folds: 'x', lines: 1 }));
    window.localStorage.setItem('vault-1-note-fold-null.md', 'null');
    expect(manager.loadPath('bad.md')).toBeNull();
    expect(manager.loadPath('shape.md')).toBeNull();
    expect(manager.loadPath('null.md')).toBeNull();
  });

  it('swallows storage exceptions', () => {
    const manager = new FoldManager(app);
    const failing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    vi.spyOn(window, 'localStorage', 'get').mockReturnValue(failing as unknown as Storage);
    expect(() => manager.savePath('a.md', { folds: [{ from: 1, to: 2 }], lines: 3 })).not.toThrow();
    expect(() => manager.savePath('a.md', null)).not.toThrow();
    expect(manager.loadPath('a.md')).toBeNull();
  });
});
