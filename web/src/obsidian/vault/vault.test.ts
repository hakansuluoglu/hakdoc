import { afterEach, describe, expect, it } from 'vitest';
import type { AppInternal } from '../internal';
import { TFile, TFolder } from './files';
import type { TAbstractFile } from './files';
import { HttpAdapter } from './http-adapter';
import { FakeServer, MemoryQueueStore, settle } from './testing';
import { Vault } from './vault';

const vaults: Vault[] = [];

interface Harness {
  server: FakeServer;
  vault: Vault;
  adapter: HttpAdapter;
  socket: ReturnType<FakeServer['client']>['events'];
  /** `create a.md`, `rename old -> new`, … in the order the vault fired them. */
  log: string[];
  /** Loads the tree the way boot does. */
  boot(): Promise<void>;
}

function connect(server: FakeServer, clientId: string = 'tab-1', store?: MemoryQueueStore): Harness {
  const { api, events } = server.client(clientId);
  const adapter = new HttpAdapter(api);
  const app = { api, events: events.asServerEvents(), appId: '0123456789abcdef' } as unknown as AppInternal;
  const vault = new Vault(app, adapter, 'Test Vault');
  vault.sync.renameWindowMs = 15;
  vaults.push(vault);
  const log: string[] = [];
  vault.on('create', (file) => log.push(`create ${file.path}`));
  vault.on('modify', (file) => log.push(`modify ${file.path}`));
  vault.on('delete', (file) => log.push(`delete ${file.path}`));
  vault.on('rename', (file, oldPath) => log.push(`rename ${oldPath} -> ${file.path}`));
  return {
    server,
    vault,
    adapter,
    socket: events,
    log,
    async boot() {
      await adapter.openQueue('test', store ?? null);
      const tree = await api.tree();
      vault.populate(tree);
      await settle();
    },
  };
}

async function start(files: Record<string, string> = {}): Promise<Harness> {
  const harness = connect(new FakeServer(files));
  await harness.boot();
  harness.log.length = 0;
  return harness;
}

/** Waits long enough for a held half of a rename to be applied on its own. */
const afterRenameWindow = () => new Promise((resolve) => setTimeout(resolve, 60));

afterEach(() => {
  for (const vault of vaults.splice(0)) vault.dispose();
  localStorage.clear();
});

describe('Vault: the tree', () => {
  it('is empty until populate and then holds every visible entry, parents first', async () => {
    const h = connect(new FakeServer({ 'Home.md': '# Home', 'Notes/Alpha.md': 'a', 'Notes/Deep/Leaf.md': 'l', 'pic.PNG': 'x', '.obsidian/app.json': '{}', 'Notes/.hidden.md': 'h' }));
    expect(h.vault.getFiles()).toEqual([]);
    expect(h.vault.getRoot().children).toEqual([]);
    expect(h.vault.getAbstractFileByPath('Home.md')).toBeNull();

    await h.boot();
    expect(h.log).toEqual(['create Home.md', 'create Notes', 'create Notes/Alpha.md', 'create Notes/Deep', 'create Notes/Deep/Leaf.md', 'create pic.PNG']);
    expect(h.vault.getFiles().map((file) => file.path).sort()).toEqual(['Home.md', 'Notes/Alpha.md', 'Notes/Deep/Leaf.md', 'pic.PNG']);
    expect(h.vault.getAbstractFileByPath('.obsidian/app.json')).toBeNull();
    expect(h.vault.getAbstractFileByPath('Notes/.hidden.md')).toBeNull();
  });

  it('gives files and folders the observed fields', async () => {
    const h = await start({ 'Notes/Alpha.v2.MD': 'abc', '.x': '', 'Notes/noext': '', 'Notes/trailing.': '' });
    const root = h.vault.getRoot();
    expect([root.path, root.name, root.parent, root.isRoot()]).toEqual(['/', '', null, true]);
    expect(h.vault.getAbstractFileByPath('/')).toBe(root);

    const file = h.vault.getFileByPath('Notes/Alpha.v2.MD')!;
    expect(file).toBeInstanceOf(TFile);
    expect([file.path, file.name, file.basename, file.extension]).toEqual(['Notes/Alpha.v2.MD', 'Alpha.v2.MD', 'Alpha.v2', 'md']);
    expect(file.stat).toEqual({ ctime: expect.any(Number), mtime: h.server.mtime('Notes/Alpha.v2.MD'), size: 3 });
    expect(file.vault).toBe(h.vault);
    expect(file.parent).toBe(h.vault.getFolderByPath('Notes'));
    expect(file.parent!.parent).toBe(root);
    expect(h.vault.getFolderByPath('Notes')!.children.map((child) => child.name).sort()).toEqual(['Alpha.v2.MD', 'noext', 'trailing.']);

    expect([h.vault.getFileByPath('Notes/noext')!.basename, h.vault.getFileByPath('Notes/noext')!.extension]).toEqual(['noext', '']);
    expect([h.vault.getFileByPath('Notes/trailing.')!.basename, h.vault.getFileByPath('Notes/trailing.')!.extension]).toEqual(['trailing.', '']);
    expect(h.vault.fileMap['Notes/Alpha.v2.MD']).toBe(file);
    expect(Object.keys(h.vault.fileMap).sort()).toEqual(['/', 'Notes', 'Notes/Alpha.v2.MD', 'Notes/noext', 'Notes/trailing.']);
  });

  it('looks paths up by exact case, and case-insensitively on request', async () => {
    const h = await start({ 'Home.md': '', 'Notes/Alpha.md': '' });
    expect(h.vault.getAbstractFileByPath('home.md')).toBeNull();
    expect(h.vault.getFileByPath('Notes')).toBeNull();
    expect(h.vault.getFolderByPath('Home.md')).toBeNull();
    expect(h.vault.getAbstractFileByPathInsensitive('home.md')?.path).toBe('Home.md');
    expect(h.vault.getAbstractFileByPathInsensitive('NOTES/alpha.MD')?.path).toBe('Notes/Alpha.md');
    expect(h.vault.getAbstractFileByPathInsensitive('nope.md')).toBeNull();
    // Names that exist on every object must not be mistaken for entries.
    expect(h.vault.getAbstractFileByPath('constructor')).toBeNull();
    expect(h.vault.getAbstractFileByPath('toString')).toBeNull();
  });

  it('lists files, Markdown files, folders and everything', async () => {
    const h = await start({ 'a.md': '', 'b.png': '', 'F/c.md': '', 'F/G/d.canvas': '' });
    expect(h.vault.getMarkdownFiles().map((file) => file.path).sort()).toEqual(['F/c.md', 'a.md']);
    expect(h.vault.getAllFolders().map((folder) => folder.path).sort()).toEqual(['F', 'F/G']);
    expect(h.vault.getAllFolders(true).map((folder) => folder.path).sort()).toEqual(['/', 'F', 'F/G']);
    expect(h.vault.getAllLoadedFiles()).toHaveLength(7);
    const visited: string[] = [];
    Vault.recurseChildren(h.vault.getFolderByPath('F')!, (entry) => visited.push(entry.path));
    expect(visited).toEqual(['F', 'F/G', 'F/G/d.canvas', 'F/c.md']);
    expect(h.vault.getName()).toBe('Test Vault');
    expect(h.adapter.getName()).toBe('Test Vault');
    expect(h.vault.getResourcePath(h.vault.getFileByPath('b.png')!)).toBe(`${h.adapter.getResourcePath('b.png')}&v=${h.server.mtime('b.png')}`);
  });

  it('handles a file whose name is a property of every object', async () => {
    const h = await start({ __proto__: 'x', constructor: 'y' } as Record<string, string>);
    h.server.put('__proto__', 'p');
    await h.vault.reconcile();
    expect(h.vault.getFileByPath('constructor')).toBeInstanceOf(TFile);
    expect(h.vault.getFileByPath('__proto__')).toBeInstanceOf(TFile);
  });
});

describe('Vault: creating', () => {
  it('creates a file, fires create once and returns the TFile', async () => {
    const h = await start({ 'Notes/a.md': '' });
    const file = await h.vault.create('Notes/New.md', 'hello');
    expect(file).toBeInstanceOf(TFile);
    expect(file.path).toBe('Notes/New.md');
    expect(file.stat.size).toBe(5);
    expect(h.server.text('Notes/New.md')).toBe('hello');
    await settle();
    expect(h.log).toEqual(['create Notes/New.md']);
    expect(h.vault.getFileByPath('Notes/New.md')).toBe(file);
  });

  it('fires create once also when the echo arrives before the answer', async () => {
    const h = await start();
    h.server.echo = 'before';
    const file = await h.vault.create('New.md', 'hello');
    await settle();
    expect(h.log).toEqual(['create New.md']);
    expect(h.vault.getFileByPath('New.md')).toBe(file);
  });

  it('raises the reference errors', async () => {
    const h = await start({ 'Home.md': '', 'Notes/a.md': '' });
    await expect(h.vault.create('Home.md', '')).rejects.toThrow('File already exists.');
    // A sibling that differs only by case would collide on a case-folding file system.
    await expect(h.vault.create('home.md', '')).rejects.toThrow('File already exists.');
    await expect(h.vault.create('Missing/x.md', '')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(h.vault.create('a:b.md', '')).rejects.toThrow('File name cannot contain any of the following characters: \\ / :');
    await expect(h.vault.create('../x.md', '')).rejects.toThrow('Path "../x.md" is outside the vault.');
    await expect(h.vault.createFolder('Notes')).rejects.toThrow('Folder already exists.');
    expect(h.server.paths()).toEqual(['Home.md', 'Notes', 'Notes/a.md']);
    expect(h.log).toEqual([]);
  });

  it('normalises the path it is given', async () => {
    const h = await start({ 'Notes/a.md': '' });
    const file = await h.vault.create('/Notes\\b.md', '');
    expect(file.path).toBe('Notes/b.md');
  });

  it('reports "already exists" when another device created the path first', async () => {
    const h = await start();
    h.server.put('Race.md', 'theirs');
    await expect(h.vault.create('Race.md', 'mine')).rejects.toThrow('File already exists.');
    expect(h.server.text('Race.md')).toBe('theirs');
    await settle();
    expect(h.vault.getFileByPath('Race.md')).toBeInstanceOf(TFile);
  });

  it('writes a dot path but fails, as the reference does', async () => {
    const h = await start();
    await expect(h.vault.create('.secret.md', 'x')).rejects.toThrow(/hidden/);
    expect(h.server.text('.secret.md')).toBe('x');
    expect(h.vault.getAbstractFileByPath('.secret.md')).toBeNull();
  });

  it('creates folders with their missing parents and binary files', async () => {
    const h = await start();
    const folder = await h.vault.createFolder('A/B/C');
    expect(folder).toBeInstanceOf(TFolder);
    expect(folder.parent!.path).toBe('A/B');
    const file = await h.vault.createBinary('A/B/C/pic.png', new Uint8Array([1, 2, 3]).buffer);
    expect(file.stat.size).toBe(3);
    expect([...new Uint8Array(await h.vault.readBinary(file))]).toEqual([1, 2, 3]);
    await settle();
    expect(h.log).toEqual(['create A', 'create A/B', 'create A/B/C', 'create A/B/C/pic.png']);
  });
});

describe('Vault: reading', () => {
  it('reads from the server and serves cachedRead from memory until the file changes', async () => {
    const h = await start({ 'a.md': 'one' });
    const file = h.vault.getFileByPath('a.md')!;
    expect(await h.vault.cachedRead(file)).toBe('one');
    h.server.calls.length = 0;
    expect(await h.vault.cachedRead(file)).toBe('one');
    expect(h.server.calls).toEqual([]);
    expect(await h.vault.read(file)).toBe('one');
    expect(h.server.calls).toEqual(['read a.md']);

    h.server.external.write('a.md', 'two');
    await settle();
    expect(h.log).toEqual(['modify a.md']);
    expect(await h.vault.cachedRead(file)).toBe('two');
  });

  it('strips a byte-order mark and does not write it back', async () => {
    const h = await start();
    h.server.put('bom.md', new Uint8Array([0xef, 0xbb, 0xbf, 0x61]));
    await h.vault.reconcile();
    const file = h.vault.getFileByPath('bom.md')!;
    expect(await h.vault.read(file)).toBe('a');
    await h.vault.process(file, (text) => text + 'b');
    expect([...h.server.nodes.get('bom.md')!.data]).toEqual([0x61, 0x62]);
  });

  it('notices on read that a file changed without an event, and says so', async () => {
    const h = await start({ 'a.md': 'one' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.put('a.md', 'changed quietly');
    expect(await h.vault.read(file)).toBe('changed quietly');
    expect(h.log).toEqual(['modify a.md']);
    expect(file.stat.mtime).toBe(h.server.mtime('a.md'));
  });

  it('keeps answering from the cache when the server is unreachable', async () => {
    const h = await start({ 'a.md': 'cached text', 'b.md': 'never read' });
    const a = h.vault.getFileByPath('a.md')!;
    await h.vault.read(a);
    h.server.offline = true;
    expect(await h.vault.read(a)).toBe('cached text');
    expect(await h.vault.cachedRead(a)).toBe('cached text');
    await expect(h.vault.read(h.vault.getFileByPath('b.md')!)).rejects.toMatchObject({ code: 'EOFFLINE' });
  });
});

describe('Vault: writing', () => {
  it('modifies a file, updates its stat and fires modify once', async () => {
    const h = await start({ 'a.md': 'one' });
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.modify(file, 'two!');
    await settle();
    expect(h.server.text('a.md')).toBe('two!');
    expect(file.stat).toMatchObject({ mtime: h.server.mtime('a.md'), size: 4 });
    expect(h.log).toEqual(['modify a.md']);
    h.server.calls.length = 0;
    expect(await h.vault.cachedRead(file)).toBe('two!');
    expect(h.server.calls).toEqual([]);
  });

  it('fires modify once also when the echo overtakes the answer', async () => {
    const h = await start({ 'a.md': 'one' });
    h.server.echo = 'before';
    await h.vault.modify(h.vault.getFileByPath('a.md')!, 'two');
    await settle();
    expect(h.log).toEqual(['modify a.md']);
  });

  it('does not conflict with itself when writes follow each other without waiting', async () => {
    const h = await start({ 'a.md': '0' });
    const file = h.vault.getFileByPath('a.md')!;
    await Promise.all(['1', '2', '3', '4', '5'].map((text) => h.vault.modify(file, text)));
    await settle();
    expect(h.server.text('a.md')).toBe('5');
    expect(h.log).toEqual(['modify a.md', 'modify a.md', 'modify a.md', 'modify a.md', 'modify a.md']);
  });

  it('ignores the late echo of an own write that a newer own write replaced', async () => {
    const h = await start({ 'a.md': '0' });
    h.server.echo = 'manual';
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.modify(file, 'first');
    await h.vault.modify(file, 'second');
    const latest = file.stat.mtime;
    h.server.deliver();
    await settle();
    expect(file.stat.mtime).toBe(latest);
    expect(h.log).toEqual(['modify a.md', 'modify a.md']);
  });

  it('refuses to overwrite a version it has not seen and surfaces a typed conflict', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    // Another device saves; the change event has not arrived here yet.
    h.server.put('a.md', 'their edit');
    const error = await h.vault.modify(file, 'my edit').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ECONFLICT', path: 'a.md', stat: { mtime: h.server.mtime('a.md') } });
    expect(error).toBeInstanceOf(Error);
    expect(h.server.text('a.md')).toBe('their edit');
    // The tree now shows their version, and the vault said so.
    expect(file.stat.mtime).toBe(h.server.mtime('a.md'));
    expect(h.log).toEqual(['modify a.md']);
    expect(await h.vault.read(file)).toBe('their edit');
    // "Keep mine" is writing again.
    await h.vault.modify(file, 'my edit');
    expect(h.server.text('a.md')).toBe('my edit');
  });

  it('honours the base the caller names, even after the tree has caught up with a remote change', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    const loadedAt = file.stat.mtime;
    h.server.external.write('a.md', 'their edit');
    await settle();
    expect(file.stat.mtime).not.toBe(loadedAt);
    // An editor that still holds text based on the old version must not win silently.
    await expect(h.vault.modify(file, 'stale buffer', { ifMtime: loadedAt })).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(h.server.text('a.md')).toBe('their edit');
  });

  it('does not call it a conflict when only the modification time moved', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.read(file);
    // Touched, or rewritten with identical content, by some tool.
    h.server.put('a.md', 'base');
    await h.vault.modify(file, 'my edit');
    expect(h.server.text('a.md')).toBe('my edit');
  });

  it('treats a refused write as done when the server already holds exactly that content', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.put('a.md', 'same text');
    await h.vault.modify(file, 'same text');
    expect(file.stat.mtime).toBe(h.server.mtime('a.md'));
  });

  it('brings a file back when it was deleted elsewhere while content for it is being saved', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.nodes.delete('a.md');
    await h.vault.modify(file, 'still wanted');
    expect(h.server.text('a.md')).toBe('still wanted');
  });

  it('process re-runs on the newer version instead of overwriting it', async () => {
    const h = await start({ 'list.md': '- a' });
    const file = h.vault.getFileByPath('list.md')!;
    let runs = 0;
    const result = await h.vault.process(file, (text) => {
      if (runs++ === 0) h.server.put('list.md', '- a\n- theirs');
      return text + '\n- mine';
    });
    expect(result).toBe('- a\n- theirs\n- mine');
    expect(h.server.text('list.md')).toBe('- a\n- theirs\n- mine');
    expect(runs).toBe(2);
  });

  it('process calls run one after the other and skip the write when nothing changes', async () => {
    const h = await start({ 'n.md': '0' });
    const file = h.vault.getFileByPath('n.md')!;
    const bump = (text: string) => String(Number(text) + 1);
    await Promise.all([h.vault.process(file, bump), h.vault.process(file, bump), h.vault.process(file, bump)]);
    expect(h.server.text('n.md')).toBe('3');
    h.log.length = 0;
    h.server.calls.length = 0;
    expect(await h.vault.process(file, (text) => text)).toBe('3');
    expect(h.server.calls.filter((call) => call.startsWith('write'))).toEqual([]);
    expect(h.log).toEqual([]);
  });

  it('appends text and binary', async () => {
    const h = await start({ 'log.md': 'a' });
    const file = h.vault.getFileByPath('log.md')!;
    await h.vault.read(file);
    await h.vault.append(file, 'b');
    expect(h.server.text('log.md')).toBe('ab');
    expect(await h.vault.cachedRead(file)).toBe('ab');
    await h.vault.appendBinary(file, new TextEncoder().encode('c').buffer as ArrayBuffer);
    expect(await h.vault.cachedRead(file)).toBe('abc');
    expect(file.stat.size).toBe(3);
  });

  it('works when a plugin wrapped the adapter and dropped the write result', async () => {
    const h = await start({ 'a.md': 'one' });
    const original = h.adapter.write.bind(h.adapter);
    h.adapter.write = async (path, data, options) => {
      await original(path, data, options);
    };
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.modify(file, 'two');
    expect(file.stat.mtime).toBe(h.server.mtime('a.md'));
    const created = await h.vault.create('b.md', 'b');
    expect(created.stat.mtime).toBe(h.server.mtime('b.md'));
  });
});

describe('Vault: moving and removing', () => {
  it('renames a file: same object, new path, one rename event', async () => {
    const h = await start({ 'Notes/a.md': 'text', 'Archive/x.md': '' });
    const file = h.vault.getFileByPath('Notes/a.md')!;
    await h.vault.read(file);
    await h.vault.rename(file, 'Archive/b.md');
    await afterRenameWindow();
    expect(h.log).toEqual(['rename Notes/a.md -> Archive/b.md']);
    expect([file.path, file.name, file.basename, file.parent?.path]).toEqual(['Archive/b.md', 'b.md', 'b', 'Archive']);
    expect(h.vault.getFileByPath('Archive/b.md')).toBe(file);
    expect(h.vault.getAbstractFileByPath('Notes/a.md')).toBeNull();
    expect(h.vault.getFolderByPath('Notes')!.children).toEqual([]);
    expect(h.server.text('Archive/b.md')).toBe('text');
    h.server.calls.length = 0;
    expect(await h.vault.cachedRead(file)).toBe('text');
    expect(h.server.calls).toEqual([]);
  });

  it('renames a folder and reports every entry below it', async () => {
    const h = await start({ 'Old/a.md': '', 'Old/Sub/b.md': '' });
    const a = h.vault.getFileByPath('Old/a.md')!;
    await h.vault.rename(h.vault.getFolderByPath('Old')!, 'New');
    await afterRenameWindow();
    expect(h.log).toEqual(['rename Old -> New', 'rename Old/Sub -> New/Sub', 'rename Old/Sub/b.md -> New/Sub/b.md', 'rename Old/a.md -> New/a.md']);
    expect(a.path).toBe('New/a.md');
    expect(Object.keys(h.vault.fileMap).sort()).toEqual(['/', 'New', 'New/Sub', 'New/Sub/b.md', 'New/a.md']);
    expect(h.vault.getAbstractFileByPathInsensitive('new/sub/B.md')?.path).toBe('New/Sub/b.md');
    expect(h.vault.getAbstractFileByPathInsensitive('old/a.md')).toBeNull();
  });

  it('refuses a rename onto an existing entry, into a missing folder or into itself', async () => {
    const h = await start({ 'a.md': '', 'b.md': '', 'F/c.md': '' });
    const a = h.vault.getFileByPath('a.md')!;
    await expect(h.vault.rename(a, 'b.md')).rejects.toThrow('Destination file already exists!');
    await expect(h.vault.rename(a, 'B.md')).rejects.toThrow('Destination file already exists!');
    await expect(h.vault.rename(a, 'Missing/a.md')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(h.vault.rename(a, 'x:y.md')).rejects.toThrow(/cannot contain/);
    await expect(h.vault.rename(h.vault.getFolderByPath('F')!, 'F/Inner')).rejects.toThrow(/into itself/);
    // Changing only the case of a name is a rename like any other.
    await h.vault.rename(a, 'A.md');
    expect(a.path).toBe('A.md');
    expect(h.log).toEqual(['rename a.md -> A.md']);
  });

  it('deletes files and folders, children before their parents', async () => {
    const h = await start({ 'F/a.md': '', 'F/G/b.md': '', 'c.md': '' });
    const a = h.vault.getFileByPath('F/a.md') as unknown as TAbstractFile;
    await h.vault.delete(h.vault.getFileByPath('c.md')!);
    await h.vault.delete(h.vault.getFolderByPath('F')!);
    await afterRenameWindow();
    expect(h.log).toEqual(['delete c.md', 'delete F/G/b.md', 'delete F/G', 'delete F/a.md', 'delete F']);
    expect(h.server.paths()).toEqual([]);
    expect(a.deleted).toBe(true);
    expect(Object.keys(h.vault.fileMap)).toEqual(['/']);
  });

  it('does not delete a folder with hidden children unless forced', async () => {
    const h = await start({ 'F/a.md': '', 'F/.keep': '' });
    const folder = h.vault.getFolderByPath('F')!;
    await expect(h.vault.delete(folder)).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    expect(h.server.text('F/.keep')).toBe('');
    await h.vault.delete(folder, true);
    expect(h.server.paths()).toEqual([]);
  });

  it('moves to the vault trash, whichever bin is asked for', async () => {
    const h = await start({ 'a.md': 'A', 'b.md': 'B' });
    await h.vault.trash(h.vault.getFileByPath('a.md')!, true);
    await h.vault.trash(h.vault.getFileByPath('b.md')!, false);
    await afterRenameWindow();
    expect(h.server.text('.trash/a.md')).toBe('A');
    expect(h.server.text('.trash/b.md')).toBe('B');
    expect(h.log).toEqual(['delete a.md', 'delete b.md']);
  });

  it('copies a file and a folder', async () => {
    const h = await start({ 'a.md': 'A', 'F/x.md': 'X', 'F/G/y.md': 'Y' });
    const copy = await h.vault.copy(h.vault.getFileByPath('a.md')!, 'F/a copy.md');
    expect(copy).toBeInstanceOf(TFile);
    expect(copy.path).toBe('F/a copy.md');
    expect(h.server.text('F/a copy.md')).toBe('A');
    await expect(h.vault.copy(h.vault.getFileByPath('a.md')!, 'F/x.md')).rejects.toThrow('Destination file already exists!');
    const folder = await h.vault.copy(h.vault.getFolderByPath('F')!, 'F2');
    await settle();
    expect(folder).toBeInstanceOf(TFolder);
    expect(h.vault.getFiles().map((file) => file.path).filter((path) => path.startsWith('F2/')).sort()).toEqual(['F2/G/y.md', 'F2/a copy.md', 'F2/x.md']);
  });
});

describe('Vault: changes made elsewhere', () => {
  it('applies creations, modifications and deletions with the usual events', async () => {
    const h = await start({ 'a.md': 'one' });
    const other = connect(h.server, 'tab-2');
    await other.boot();
    await other.vault.createFolder('Shared');
    await other.vault.create('Shared/new.md', 'n');
    await other.vault.modify(other.vault.getFileByPath('a.md')!, 'two');
    await settle();
    expect(h.log).toEqual(['create Shared', 'create Shared/new.md', 'modify a.md']);
    expect(await h.vault.read(h.vault.getFileByPath('a.md')!)).toBe('two');
    h.log.length = 0;
    await other.vault.delete(other.vault.getFolderByPath('Shared')!);
    await afterRenameWindow();
    expect(h.log).toEqual(['delete Shared/new.md', 'delete Shared']);
  });

  for (const order of ['create-first', 'delete-first'] as const) {
    it(`reports a delete and create pair as one rename (${order})`, async () => {
      const h = await start({ 'Notes/a.md': 'text', 'Archive/keep.md': '' });
      h.server.renameOrder = order;
      const file = h.vault.getFileByPath('Notes/a.md')!;
      h.server.external.rename('Notes/a.md', 'Archive/renamed.md');
      await afterRenameWindow();
      expect(h.log).toEqual(['rename Notes/a.md -> Archive/renamed.md']);
      expect(file.path).toBe('Archive/renamed.md');
      expect(h.vault.getFileByPath('Archive/renamed.md')).toBe(file);
    });

    it(`keeps file identity when a whole folder is renamed elsewhere (${order})`, async () => {
      const h = await start({ 'Old/a.md': 'aaa', 'Old/Sub/b.md': 'bb' });
      h.server.renameOrder = order;
      const a = h.vault.getFileByPath('Old/a.md')!;
      const b = h.vault.getFileByPath('Old/Sub/b.md')!;
      h.server.external.rename('Old', 'New');
      await afterRenameWindow();
      expect(a.path).toBe('New/a.md');
      expect(b.path).toBe('New/Sub/b.md');
      expect(h.log.filter((line) => line.startsWith('rename')).sort()).toEqual(['rename Old/Sub/b.md -> New/Sub/b.md', 'rename Old/a.md -> New/a.md']);
      expect(Object.keys(h.vault.fileMap).sort()).toEqual(['/', 'New', 'New/Sub', 'New/Sub/b.md', 'New/a.md']);
    });
  }

  it('reports a deletion and an unrelated creation as what they are', async () => {
    const h = await start({ 'a.md': 'text' });
    h.server.external.remove('a.md');
    h.server.external.write('b.md', 'other');
    await afterRenameWindow();
    expect(h.log.sort()).toEqual(['create b.md', 'delete a.md']);
  });

  it('treats delete-then-create of the same path as a modification', async () => {
    const h = await start({ 'a.md': 'text' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.external.remove('a.md');
    h.server.external.write('a.md', 'rewritten by an editor that saves atomically');
    await afterRenameWindow();
    expect(h.log).toEqual(['modify a.md']);
    expect(h.vault.getFileByPath('a.md')).toBe(file);
  });

  it('does not act on an old deletion report after this client wrote the file back', async () => {
    const h = await start({ 'a.md': 'text' });
    h.server.echo = 'manual';
    const file = h.vault.getFileByPath('a.md')!;
    // Deleted elsewhere; the report is waiting for a possible rename partner.
    h.server.nodes.delete('a.md');
    h.socket.emitChange({ event: 'delete', path: 'a.md' });
    await h.vault.modify(file, 'saved again here');
    await afterRenameWindow();
    expect(h.server.text('a.md')).toBe('saved again here');
    expect(h.vault.getFileByPath('a.md')).toBe(file);
    expect(h.log).toEqual(['modify a.md']);
  });

  it('does not bring a path back on an old creation report after this client renamed the file away', async () => {
    const h = await start();
    h.server.echo = 'manual';
    const file = await h.vault.create('Untitled.md', '');
    const created = { type: 'file' as const, ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size };
    // The echo of the creation reaches the tab while the rename is on its way to the server.
    const renaming = h.vault.rename(file, 'Named.md');
    h.socket.emitChange({ event: 'create', path: 'Untitled.md', stat: created });
    await renaming;
    await afterRenameWindow();
    await settle();
    expect(h.vault.getFileByPath('Untitled.md')).toBeNull();
    expect(h.vault.getFileByPath('Named.md')).toBe(file);
    expect(h.log).toEqual(['create Untitled.md', 'rename Untitled.md -> Named.md']);
  });

  it('applies a foreign change even when the server tagged it with this client', async () => {
    const h = await start({ 'a.md': 'mine' });
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.modify(file, 'mine 2');
    await settle();
    h.log.length = 0;
    // The server attributes by path and time window, so this lands with our own id.
    const stat = h.server.put('a.md', 'somebody else, right after');
    h.socket.emitChange({ event: 'modify', path: 'a.md', stat, origin: 'tab-1' });
    await settle();
    expect(h.log).toEqual(['modify a.md']);
    expect(file.stat.mtime).toBe(stat.mtime);
  });

  it('fires raw for every reported change, dot paths and own writes included', async () => {
    const h = await start({ 'a.md': '' });
    const raw: string[] = [];
    h.vault.on('raw', (path) => raw.push(path));
    await h.adapter.write('.obsidian/plugins/p/data.json', '{}');
    await h.vault.modify(h.vault.getFileByPath('a.md')!, 'x');
    h.server.external.write('.obsidian/hotkeys.json', '{}');
    await settle();
    expect(raw).toEqual(expect.arrayContaining(['.obsidian/plugins/p/data.json', 'a.md', '.obsidian/hotkeys.json']));
    expect(h.vault.getAbstractFileByPath('.obsidian/hotkeys.json')).toBeNull();
  });

  it('applies changes that were reported before the tree was populated', async () => {
    const server = new FakeServer({ 'a.md': 'one', 'gone.md': '' });
    const h = connect(server);
    const tree = await h.adapter.api.tree();
    // While plugins load: these events arrive before populate.
    server.external.write('a.md', 'two');
    server.external.write('late.md', 'l');
    server.external.remove('gone.md');
    h.vault.populate(tree);
    await afterRenameWindow();
    expect(h.vault.getFileByPath('a.md')!.stat.mtime).toBe(server.mtime('a.md'));
    expect(h.vault.getFileByPath('late.md')).toBeInstanceOf(TFile);
    expect(h.vault.getAbstractFileByPath('gone.md')).toBeNull();
  });

  it('ignores a stale event that the tree listing already superseded', async () => {
    const server = new FakeServer({ 'a.md': 'one' });
    const h = connect(server);
    // The file is deleted and recreated before the listing is taken; the events arrive late.
    server.echo = 'manual';
    server.external.remove('a.md');
    server.put('a.md', 'recreated');
    const tree = await h.adapter.api.tree();
    server.deliver();
    h.vault.populate(tree);
    await afterRenameWindow();
    expect(h.vault.getFileByPath('a.md')).toBeInstanceOf(TFile);
    expect(h.vault.getFileByPath('a.md')!.stat.mtime).toBe(server.mtime('a.md'));
  });
});

describe('Vault: reconnect', () => {
  it('re-reads the tree and applies what was missed, renames included', async () => {
    const h = await start({ 'keep.md': 'k', 'edit.md': 'old', 'gone.md': 'g', 'Notes/move.md': 'moving text', 'Archive/x.md': '' });
    const moved = h.vault.getFileByPath('Notes/move.md')!;
    h.socket.drop();
    h.server.external.write('edit.md', 'new');
    h.server.external.remove('gone.md');
    h.server.external.write('fresh.md', 'f');
    h.server.external.rename('Notes/move.md', 'Archive/move.md');
    h.server.external.mkdir('Empty');
    await settle();
    expect(h.log).toEqual([]);

    h.socket.reconnect();
    await settle(6);
    expect(h.log.sort()).toEqual(['create Empty', 'create fresh.md', 'delete gone.md', 'modify edit.md', 'rename Notes/move.md -> Archive/move.md']);
    expect(moved.path).toBe('Archive/move.md');
    expect(h.vault.getFiles().map((file) => file.path).sort()).toEqual(['Archive/move.md', 'Archive/x.md', 'edit.md', 'fresh.md', 'keep.md']);
  });

  it('does not undo a local change that happened while the listing was on its way', async () => {
    const h = await start({ 'a.md': '' });
    const tree = h.adapter.api.tree.bind(h.adapter.api);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    h.adapter.api.tree = async () => {
      const listing = await tree();
      await gate;
      return listing;
    };
    const reconciling = h.vault.reconcile();
    await settle();
    // The listing was taken before these two happened.
    await h.vault.create('made-meanwhile.md', 'x');
    await h.vault.delete(h.vault.getFileByPath('a.md')!);
    release();
    await reconciling;
    await afterRenameWindow();
    expect(h.vault.getFileByPath('made-meanwhile.md')).toBeInstanceOf(TFile);
    expect(h.vault.getAbstractFileByPath('a.md')).toBeNull();
    expect(h.log).toEqual(['create made-meanwhile.md', 'delete a.md']);
  });

  it('announces the config folder so settings consumers catch up', async () => {
    const h = await start({ '.obsidian/hotkeys.json': '{}', '.obsidian/plugins/p/data.json': '{}', '.obsidian/snippets/s.css': '' });
    const raw: string[] = [];
    h.vault.on('raw', (path) => raw.push(path));
    h.socket.drop();
    h.socket.reconnect();
    await settle(8);
    expect(raw).toEqual(expect.arrayContaining(['.obsidian/hotkeys.json', '.obsidian/plugins/p/data.json', '.obsidian/snippets/s.css']));
  });
});

describe('Vault: offline', () => {
  it('keeps working on cached notes, queues the edits and sends them on reconnect', async () => {
    const h = await start({ 'a.md': 'base' });
    const states: Array<{ online: boolean; pending: number }> = [];
    h.vault.on('hakdoc:sync', (state) => states.push({ online: state.online, pending: state.pending }));
    const file = h.vault.getFileByPath('a.md')!;
    await h.vault.read(file);

    h.server.offline = true;
    h.socket.drop();
    await h.vault.modify(file, 'typed on the train');
    await h.vault.modify(file, 'typed on the train, twice');
    expect(h.vault.isOnline).toBe(false);
    expect(h.vault.pendingWrites).toBe(1);
    expect(await h.vault.read(file)).toBe('typed on the train, twice');
    expect(await h.vault.cachedRead(file)).toBe('typed on the train, twice');
    expect(file.stat.size).toBe(25);
    expect(h.log).toEqual(['modify a.md', 'modify a.md']);
    expect(h.server.text('a.md')).toBe('base');

    h.server.offline = false;
    h.socket.reconnect();
    await settle(8);
    expect(h.server.text('a.md')).toBe('typed on the train, twice');
    expect(h.vault.isOnline).toBe(true);
    expect(h.vault.pendingWrites).toBe(0);
    expect(file.stat.mtime).toBe(h.server.mtime('a.md'));
    // Sending the queue is not another modification.
    expect(h.log).toEqual(['modify a.md', 'modify a.md']);
    expect(states[0]).toEqual({ online: false, pending: 0 });
    expect(states.at(-1)).toEqual({ online: true, pending: 0 });
    expect(states.some((state) => state.pending === 1)).toBe(true);
  });

  it('never replaces a newer server version with a queued edit: both survive', async () => {
    const h = await start({ 'Notes/a.md': 'base' });
    const conflicts: Array<{ path: string; conflictPath: string }> = [];
    h.vault.on('hakdoc:conflict', (info) => conflicts.push(info));
    const file = h.vault.getFileByPath('Notes/a.md')!;
    h.server.offline = true;
    h.socket.drop();
    await h.vault.modify(file, 'mine, offline');
    h.server.put('Notes/a.md', 'theirs, meanwhile');
    h.log.length = 0;

    h.server.offline = false;
    h.socket.reconnect();
    await settle(8);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.path).toBe('Notes/a.md');
    const copy = h.vault.getFileByPath(conflicts[0]!.conflictPath)!;
    expect(copy).toBeInstanceOf(TFile);
    expect(h.server.text('Notes/a.md')).toBe('theirs, meanwhile');
    expect(await h.vault.read(file)).toBe('theirs, meanwhile');
    expect(await h.vault.read(copy)).toBe('mine, offline');
    expect(h.log.sort()).toEqual([`create ${copy.path}`, 'modify Notes/a.md']);
    expect(h.vault.pendingWrites).toBe(0);
  });

  it('keeps an edited file whose server copy was deleted meanwhile', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.offline = true;
    h.socket.drop();
    await h.vault.modify(file, 'edited offline');
    h.server.nodes.delete('a.md');
    h.server.offline = false;
    h.socket.reconnect();
    await settle(8);
    expect(h.server.text('a.md')).toBe('edited offline');
    expect(h.vault.getFileByPath('a.md')).toBe(file);
  });

  it('creates, appends and processes offline when it holds the text', async () => {
    const h = await start({ 'log.md': 'a', 'unread.md': 'u' });
    const log = h.vault.getFileByPath('log.md')!;
    await h.vault.read(log);
    h.server.offline = true;
    const created = await h.vault.create('New offline.md', 'n');
    await h.vault.append(log, 'b');
    expect(await h.vault.process(log, (text) => text + 'c')).toBe('abc');
    expect(await h.vault.read(log)).toBe('abc');
    expect(created).toBeInstanceOf(TFile);
    // Without the text an append cannot be queued safely; the caller is told.
    await expect(h.vault.append(h.vault.getFileByPath('unread.md')!, 'x')).rejects.toMatchObject({ code: 'EOFFLINE' });
    await expect(h.vault.rename(log, 'renamed.md')).rejects.toMatchObject({ code: 'EOFFLINE' });
    await expect(h.vault.createFolder('F')).rejects.toMatchObject({ code: 'EOFFLINE' });
    expect(log.path).toBe('log.md');

    h.server.offline = false;
    await h.adapter.flush();
    expect(h.server.text('log.md')).toBe('abc');
    expect(h.server.text('New offline.md')).toBe('n');
    expect(h.server.text('unread.md')).toBe('u');
  });

  it('shows queued edits again after a reload and sends them', async () => {
    const server = new FakeServer({ 'a.md': 'base' });
    const store = new MemoryQueueStore();
    const first = connect(server, 'tab-1', store);
    await first.boot();
    server.offline = true;
    await first.vault.modify(first.vault.getFileByPath('a.md')!, 'edit before the reload');
    await first.vault.create('new before the reload.md', 'n');
    first.vault.dispose();

    // The page reloads while the connection is back.
    server.offline = false;
    const second = connect(server, 'tab-2', store);
    const tree = await second.adapter.api.tree();
    server.offline = true;
    await second.adapter.openQueue('test', store);
    second.vault.populate(tree);
    expect(await second.vault.read(second.vault.getFileByPath('a.md')!)).toBe('edit before the reload');
    expect(second.vault.getFileByPath('new before the reload.md')).toBeInstanceOf(TFile);
    expect(second.vault.pendingWrites).toBe(2);

    server.offline = false;
    await second.adapter.flush();
    await settle();
    expect(server.text('a.md')).toBe('edit before the reload');
    expect(server.text('new before the reload.md')).toBe('n');
    expect(store.rows.size).toBe(0);
  });

  it('does not let a remote change replace a note that has an unsent edit', async () => {
    const h = await start({ 'a.md': 'base' });
    const file = h.vault.getFileByPath('a.md')!;
    h.server.offline = true;
    await h.vault.modify(file, 'mine');
    // The event socket still works while HTTP fails (a proxy hiccup).
    h.server.external.write('a.md', 'theirs');
    await settle();
    expect(await h.vault.read(file)).toBe('mine');
    h.server.offline = false;
    await h.adapter.flush();
    await settle();
    expect(h.server.text('a.md')).toBe('theirs');
    expect(h.server.paths().some((path) => path.includes('conflict'))).toBe(true);
  });
});
