import { describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

import { TFile } from '@obsidian';
import definition from './index';
import { t } from './strings';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface FakeStore {
  latest(path: string): Promise<unknown>;
  add(path: string, data: string): Promise<number>;
}

function setup(store: FakeStore | null) {
  const texts = new Map([['Note.md', 'The latest text.\n']]);
  const app: any = {
    workspace: { getLeavesOfType: () => [] },
    vault: {
      getAbstractFileByPath: (path: string) => (texts.has(path) ? note : null),
      cachedRead: async (file: TFile) => texts.get(file.path) as string,
      modify: vi.fn(async (file: TFile, data: string) => void texts.set(file.path, data)),
    },
  };
  const note = new TFile(app.vault, 'Note.md');
  const plugin: any = definition.create(app, { id: 'file-recovery', name: 'File recovery' } as any);
  plugin.options = {};
  plugin.store = store;
  return { plugin, app, texts, note };
}

describe('restoring a snapshot', () => {
  it('stores the present text first, then puts the snapshot back', async () => {
    const added: string[] = [];
    const { plugin, texts } = setup({ latest: async () => null, add: async (_path, data) => added.push(data) });
    await plugin.restore('Note.md', 'An older text.\n');
    expect(added).toEqual(['The latest text.\n']);
    expect(texts.get('Note.md')).toBe('An older text.\n');
  });

  it('restores when the present text is already the newest snapshot', async () => {
    const add = vi.fn(async () => 1);
    const { plugin, texts } = setup({ latest: async () => ({ ts: Date.now(), data: 'The latest text.\n' }), add });
    await plugin.restore('Note.md', 'An older text.\n');
    expect(add).not.toHaveBeenCalled();
    expect(texts.get('Note.md')).toBe('An older text.\n');
  });

  it('changes nothing when the present text could not be stored', async () => {
    const quota = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    const { plugin, app, texts } = setup({ latest: async () => null, add: async () => Promise.reject(quota) });
    await expect(plugin.restore('Note.md', 'An older text.\n')).rejects.toThrow(t('restore.notKept'));
    expect(app.vault.modify).not.toHaveBeenCalled();
    expect(texts.get('Note.md')).toBe('The latest text.\n');
  });

  it('changes nothing when snapshots cannot be read at all', async () => {
    const { plugin, app, texts } = setup({ latest: async () => Promise.reject(new Error('blocked')), add: async () => 1 });
    await expect(plugin.restore('Note.md', 'An older text.\n')).rejects.toThrow(t('restore.notKept'));
    expect(app.vault.modify).not.toHaveBeenCalled();
    expect(texts.get('Note.md')).toBe('The latest text.\n');
  });

  it('stores the present text even when the newest snapshot claims a time ahead of this clock', async () => {
    const add = vi.fn(async () => 1);
    const { plugin, texts } = setup({ latest: async () => ({ ts: Date.now() + 60_000, data: 'Other text.\n' }), add });
    await plugin.restore('Note.md', 'An older text.\n');
    // Under force the interval does not apply: the present text is stored whatever the clocks say.
    expect(add).toHaveBeenCalledWith('Note.md', 'The latest text.\n');
    expect(texts.get('Note.md')).toBe('An older text.\n');
  });

  it('keeps queued checks of the same note running after a failed one', async () => {
    let calls = 0;
    const added: string[] = [];
    const { plugin, note } = setup({
      latest: async () => null,
      add: async (_path, data) => {
        calls += 1;
        if (calls === 1) throw new Error('blocked');
        return added.push(data);
      },
    });
    const first = plugin.consider(note, true);
    const second = plugin.consider(note, true);
    await expect(first).resolves.toBe('failed');
    await expect(second).resolves.toBe('stored');
    expect(added).toEqual(['The latest text.\n']);
  });
});
