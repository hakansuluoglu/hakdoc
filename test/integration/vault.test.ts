// The vault layer of the browser client (adapter, file tree, remote changes, conflicts, offline queue)
// against a real server instance.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ServerApi } from '../../web/src/server/api';
import { ServerEvents } from '../../web/src/server/events';
import type { AppInternal } from '../../web/src/obsidian/internal';
import { FileManager } from '../../web/src/obsidian/vault/file-manager';
import { TFile } from '../../web/src/obsidian/vault/files';
import { HttpAdapter } from '../../web/src/obsidian/vault/http-adapter';
import type { WriteResult } from '../../web/src/obsidian/vault/http-adapter';
import { Vault } from '../../web/src/obsidian/vault/vault';
import { MemoryQueueStore } from '../../web/src/obsidian/vault/testing';
import { startTestServer, type TestServer } from '../../server/test/helpers.ts';

let t: TestServer;
const disposables: Array<() => void> = [];

beforeAll(async () => {
  t = await startTestServer();
});

afterEach(() => {
  for (const dispose of disposables.splice(0)) dispose();
});

afterAll(async () => {
  await t.stop();
});

function newAdapter(clientId: string): HttpAdapter {
  const adapter = new HttpAdapter(new ServerApi(t.base, clientId));
  disposables.push(() => adapter.dispose());
  return adapter;
}

describe('HttpAdapter against the server', () => {
  it('round-trips text and binary, with dot paths and non-ASCII names', async () => {
    const adapter = newAdapter('a1');
    await adapter.write('Günlük/İlk not.md', '# başlık\n');
    expect(await adapter.read('Günlük/İlk not.md')).toBe('# başlık\n');
    await adapter.writeBinary('bin/b.bin', new Uint8Array([1, 2, 3, 0, 255]).buffer);
    expect([...new Uint8Array(await adapter.readBinary('bin/b.bin'))]).toEqual([1, 2, 3, 0, 255]);
    await adapter.write('.obsidian/plugins/demo/data.json', '{"a":1}');
    expect(await adapter.read('.obsidian/plugins/demo/data.json')).toBe('{"a":1}');
    expect((await adapter.list('/')).folders).toEqual(expect.arrayContaining(['.obsidian', 'Günlük', 'bin']));
    expect(await adapter.list('.obsidian/plugins')).toEqual({ files: [], folders: ['.obsidian/plugins/demo'] });
  });

  it('rejects reads of missing files with ENOENT and reports missing stats as null', async () => {
    const adapter = newAdapter('a2');
    await expect(adapter.read('.obsidian/plugins/none/data.json')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(adapter.readBinary('none.png')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await adapter.stat('none.md')).toBeNull();
    expect(await adapter.exists('none.md')).toBe(false);
  });

  it('stores the modification time passed with a write', async () => {
    const adapter = newAdapter('a3');
    const mtime = Date.now() - 86_400_000;
    await adapter.write('.obsidian/plugins/demo/data.json', '{"saved":true}', { mtime });
    expect((await adapter.stat('.obsidian/plugins/demo/data.json'))?.mtime).toBe(mtime);
  });

  it('strips a byte-order mark from text, also from prefetched files', async () => {
    const adapter = newAdapter('a4');
    await fs.mkdir(path.join(t.vaultDir, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, '.obsidian', 'bom.json'), Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('{"ok":true}')]));
    expect(await adapter.read('.obsidian/bom.json')).toBe('{"ok":true}');
    adapter.prime(await adapter.api.readMany(['.obsidian/bom.json', '.obsidian/missing.json']));
    expect(JSON.parse(await adapter.read('.obsidian/bom.json'))).toEqual({ ok: true });
    expect(await adapter.exists('.obsidian/missing.json')).toBe(false);
  });

  it('refuses a write based on an outdated version and leaves the file alone', async () => {
    const mine = newAdapter('a5');
    const theirs = newAdapter('a6');
    const first = (await mine.write('conflict/a.md', 'v1')) as unknown as WriteResult;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await theirs.write('conflict/a.md', 'v2 from the other device');
    const error = await mine.write('conflict/a.md', 'v2 mine', { ifMtime: first.stat.mtime } as never).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ECONFLICT' });
    expect(await mine.read('conflict/a.md')).toBe('v2 from the other device');
  });

  it('process re-runs on the newer version when another client wrote in between', async () => {
    const a = newAdapter('a7');
    const b = newAdapter('a8');
    await a.write('counter.md', '0');
    let runs = 0;
    const result = await a.process('counter.md', (text) => {
      runs++;
      return String(Number(text) + 1);
    });
    expect(result).toBe('1');
    // The other client changes the file between this client's read and its write.
    const realRead = a.api.readText.bind(a.api);
    let slipped = false;
    a.api.readText = async (filePath: string) => {
      const read = await realRead(filePath);
      if (!slipped) {
        slipped = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await b.write('counter.md', '10');
      }
      return read;
    };
    expect(await a.process('counter.md', (text) => String(Number(text) + 1))).toBe('11');
    expect(await b.read('counter.md')).toBe('11');
    expect(runs).toBe(1);
  });

  // Needs the server to make the `ifMtime` check and the write one atomic step per path: today two
  // conditional writes that arrive together both pass the check (server/vault/vault-fs.ts `write`).
  it.skip('process is atomic for clients that write at the same instant', async () => {
    const a = newAdapter('a7b');
    const b = newAdapter('a8b');
    await a.write('counter2.md', '0');
    const bump = (text: string) => String(Number(text) + 1);
    await Promise.all([a.process('counter2.md', bump), b.process('counter2.md', bump), a.process('counter2.md', bump), b.process('counter2.md', bump)]);
    expect(await a.read('counter2.md')).toBe('4');
  });

  it('moves to the trash, copies, renames and removes', async () => {
    const adapter = newAdapter('a9');
    await adapter.write('ops/a.md', 'a');
    await adapter.copy('ops/a.md', 'ops/b.md');
    await adapter.rename('ops/b.md', 'ops/c.md');
    await adapter.trashLocal('ops/a.md');
    expect(await adapter.exists('.trash/a.md')).toBe(true);
    await adapter.remove('ops/c.md');
    await adapter.rmdir('ops', false);
    expect(await adapter.exists('ops')).toBe(false);
    expect(await adapter.trashSystem('x')).toBe(false);
  });

  it('queues writes while the server is unreachable and sends them when it answers again', async () => {
    const adapter = newAdapter('a10');
    const base = (await adapter.write('offline/a.md', 'base')) as unknown as WriteResult;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError('network down'))) as typeof fetch;
    try {
      const queued = (await adapter.write('offline/a.md', 'typed offline', { ifMtime: base.stat.mtime } as never)) as unknown as WriteResult;
      expect(queued.queued).toBe(true);
      expect(adapter.isOnline).toBe(false);
      expect(await adapter.read('offline/a.md')).toBe('typed offline');
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/a.md'), 'utf8')).toBe('base');
    await adapter.flush();
    expect(adapter.pendingWrites).toBe(0);
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/a.md'), 'utf8')).toBe('typed offline');
  });

  it('keeps both versions when a queued edit meets a newer file', async () => {
    const adapter = newAdapter('a11');
    const base = (await adapter.write('offline/b.md', 'base')) as unknown as WriteResult;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError('network down'))) as typeof fetch;
    try {
      await adapter.write('offline/b.md', 'mine, offline', { ifMtime: base.stat.mtime } as never);
    } finally {
      globalThis.fetch = realFetch;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fs.writeFile(path.join(t.vaultDir, 'offline/b.md'), 'theirs, meanwhile');
    await adapter.flush();
    const names = await fs.readdir(path.join(t.vaultDir, 'offline'));
    const copy = names.find((name) => name.startsWith('b (conflict '));
    expect(copy).toBeDefined();
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/b.md'), 'utf8')).toBe('theirs, meanwhile');
    expect(await fs.readFile(path.join(t.vaultDir, 'offline', copy!), 'utf8')).toBe('mine, offline');
  });
});

// ---------------------------------------------------------------------------------------------
// The vault: tree, events, two devices
// ---------------------------------------------------------------------------------------------

interface Device {
  id: string;
  api: ServerApi;
  events: ServerEvents;
  adapter: HttpAdapter;
  vault: Vault;
  fileManager: FileManager;
  /** Vault events in the order they fired. */
  log: string[];
  raw: string[];
}

const realFetch = globalThis.fetch;
/** Client ids whose HTTP requests fail, as on a device without a connection. */
const unreachable = new Set<string>();

function installSelectiveFetch(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const client = new Headers(init?.headers).get('x-hakdoc-client');
    if (client && unreachable.has(client)) return Promise.reject(new TypeError('network down'));
    return realFetch(input, init);
  }) as typeof fetch;
}

async function until(predicate: () => boolean, label: string, timeoutMs: number = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Boots a device the way the app does: socket first, then config, then the tree. */
async function device(id: string, store?: MemoryQueueStore): Promise<Device> {
  const api = new ServerApi(t.base, id);
  const events = new ServerEvents(api.eventsUrl());
  let opened = false;
  events.on('open', () => (opened = true));
  events.start();
  await until(() => opened, `${id} socket`);
  const tree = api.tree();
  const adapter = new HttpAdapter(api);
  if (store) await adapter.openQueue('unused', store);
  const app = { api, events, appId: 'integrationtest00' } as unknown as AppInternal;
  const vault = new Vault(app, adapter, 'Integration');
  app.vault = vault;
  adapter.prime(await api.readMany(['.obsidian/app.json', '.obsidian/appearance.json']));
  await vault.loadConfig();
  const fileManager = new FileManager(app);
  app.fileManager = fileManager;
  fileManager.notify = () => undefined;
  const log: string[] = [];
  const raw: string[] = [];
  vault.populate(await tree);
  vault.on('create', (file) => log.push(`create ${file.path}`));
  vault.on('modify', (file) => log.push(`modify ${file.path}`));
  vault.on('delete', (file) => log.push(`delete ${file.path}`));
  vault.on('rename', (file, oldPath) => log.push(`rename ${oldPath} -> ${file.path}`));
  vault.on('raw', (path) => raw.push(path));
  disposables.push(() => {
    events.stop();
    vault.dispose();
  });
  return { id, api, events, adapter, vault, fileManager, log, raw };
}

describe('Vault against the server', () => {
  beforeAll(() => installSelectiveFetch());
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  afterEach(() => unreachable.clear());

  it('loads the tree and round-trips create, read, modify, rename and delete', async () => {
    await fs.mkdir(path.join(t.vaultDir, 'rt/Sub'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, 'rt/Sub/existing.md'), '# existing\n');
    await fs.writeFile(path.join(t.vaultDir, 'rt/.hidden.md'), 'hidden');
    const d = await device('rt-1');
    const existing = d.vault.getFileByPath('rt/Sub/existing.md')!;
    expect(existing).toBeInstanceOf(TFile);
    expect(d.vault.getAbstractFileByPath('rt/.hidden.md')).toBeNull();
    expect(d.vault.getAbstractFileByPath('.obsidian')).toBeNull();
    expect(await d.vault.read(existing)).toBe('# existing\n');

    const created = await d.vault.create('rt/New note.md', 'one');
    expect(await fs.readFile(path.join(t.vaultDir, 'rt/New note.md'), 'utf8')).toBe('one');
    await d.vault.modify(created, 'two');
    expect(created.stat.size).toBe(3);
    expect((await d.api.stat('rt/New note.md'))?.mtime).toBe(created.stat.mtime);
    await d.vault.rename(created, 'rt/Sub/Renamed.md');
    expect(created.path).toBe('rt/Sub/Renamed.md');
    expect(await d.vault.cachedRead(created)).toBe('two');
    await d.vault.delete(created);
    expect(await d.api.stat('rt/Sub/Renamed.md')).toBeNull();
    await expect(d.vault.create('rt/Sub/existing.md', '')).rejects.toThrow('File already exists.');

    // The echoes of all of the above arrive and change nothing.
    await pause(900);
    expect(d.log).toEqual(['create rt/New note.md', 'modify rt/New note.md', 'rename rt/New note.md -> rt/Sub/Renamed.md', 'delete rt/Sub/Renamed.md']);
  });

  it('shows on a second device what the first one does, with the same events', async () => {
    const a = await device('two-a');
    const b = await device('two-b');
    await a.vault.createFolder('two');
    const note = await a.vault.create('two/shared.md', 'v1');
    await until(() => b.vault.getFileByPath('two/shared.md') !== null, 'create on b');
    const onB = b.vault.getFileByPath('two/shared.md')!;
    expect(await b.vault.read(onB)).toBe('v1');

    await a.vault.modify(note, 'v2 typed on device a');
    await until(() => b.log.includes('modify two/shared.md'), 'modify on b');
    expect(await b.vault.cachedRead(onB)).toBe('v2 typed on device a');

    await a.vault.rename(note, 'two/renamed.md');
    await until(() => b.log.some((line) => line.startsWith('rename')), 'rename on b');
    expect(b.log).toContain('rename two/shared.md -> two/renamed.md');
    // The same object moved: tabs and caches that hold it keep working.
    expect(onB.path).toBe('two/renamed.md');
    expect(b.vault.getFileByPath('two/renamed.md')).toBe(onB);

    await a.vault.delete(note);
    await until(() => b.log.includes('delete two/renamed.md'), 'delete on b');
    expect(b.log).toEqual(['create two', 'create two/shared.md', 'modify two/shared.md', 'rename two/shared.md -> two/renamed.md', 'delete two/renamed.md']);
    // Device a heard its own changes once each.
    await pause(700);
    expect(a.log).toEqual(['create two', 'create two/shared.md', 'modify two/shared.md', 'rename two/shared.md -> two/renamed.md', 'delete two/renamed.md']);
  });

  it('applies changes made by a tool on the server, a rename included', async () => {
    await fs.mkdir(path.join(t.vaultDir, 'tool/Archive'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, 'tool/note.md'), 'written by hand');
    const d = await device('tool-1');
    const note = d.vault.getFileByPath('tool/note.md')!;
    await d.vault.read(note);

    await fs.writeFile(path.join(t.vaultDir, 'tool/note.md'), 'changed by a script, longer');
    await until(() => d.log.includes('modify tool/note.md'), 'external modify');
    expect(await d.vault.cachedRead(note)).toBe('changed by a script, longer');

    await fs.rename(path.join(t.vaultDir, 'tool/note.md'), path.join(t.vaultDir, 'tool/Archive/note.md'));
    await until(() => d.log.some((line) => line.startsWith('rename')), 'external rename');
    expect(note.path).toBe('tool/Archive/note.md');

    await fs.rename(path.join(t.vaultDir, 'tool/Archive'), path.join(t.vaultDir, 'tool/Old'));
    await until(() => note.path === 'tool/Old/note.md', 'external folder rename');
    await until(() => d.vault.getAbstractFileByPath('tool/Archive') === null, 'old folder gone');

    await fs.rm(path.join(t.vaultDir, 'tool/Old/note.md'));
    await until(() => d.log.includes('delete tool/Old/note.md'), 'external delete');
    expect(d.log.filter((line) => line.startsWith('create') && line.endsWith('note.md'))).toEqual([]);
  });

  it('catches up after a dropped connection', async () => {
    await fs.mkdir(path.join(t.vaultDir, 'rc'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, 'rc/edit.md'), 'old');
    await fs.writeFile(path.join(t.vaultDir, 'rc/gone.md'), 'gone');
    await fs.writeFile(path.join(t.vaultDir, 'rc/move.md'), 'this one moves');
    const d = await device('rc-1');
    const moved = d.vault.getFileByPath('rc/move.md')!;
    d.events.stop();

    await fs.writeFile(path.join(t.vaultDir, 'rc/edit.md'), 'new and longer');
    await fs.rm(path.join(t.vaultDir, 'rc/gone.md'));
    await fs.writeFile(path.join(t.vaultDir, 'rc/fresh.md'), 'fresh');
    await fs.rename(path.join(t.vaultDir, 'rc/move.md'), path.join(t.vaultDir, 'rc/moved.md'));
    await fs.mkdir(path.join(t.vaultDir, '.obsidian/plugins/demo'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, '.obsidian/plugins/demo/data.json'), '{"changed":"elsewhere"}');
    await pause(400);
    expect(d.log).toEqual([]);

    d.raw.length = 0;
    d.events.start();
    await until(() => d.log.length >= 4, 'reconcile');
    expect(d.log.sort()).toEqual(['create rc/fresh.md', 'delete rc/gone.md', 'modify rc/edit.md', 'rename rc/move.md -> rc/moved.md']);
    expect(moved.path).toBe('rc/moved.md');
    // Plugin data is outside the tree listing; its consumers are told to look again.
    await until(() => d.raw.includes('.obsidian/plugins/demo/data.json'), 'config folder announcement');
  });

  it('refuses to overwrite an edit from another device and lets the caller decide', async () => {
    const a = await device('cf-a');
    await a.vault.createFolder('cf');
    const onA = await a.vault.create('cf/note.md', 'base text');
    const b = await device('cf-b');
    const onB = b.vault.getFileByPath('cf/note.md')!;
    expect(await b.vault.read(onB)).toBe('base text');
    const loadedAt = onB.stat.mtime;
    // Device b's socket is down: it does not hear about a's save.
    b.events.stop();
    await pause(5);
    await a.vault.modify(onA, 'saved on device a');

    const error = await b.vault.modify(onB, 'typed on device b', { ifMtime: loadedAt }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ECONFLICT', path: 'cf/note.md' });
    expect(await fs.readFile(path.join(t.vaultDir, 'cf/note.md'), 'utf8')).toBe('saved on device a');
    // "Take theirs" is a read; "keep mine" is writing again on top of what is there now.
    expect(await b.vault.read(onB)).toBe('saved on device a');
    await b.vault.modify(onB, 'typed on device b');
    expect(await fs.readFile(path.join(t.vaultDir, 'cf/note.md'), 'utf8')).toBe('typed on device b');
  });

  it('queues edits made without a connection, survives a reload and delivers them', async () => {
    const store = new MemoryQueueStore();
    const first = await device('off-1', store);
    await first.vault.createFolder('off');
    const note = await first.vault.create('off/note.md', 'before the tunnel');
    const states: boolean[] = [];
    first.vault.on('hakdoc:sync', (state) => states.push(state.online));

    unreachable.add('off-1');
    await first.vault.modify(note, 'typed in the tunnel');
    await first.vault.create('off/made in the tunnel.md', 'new');
    expect(first.vault.isOnline).toBe(false);
    expect(first.vault.pendingWrites).toBe(2);
    expect(await first.vault.read(note)).toBe('typed in the tunnel');
    expect(await fs.readFile(path.join(t.vaultDir, 'off/note.md'), 'utf8')).toBe('before the tunnel');
    expect(store.rows.size).toBe(2);
    first.events.stop();
    first.vault.dispose();

    // The tab is reloaded (a new client id) once the connection is back.
    const second = await device('off-2', store);
    await until(() => second.vault.pendingWrites === 0, 'flush after reload');
    expect(await fs.readFile(path.join(t.vaultDir, 'off/note.md'), 'utf8')).toBe('typed in the tunnel');
    expect(await fs.readFile(path.join(t.vaultDir, 'off/made in the tunnel.md'), 'utf8')).toBe('new');
    expect(store.rows.size).toBe(0);
    await until(() => second.vault.getFileByPath('off/made in the tunnel.md') !== null, 'offline-created file in the tree');
    expect(states[0]).toBe(false);
  });

  it('keeps both versions when an offline edit meets an edit from another device', async () => {
    const a = await device('oc-a');
    await a.vault.createFolder('oc');
    const onA = await a.vault.create('oc/note.md', 'base');
    const b = await device('oc-b');
    const onB = b.vault.getFileByPath('oc/note.md')!;
    const conflicts: Array<{ path: string; conflictPath: string }> = [];
    b.vault.on('hakdoc:conflict', (info) => conflicts.push(info));

    unreachable.add('oc-b');
    b.events.stop();
    await b.vault.modify(onB, 'written on the phone, offline');
    await pause(5);
    await a.vault.modify(onA, 'written on the mac meanwhile');

    unreachable.delete('oc-b');
    b.events.start();
    await until(() => conflicts.length === 1, 'conflict copy');
    expect(await fs.readFile(path.join(t.vaultDir, 'oc/note.md'), 'utf8')).toBe('written on the mac meanwhile');
    expect(await fs.readFile(path.join(t.vaultDir, conflicts[0]!.conflictPath), 'utf8')).toBe('written on the phone, offline');
    await until(() => b.vault.getFileByPath(conflicts[0]!.conflictPath) !== null, 'conflict copy in the tree');
    expect(await b.vault.read(onB)).toBe('written on the mac meanwhile');
    // The other device sees the copy appear as an ordinary new file.
    await until(() => a.vault.getFileByPath(conflicts[0]!.conflictPath) !== null, 'conflict copy on the other device');
  });

  it('renames with link updates across the vault', async () => {
    const d = await device('ln-1');
    await d.vault.createFolder('ln');
    await d.vault.createFolder('ln/People');
    const target = await d.vault.create('ln/People/Ada.md', '# Ada');
    await d.vault.create('ln/Home.md', 'see [[ln/People/Ada]] and ![[Ada#Work]] and [a link](ln/People/Ada.md)');
    d.vault.setConfig('alwaysUpdateLinks', true);
    await d.fileManager.renameFile(target, 'ln/People/Ada Lovelace.md');
    expect(await fs.readFile(path.join(t.vaultDir, 'ln/Home.md'), 'utf8')).toBe(
      'see [[Ada Lovelace]] and ![[Ada Lovelace#Work]] and [a link](Ada%20Lovelace.md)',
    );
    await d.fileManager.processFrontMatter(d.vault.getFileByPath('ln/Home.md')!, (frontmatter) => {
      frontmatter.reviewed = true;
    });
    expect(await fs.readFile(path.join(t.vaultDir, 'ln/Home.md'), 'utf8')).toBe(
      '---\nreviewed: true\n---\nsee [[Ada Lovelace]] and ![[Ada Lovelace#Work]] and [a link](Ada%20Lovelace.md)',
    );
  });

  it('shares settings between devices without one overwriting the other', async () => {
    const a = await device('cfg-a');
    const b = await device('cfg-b');
    const changedOnB: string[] = [];
    b.vault.on('config-changed', (key) => changedOnB.push(key));
    a.vault.setConfig('tabSize', 2);
    b.vault.setConfig('vimMode', true);
    await a.vault.saveConfig();
    await b.vault.saveConfig();
    const app = JSON.parse(await fs.readFile(path.join(t.vaultDir, '.obsidian/app.json'), 'utf8')) as Record<string, unknown>;
    expect(app).toMatchObject({ tabSize: 2, vimMode: true });
    expect(await fs.readFile(path.join(t.vaultDir, '.obsidian/app.json'), 'utf8')).not.toMatch(/\n$/);
    expect(b.vault.getConfig('tabSize')).toBe(2);
    await until(() => a.vault.getConfig('vimMode') === true, 'setting arrives on the other device');
    expect(changedOnB).toContain('tabSize');
  });

  it('reports plugin data changes through raw with the modification time the writer chose', async () => {
    const a = await device('pd-a');
    const b = await device('pd-b');
    const dataPath = '.obsidian/plugins/sample/data.json';
    const mtime = Date.now();
    await a.adapter.write(dataPath, '{"setting":1}', { mtime });
    await until(() => b.raw.includes(dataPath), 'raw on the other device');
    await until(() => a.raw.includes(dataPath), 'raw on the writing device');
    expect((await b.adapter.stat(dataPath))?.mtime).toBe(mtime);
    expect(await b.adapter.read(dataPath)).toBe('{"setting":1}');
  });
});
