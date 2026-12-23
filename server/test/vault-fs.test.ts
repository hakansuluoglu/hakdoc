import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VaultFs } from '../vault/vault-fs.ts';

let root: string;
let vault: VaultFs;

beforeEach(async () => {
  // realpath: macOS temp folders live behind a symlink, and the vault root must be canonical.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-vaultfs-')));
  vault = new VaultFs(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function put(vaultPath: string, text = 'x'): Promise<void> {
  await fs.mkdir(path.dirname(path.join(root, vaultPath)), { recursive: true });
  await fs.writeFile(path.join(root, vaultPath), text);
}

describe('tree', () => {
  it('lists a symlink to an enclosing folder once, without walking into it', async () => {
    await put('b.md');
    await put('notes/a.md');
    await fs.symlink('..', path.join(root, 'notes/loop'));
    const entries = await vault.tree();
    expect(entries.map((entry) => entry.path)).toEqual(['b.md', 'notes', 'notes/a.md', 'notes/loop']);
    expect(entries.find((entry) => entry.path === 'notes/loop')?.type).toBe('folder');
  });

  it('ends with several links back to the vault root', async () => {
    await put('a.md');
    await fs.symlink('.', path.join(root, 'x'));
    await fs.symlink('.', path.join(root, 'y'));
    expect((await vault.tree()).map((entry) => entry.path)).toEqual(['a.md', 'x', 'y']);
  });

  it('still walks a symlink to a folder that is not an ancestor', async () => {
    await put('real/n.md');
    await fs.symlink('real', path.join(root, 'alias'));
    expect((await vault.tree()).map((entry) => entry.path)).toEqual(['alias', 'alias/n.md', 'real', 'real/n.md']);
  });
});
