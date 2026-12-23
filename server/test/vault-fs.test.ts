import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultFs } from '../vault/vault-fs.ts';

let root: string;
let vault: VaultFs;

beforeEach(async () => {
  // realpath: macOS temp folders live behind a symlink, and the vault root must be canonical.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-vaultfs-')));
  vault = new VaultFs(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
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

  it('stays small when many folders link to one another', async () => {
    // Each folder links to every other one. Refusing only links back to an enclosing folder still
    // walks every chain of distinct folders, which grows like a factorial.
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const name of names) await put(`${name}/note.md`);
    for (const from of names) {
      for (const to of names) if (to !== from) await fs.symlink(`../${to}`, path.join(root, from, `to-${to}`));
    }
    const entries = await vault.tree();
    expect(entries.length).toBeLessThan(200);
    expect(entries.map((entry) => entry.path)).toEqual(expect.arrayContaining(['a/note.md', 'a/to-b', 'a/to-b/note.md', 'f/note.md']));
  });

  it('still walks a symlink to a folder that is not an ancestor', async () => {
    await put('real/n.md');
    await fs.symlink('real', path.join(root, 'alias'));
    expect((await vault.tree()).map((entry) => entry.path)).toEqual(['alias', 'alias/n.md', 'real', 'real/n.md']);
  });
});

describe('rename', () => {
  /** Makes `lstat` of one absolute path answer with the entry at another, whatever the disk's case rules. */
  function lstatAnswers(asked: string, answeredBy: string): void {
    const lstat = fs.lstat.bind(fs) as (p: string) => Promise<import('node:fs').Stats>;
    vi.spyOn(fs, 'lstat').mockImplementation(((p: string) => lstat(p === asked ? answeredBy : p)) as typeof fs.lstat);
  }

  it('changes only the case of a name', async () => {
    await put('a.md', 'note');
    await vault.rename('a.md', 'A.md');
    expect(await fs.readdir(root)).toEqual(['A.md']);
    expect(await fs.readFile(path.join(root, 'A.md'), 'utf8')).toBe('note');
  });

  it('refuses a case-only rename onto a different note (case-sensitive disk)', async () => {
    await put('ideas.md', 'agent copy');
    await put('other.md', 'original');
    // On a case-sensitive disk `Ideas.md` is a note of its own; `other.md` stands in for it here.
    lstatAnswers(path.join(root, 'Ideas.md'), path.join(root, 'other.md'));
    const rename = vi.spyOn(fs, 'rename');
    await expect(vault.rename('ideas.md', 'Ideas.md')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(rename).not.toHaveBeenCalled();
  });

  it('allows a case-only rename when both spellings are one entry (case-insensitive disk)', async () => {
    await put('ideas.md', 'note');
    lstatAnswers(path.join(root, 'Ideas.md'), path.join(root, 'ideas.md'));
    await vault.rename('ideas.md', 'Ideas.md');
    expect(await fs.readdir(root)).toEqual(['Ideas.md']);
  });
});

describe('symlinks that lead out of the vault', () => {
  let outside: string;

  beforeEach(async () => {
    outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-outside-')));
  });

  afterEach(async () => {
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('refuses to append through a symlink whose target does not exist yet', async () => {
    await fs.symlink(path.join(outside, 'new.md'), path.join(root, 'dangling.md'));
    await expect(vault.append('dangling.md', 'PWNED\n')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(vault.write('dangling.md', 'PWNED\n')).rejects.toMatchObject({ code: 'EACCES' });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('refuses a path below a symlinked folder that does not exist yet', async () => {
    await fs.symlink(path.join(outside, 'missing'), path.join(root, 'folder'));
    await expect(vault.append('folder/new.md', 'PWNED\n')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(vault.mkdir('folder/sub')).rejects.toMatchObject({ code: 'EACCES' });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('still writes through a symlink to a note inside the vault', async () => {
    await put('real.md', 'one\n');
    await fs.symlink('real.md', path.join(root, 'alias.md'));
    await vault.append('alias.md', 'two\n');
    expect(await fs.readFile(path.join(root, 'real.md'), 'utf8')).toBe('one\ntwo\n');
  });

  it('does not trash into a .trash symlink that points outside', async () => {
    await put('keep.md', 'note');
    await fs.symlink(outside, path.join(root, '.trash'));
    await expect(vault.trash('keep.md')).rejects.toMatchObject({ code: 'EACCES' });
    expect(await fs.readdir(outside)).toEqual([]);
    expect(await fs.readFile(path.join(root, 'keep.md'), 'utf8')).toBe('note');
  });
});

describe('names with a backslash', () => {
  // A legal file name on Linux and macOS (a synced `Projects\Plan.md`), but clients read a backslash
  // as a separator: such an entry must not become a second name for `Projects/Plan.md`.
  const odd = 'Projects\\Plan.md';

  beforeEach(async () => {
    await put('Projects/Plan.md', 'the real note');
    await put(odd, 'odd file');
  });

  it('are left out of tree and list', async () => {
    expect((await vault.tree()).map((entry) => entry.path)).toEqual(['Projects', 'Projects/Plan.md']);
    expect(await vault.list('')).toEqual({ files: [], folders: ['Projects'] });
  });

  it('are refused, never rewritten to another path', async () => {
    await expect(vault.resolver.resolve(odd)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(vault.remove(odd)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(vault.trash(odd)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(vault.write(odd, 'overwritten')).rejects.toMatchObject({ code: 'EINVAL' });
    expect(await fs.readFile(path.join(root, 'Projects/Plan.md'), 'utf8')).toBe('the real note');
    expect(await fs.readFile(path.join(root, odd), 'utf8')).toBe('odd file');
  });
});
