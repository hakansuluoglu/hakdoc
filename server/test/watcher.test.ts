import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VaultWatcher, type VaultChange } from '../vault/watcher.ts';

let root: string;
let watcher: VaultWatcher;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-watch-')));
  watcher = new VaultWatcher(root);
  await watcher.start();
});

afterEach(async () => {
  await watcher.stop();
  await fs.rm(root, { recursive: true, force: true });
});

describe('VaultWatcher', () => {
  it('reports no change for a name with a backslash, which clients would read as another path', async () => {
    const seen: VaultChange[] = [];
    watcher.on('change', (change) => seen.push(change));
    await fs.writeFile(path.join(root, 'Projects\\Plan.md'), 'odd file');
    await fs.writeFile(path.join(root, 'marker.md'), 'x');
    for (let i = 0; i < 200 && !seen.some((change) => change.path === 'marker.md'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(seen.map((change) => change.path)).toEqual(['marker.md']);
  });
});
