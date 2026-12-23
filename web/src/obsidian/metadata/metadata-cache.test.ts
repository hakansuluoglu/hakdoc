import 'fake-indexeddb/auto';
import type * as O from 'obsidian';
import { describe, expect, it } from 'vitest';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { LinkResolver, resolveNoteLinks } from '@shared/markdown/resolver.ts';
import { MetadataCache } from './metadata-cache';
import { InlineParseBackend } from './parse-backend';
import { createFakeApp, settled, type FakeVault } from './testing';

function createCache(options: { readMany?: boolean; appId?: string } = {}) {
  const made = createFakeApp(options);
  const cache = new MetadataCache(made.app);
  cache.parseBackend = new InlineParseBackend();
  return { ...made, cache };
}

/** Records metadata-cache events, and vault events as plugins see them (listeners added after start-up). */
function record(cache: MetadataCache, vault: FakeVault): string[] {
  const log: string[] = [];
  cache.on('changed', (file, data, meta) => log.push(`changed ${file.path} ${cache.getFileCache(file) === meta ? 'same' : 'other'} ${data.length}`));
  cache.on('resolve', (file) => log.push(`resolve ${file.path}`));
  cache.on('resolved', () => log.push('resolved'));
  cache.on('deleted', (file, prev) => log.push(`deleted ${file.path} prev=${prev ? 'cache' : 'null'} readable=${cache.getFileCache(file) !== null}`));
  for (const name of ['create', 'modify', 'delete', 'rename']) {
    vault.on(name, (file: O.TAbstractFile) => {
      if (!('children' in file)) log.push(`vault:${name} ${file.path} cache=${cache.getCache(file.path) === null ? 'null' : 'set'}`);
    });
  }
  return log;
}

/** What a from-scratch computation says the link maps must be. */
function oracle(vault: FakeVault): { resolved: Record<string, Record<string, number>>; unresolved: Record<string, Record<string, number>> } {
  const resolver = new LinkResolver(vault.getFiles().map((file) => file.path));
  const resolved: Record<string, Record<string, number>> = {};
  const unresolved: Record<string, Record<string, number>> = {};
  for (const file of vault.getMarkdownFiles()) {
    const links = resolveNoteLinks(resolver, extractMetadata(vault.contents.get(file.path)!), file.path);
    resolved[file.path] = links.resolved;
    unresolved[file.path] = links.unresolved;
  }
  return { resolved, unresolved };
}

function expectGraphMatchesOracle(cache: MetadataCache, vault: FakeVault): void {
  const want = oracle(vault);
  expect(cache.resolvedLinks).toEqual(want.resolved);
  expect(cache.unresolvedLinks).toEqual(want.unresolved);
}

describe('before the first pass', () => {
  it('answers like an empty cache while plugins load', () => {
    const { cache } = createCache();
    expect(cache.resolvedLinks).toEqual({});
    expect(cache.unresolvedLinks).toEqual({});
    expect(cache.initialized).toBe(false);
    expect(cache.getCache('Nope.md')).toBeNull();
    expect(cache.getFirstLinkpathDest('Nope', '')).toBeNull();
    expect(cache.getTags()).toEqual({});
    expect(cache.isCacheClean()).toBe(false);
  });

  it('follows the tree from construction on but parses nothing until initialize()', async () => {
    const { cache, vault } = createCache();
    const log = record(cache, vault);
    const target = vault.add('Notes/Target.md', '# T');
    vault.add('Home.md', '[[Target]]');
    expect(cache.getFirstLinkpathDest('Target', 'Home.md')).toBe(target);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(vault.reads).toEqual([]);
    expect(cache.getFileCache(target)).toBeNull();
    expect(log.filter((line) => !line.startsWith('vault:'))).toEqual([]);
  });
});

describe('first pass', () => {
  it('indexes every note, resolves every link and fires resolved once before it resolves', async () => {
    const { cache, vault } = createCache();
    vault.add('Home.md', 'See [[Alpha]] and [[Missing]] and ![[pic.png]].');
    vault.add('Notes/Alpha.md', '---\ntags: [x]\n---\n# Alpha\n[[Home]]');
    vault.add('assets/pic.png', 'binary');
    const log = record(cache, vault);
    const progress: string[] = [];
    cache.on('index-progress', (state) => progress.push(state.phase));

    await cache.initialize();

    expect(cache.initialized).toBe(true);
    expect(cache.isCacheClean()).toBe(true);
    expect(cache.inProgressTaskCount).toBe(0);
    expect(log.filter((line) => line.startsWith('changed')).map((line) => line.split(' ')[1]).sort()).toEqual(['Home.md', 'Notes/Alpha.md']);
    expect(log.filter((line) => line.startsWith('resolve ')).sort()).toEqual(['resolve Home.md', 'resolve Notes/Alpha.md']);
    // Every `changed` comes before the first `resolve`, and `resolved` is last and fires once.
    expect(log.filter((line) => line === 'resolved')).toEqual(['resolved']);
    expect(log[log.length - 1]).toBe('resolved');
    expect(log.findIndex((line) => line.startsWith('resolve '))).toBeGreaterThan(log.map((line) => line.startsWith('changed')).lastIndexOf(true));
    expect(log.every((line) => !line.startsWith('changed') || line.includes(' same '))).toBe(true);

    expect(cache.resolvedLinks).toEqual({
      'Home.md': { 'Notes/Alpha.md': 1, 'assets/pic.png': 1 },
      'Notes/Alpha.md': { 'Home.md': 1 },
    });
    expect(cache.unresolvedLinks).toEqual({ 'Home.md': { Missing: 1 }, 'Notes/Alpha.md': {} });
    expect(cache.getCache('assets/pic.png')).toEqual({});
    expect(cache.getCache('Notes/Alpha.md')?.frontmatter).toEqual({ tags: ['x'] });
    expect(cache.getFileInfo('Home.md')).toMatchObject({ hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(cache.getFileInfo('assets/pic.png')).toMatchObject({ hash: '' });
    expect(progress[0]).toBe('cache');
    expect(progress).toContain('index');
    expect(progress).toContain('links');
    expect(progress[progress.length - 1]).toBe('done');
    expect(cache.indexProgress).toEqual({ phase: 'done', done: 2, total: 2, cached: 0 });
  });

  it('is the same promise when called twice and does not index twice', async () => {
    const { cache, vault } = createCache();
    vault.add('A.md', 'a');
    const first = cache.initialize();
    expect(cache.initialize()).toBe(first);
    await first;
    expect(vault.reads).toEqual(['A.md']);
  });

  it('reads through the batch route when the server offers it', async () => {
    const { cache, vault, batches } = createCache({ readMany: true });
    for (let i = 0; i < 150; i++) vault.add(`n/${i}.md`, `note ${i} [[${i + 1}]]`);
    await cache.initialize();
    expect(vault.reads).toEqual([]);
    expect(batches.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...batches.map((batch) => batch.length))).toBeLessThanOrEqual(64);
    expect(batches.flat().sort()).toEqual(vault.getMarkdownFiles().map((file) => file.path).sort());
    expect(Object.keys(cache.resolvedLinks)).toHaveLength(150);
    expectGraphMatchesOracle(cache, vault);
  });

  it('still ends when notes cannot be read, and picks them up later', async () => {
    const { cache, vault } = createCache();
    vault.add('Good.md', '[[Bad]]');
    const bad = vault.add('Bad.md', '# Bad');
    vault.failing.add('Bad.md');
    const warn = console.warn;
    console.warn = () => {};
    try {
      await cache.initialize();
    } finally {
      console.warn = warn;
    }
    expect(cache.initialized).toBe(true);
    expect(cache.getFileCache(bad)).toBeNull();
    expect(cache.resolvedLinks['Good.md']).toEqual({ 'Bad.md': 1 });
    // The file becomes readable and changes: indexed like any other.
    vault.failing.clear();
    vault.change('Bad.md', '# Bad\n[[Good]]');
    await settled(cache);
    expect(cache.resolvedLinks['Bad.md']).toEqual({ 'Good.md': 1 });
  });

  it('handles events that arrive while it runs', async () => {
    const { cache, vault } = createCache();
    for (let i = 0; i < 40; i++) vault.add(`${i}.md`, `[[${(i + 1) % 40}]] [[Late]]`);
    vault.readDelay = 2;
    const done = cache.initialize();
    await new Promise((resolve) => setTimeout(resolve, 1));
    vault.add('Late.md', '[[0]]');
    vault.change('3.md', 'changed [[Late]]');
    vault.remove('5.md');
    vault.move('7.md', 'moved/Seven.md');
    await done;
    await settled(cache);
    expectGraphMatchesOracle(cache, vault);
    expect(cache.getCache('5.md')).toBeNull();
    expect(cache.getCache('moved/Seven.md')).not.toBeNull();
  });
});

describe('event order after the first pass', () => {
  it('create: vault create (no cache yet) → changed → resolve → resolved', async () => {
    const { cache, vault } = createCache();
    await cache.initialize();
    const log = record(cache, vault);
    const file = vault.add('A.md', 'text [[B]]');
    expect(cache.getFileCache(file)).toBeNull();
    expect(cache.inProgressTaskCount).toBe(1);
    await settled(cache);
    expect(log).toEqual(['vault:create A.md cache=null', 'changed A.md same 10', 'resolve A.md', 'resolved']);
    expect(cache.inProgressTaskCount).toBe(0);
  });

  it('a created file resolves old links: resolve for the linking note, no changed for it', async () => {
    const { cache, vault } = createCache();
    vault.add('Home.md', '[[Later]] ![[later.png]]');
    await cache.initialize();
    expect(cache.unresolvedLinks['Home.md']).toEqual({ Later: 1, 'later.png': 1 });
    const log = record(cache, vault);

    vault.add('deep/Later.md', '');
    await settled(cache);
    expect(log.filter((line) => line.startsWith('changed')).map((line) => line.split(' ')[1])).toEqual(['deep/Later.md']);
    expect(log).toContain('resolve Home.md');
    expect(log[log.length - 1]).toBe('resolved');
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'deep/Later.md': 1 });
    expect(cache.unresolvedLinks['Home.md']).toEqual({ 'later.png': 1 });

    // An attachment is a link target too; it gets no events of its own.
    log.length = 0;
    vault.add('img/later.png', 'x');
    await settled(cache);
    expect(log).toEqual(['vault:create img/later.png cache=set', 'resolve Home.md', 'resolved']);
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'deep/Later.md': 1, 'img/later.png': 1 });
    expect(cache.unresolvedLinks['Home.md']).toEqual({});
  });

  it('a created file can take over a link that already resolved elsewhere', async () => {
    const { cache, vault } = createCache();
    vault.add('dup/a/Same.md', '');
    vault.add('Home.md', '[[Same]]');
    await cache.initialize();
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'dup/a/Same.md': 1 });
    vault.add('Same.md', '');
    await settled(cache);
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'Same.md': 1 });
    expectGraphMatchesOracle(cache, vault);
  });

  it('modify: cache still old in the vault handler, then changed → resolve → resolved, also for identical content', async () => {
    const { cache, vault } = createCache();
    const file = vault.add('A.md', '# One');
    await cache.initialize();
    const before = cache.getFileCache(file);
    const log = record(cache, vault);

    vault.change('A.md', '# Two\n[[A]]');
    expect(cache.getFileCache(file)).toBe(before);
    await settled(cache);
    expect(log).toEqual(['vault:modify A.md cache=set', 'changed A.md same 11', 'resolve A.md', 'resolved']);
    expect(cache.getFileCache(file)?.headings?.[0]?.heading).toBe('Two');

    log.length = 0;
    const current = cache.getFileCache(file);
    vault.change('A.md', '# Two\n[[A]]');
    await settled(cache);
    expect(log).toEqual(['vault:modify A.md cache=set', 'changed A.md same 11', 'resolve A.md', 'resolved']);
    expect(cache.getFileCache(file)).toBe(current);
  });

  it('a burst of modifies costs one read and one changed', async () => {
    const { cache, vault } = createCache();
    vault.add('A.md', 'v0');
    await cache.initialize();
    vault.reads.length = 0;
    const log = record(cache, vault);
    vault.change('A.md', 'v1');
    vault.change('A.md', 'v2');
    vault.change('A.md', 'v3 [[A]]');
    await settled(cache);
    expect(vault.reads).toEqual(['A.md']);
    expect(log.filter((line) => line.startsWith('changed'))).toEqual(['changed A.md same 8']);
  });

  it('a slow read that a newer modify overtook never lands', async () => {
    const { cache, vault } = createCache();
    const file = vault.add('A.md', 'v0');
    await cache.initialize();
    vault.readDelay = 40;
    vault.change('A.md', '# old');
    await new Promise((resolve) => setTimeout(resolve, 25));
    // The first read is in flight and will return the text of this moment; a second change follows.
    vault.readDelay = 0;
    vault.change('A.md', '# new');
    const seen: string[] = [];
    cache.on('changed', (_file, data) => seen.push(data));
    await settled(cache);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seen).toEqual(['# new']);
    expect(cache.getFileCache(file)?.headings?.[0]?.heading).toBe('new');
  });

  it('rename: the entry moves at once without changed; linking notes get resolve; then resolved', async () => {
    const { cache, vault } = createCache();
    const file = vault.add('Old.md', '# Old\n[[Home]]');
    vault.add('Home.md', '[[Old]] [[New]]');
    await cache.initialize();
    const meta = cache.getFileCache(file);
    const log = record(cache, vault);

    vault.move('Old.md', 'sub/New.md');
    // Synchronously after the vault event.
    expect(cache.getCache('Old.md')).toBeNull();
    expect(cache.getFileCache(file)).toBe(meta);
    expect(cache.resolvedLinks['Old.md']).toBeUndefined();
    expect(cache.resolvedLinks['sub/New.md']).toEqual({ 'Home.md': 1 });
    expect(cache.getFirstLinkpathDest('New', 'Home.md')).toBe(file);

    await settled(cache);
    expect(log.filter((line) => line.startsWith('changed'))).toEqual([]);
    expect(log[0]).toBe('vault:rename sub/New.md cache=set');
    expect(log.slice(1, -1).sort()).toEqual(['resolve Home.md', 'resolve sub/New.md']);
    expect(log[log.length - 1]).toBe('resolved');
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'sub/New.md': 1 });
    expect(cache.unresolvedLinks['Home.md']).toEqual({ Old: 1 });
    expectGraphMatchesOracle(cache, vault);
  });

  it('rename chains keep one entry and end on the last name', async () => {
    const { cache, vault } = createCache();
    const file = vault.add('A.md', '[[Home]]');
    vault.add('Home.md', '[[A]] [[B]] [[C]] [[D]]');
    await cache.initialize();
    const meta = cache.getFileCache(file);

    vault.move('A.md', 'B.md');
    vault.move('B.md', 'x/C.md');
    vault.move('x/C.md', 'D.md');
    expect(cache.getFileCache(file)).toBe(meta);
    await settled(cache);
    expect(cache.getCachedFiles().sort()).toEqual(['D.md', 'Home.md']);
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'D.md': 1 });
    expect(cache.unresolvedLinks['Home.md']).toEqual({ A: 1, B: 1, C: 1 });
    expectGraphMatchesOracle(cache, vault);
  });

  it('a rename right after a create still indexes the note under its new name', async () => {
    const { cache, vault } = createCache();
    await cache.initialize();
    const file = vault.add('Untitled.md', '# Fresh');
    vault.move('Untitled.md', 'Named.md');
    await settled(cache);
    expect(cache.getFileCache(file)?.headings?.[0]?.heading).toBe('Fresh');
    expect(cache.getCachedFiles()).toEqual(['Named.md']);
  });

  it('a folder rename moves every note in it, whatever events the vault sends', async () => {
    for (const options of [{}, { folderEventFirst: true }, { folderEventOnly: true }]) {
      const { cache, vault } = createCache();
      vault.add('proj/a/One.md', '[[Two]] [[../Top]]');
      vault.add('proj/Two.md', '[[One]]');
      vault.add('Top.md', '[[proj/a/One]] [[proj/Two]]');
      await cache.initialize();
      vault.move('proj', 'archive/proj', options);
      expect(cache.getCachedFiles().sort()).toEqual(['Top.md', 'archive/proj/Two.md', 'archive/proj/a/One.md']);
      await settled(cache);
      expectGraphMatchesOracle(cache, vault);
    }
  });

  it('delete: deleted first with the cache still readable, later vault listeners see null, then resolved', async () => {
    const { cache, vault } = createCache();
    vault.add('Gone.md', '# Gone');
    vault.add('Home.md', '[[Gone]]');
    await cache.initialize();
    const log = record(cache, vault);

    vault.remove('Gone.md');
    expect(cache.resolvedLinks['Gone.md']).toBeUndefined();
    expect(cache.unresolvedLinks['Gone.md']).toBeUndefined();
    await settled(cache);
    expect(log).toEqual([
      'deleted Gone.md prev=cache readable=true',
      'vault:delete Gone.md cache=null',
      'resolve Home.md',
      'resolved',
    ]);
    expect(cache.resolvedLinks['Home.md']).toEqual({});
    expect(cache.unresolvedLinks['Home.md']).toEqual({ Gone: 1 });
    expect(cache.getFirstLinkpathDest('Gone', 'Home.md')).toBeNull();
  });

  it('deleting a note before it was indexed reports no previous cache and drops the pending work', async () => {
    const { cache, vault } = createCache();
    await cache.initialize();
    const log = record(cache, vault);
    vault.add('Brief.md', 'x');
    vault.remove('Brief.md');
    await settled(cache);
    expect(log).toEqual(['vault:create Brief.md cache=null', 'deleted Brief.md prev=null readable=false', 'vault:delete Brief.md cache=null', 'resolved']);
    expect(cache.inProgressTaskCount).toBe(0);
    expect(vault.reads).toEqual([]);
  });

  it('non-Markdown files get a record and no events', async () => {
    const { cache, vault } = createCache();
    await cache.initialize();
    const log = record(cache, vault);
    vault.add('data.csv', 'a,b');
    vault.change('data.csv', 'a,b,c');
    vault.remove('data.csv');
    await settled(cache);
    expect(log.filter((line) => !line.startsWith('vault:'))).toEqual(['resolved']);
    expect(vault.reads).toEqual([]);
  });

  it('carries plugin-defined event names', async () => {
    const { cache } = createCache();
    const seen: unknown[][] = [];
    cache.on('dataview:metadata-change', (...args: unknown[]) => seen.push(args));
    cache.trigger('dataview:metadata-change', 'update', { path: 'A.md' });
    expect(seen).toEqual([['update', { path: 'A.md' }]]);
  });
});

describe('link graph against a from-scratch computation', () => {
  it('stays equal through random creates, modifies, renames and deletes', async () => {
    // Small deterministic generator: the test must fail the same way every time.
    let seed = 0x2f6e2b1;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed % n;
    };
    const folders = ['', 'a/', 'a/deep/', 'b/', 'Archive/'];
    const names = ['Same', 'same', 'Target', 'Note.v2', 'Readme', 'x y'];
    const attachments = ['pic.png', 'Same.pdf', 'data.csv'];
    const links = [
      '[[Same]]', '[[same]]', '[[Target]]', '[[a/Same]]', '[[/Same]]', '[[./Same]]', '[[../Same]]', '[[deep/Same]]',
      '[[Note.v2]]', '[[Readme#Top]]', '![[pic.png]]', '[[Same.pdf]]', '[x](b/Same.md)', '[y](x%20y.md)', '[[data]]',
      '[[data.csv]]', '[[Nope]]', '[[#Local]]', '[[er/Same]]',
    ];
    const body = (): string => {
      const parts: string[] = [];
      if (random(3) === 0) parts.push(`---\nrelated: "${links[random(10)]}"\n---`);
      for (let i = random(5); i > 0; i--) parts.push(links[random(links.length)]!);
      return parts.join('\n');
    };
    const anyPath = (): string =>
      folders[random(folders.length)]! + (random(4) === 0 ? attachments[random(attachments.length)]! : names[random(names.length)]! + '.md');

    const { cache, vault } = createCache();
    for (let i = 0; i < 12; i++) {
      const path = anyPath();
      if (!vault.fileMap[path]) vault.add(path, body());
    }
    await cache.initialize();
    expectGraphMatchesOracle(cache, vault);

    for (let round = 0; round < 60; round++) {
      for (let step = random(4) + 1; step > 0; step--) {
        const existing = vault.getFiles().map((file) => file.path);
        const pick = existing[random(existing.length)];
        switch (random(5)) {
          case 0:
          case 1: {
            const path = anyPath();
            if (!vault.fileMap[path]) vault.add(path, body());
            break;
          }
          case 2:
            if (pick?.endsWith('.md')) vault.change(pick, body());
            break;
          case 3: {
            const to = anyPath();
            if (pick && !vault.fileMap[to] && pick.endsWith('.md') === to.endsWith('.md')) vault.move(pick, to);
            break;
          }
          default:
            if (pick && existing.length > 4) vault.remove(pick);
        }
      }
      // Sometimes look in the middle of the work, most of the time once it settled.
      if (random(3) !== 0) {
        await settled(cache);
        expectGraphMatchesOracle(cache, vault);
        expect(cache.getCachedFiles().sort()).toEqual(vault.getFiles().map((file) => file.path).sort());
      }
    }
    await settled(cache);
    expectGraphMatchesOracle(cache, vault);

    // Backlinks agree with the forward map.
    for (const file of vault.getFiles()) {
      const backlinks = cache.getBacklinksForFile(file);
      const want = Object.keys(cache.resolvedLinks).filter((source) => cache.resolvedLinks[source]![file.path]);
      expect(backlinks.keys().sort()).toEqual(want.sort());
      for (const source of want) expect(backlinks.data.get(source)).toHaveLength(cache.resolvedLinks[source]![file.path]!);
    }
  });
});

describe('reading through the batch route', () => {
  it('reads singly what the batch answer leaves out, and tells a missing file from an unreadable one', async () => {
    const { cache, vault, fake } = createCache({ readMany: true });
    for (let i = 0; i < 6; i++) vault.add(`${i}.md`, `# Note ${i}`);
    const inner = fake.api!.readMany;
    // The server's route answers `null` for what it will not read (over its budget, not a file).
    fake.api!.readMany = async (paths) => {
      const out = await inner(paths);
      out['2.md'] = null;
      delete out['4.md'];
      return out;
    };
    await cache.initialize();
    expect(vault.reads.sort()).toEqual(['2.md', '4.md']);
    expect(cache.getCachedFiles().sort()).toEqual(['0.md', '1.md', '2.md', '3.md', '4.md', '5.md']);
    expect(cache.getCache('2.md')?.headings?.[0]?.heading).toBe('Note 2');
  });

  it('gives the parser the same text as a single read: no byte-order mark', async () => {
    const { cache, vault, fake } = createCache({ readMany: true });
    for (let i = 0; i < 5; i++) vault.add(`${i}.md`, `---\nk: ${i}\n---\n# H`);
    const inner = fake.api!.readMany;
    fake.api!.readMany = async (paths) => {
      const out = await inner(paths);
      for (const path of Object.keys(out)) if (out[path]) out[path]!.data = '﻿' + out[path]!.data;
      return out;
    };
    const seen: string[] = [];
    cache.on('changed', (_file, data) => seen.push(data));
    await cache.initialize();
    expect(seen.every((text) => text.startsWith('---'))).toBe(true);
    expect(cache.getCache('3.md')?.frontmatter).toEqual({ k: 3 });
    expect(cache.getCache('3.md')?.frontmatterPosition?.start.offset).toBe(0);
    // Re-indexed through the single-file path later: the same record, hence the same positions.
    const before = cache.getCache('3.md');
    vault.change('3.md', '---\nk: 3\n---\n# H');
    await settled(cache);
    expect(cache.getCache('3.md')).toBe(before);
  });
});
