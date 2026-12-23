import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { MetadataCache } from './metadata-cache';
import { InlineParseBackend } from './parse-backend';
import { createFakeApp, settled } from './testing';

async function vaultWith(files: Record<string, string>) {
  const made = createFakeApp();
  const cache = new MetadataCache(made.app);
  cache.parseBackend = new InlineParseBackend();
  for (const [path, text] of Object.entries(files)) made.vault.add(path, text);
  await cache.initialize();
  return { ...made, cache };
}

describe('link resolution through the cache', () => {
  it('returns the vault file objects, ranked as the resolver ranks them', async () => {
    const { cache, vault } = await vaultWith({
      'Home.md': '',
      'dup/a/Same.md': '',
      'dup/a/deep/Same.md': '',
      'dup/b/Same.md': '',
      'assets/pic.png': '',
    });
    const at = (path: string) => vault.getAbstractFileByPath(path);
    expect(cache.getFirstLinkpathDest('Same', 'dup/b/src.md')).toBe(at('dup/b/Same.md'));
    expect(cache.getLinkpathDest('Same', 'Home.md').map((file) => file.path)).toEqual(['dup/a/Same.md', 'dup/b/Same.md', 'dup/a/deep/Same.md']);
    expect(cache.getFirstLinkpathDest('pic.png', 'Home.md')).toBe(at('assets/pic.png'));
    expect(cache.getFirstLinkpathDest('pic', 'Home.md')).toBeNull();
    expect(cache.getFirstLinkpathDest('', 'Home.md')).toBe(at('Home.md'));
    expect(cache.getFirstLinkpathDest('', 'Nope.md')).toBeNull();
    expect(cache.getFirstLinkpathDest('dup', 'Home.md')).toBeNull();
  });

  it('fileToLinktext follows the link format setting', async () => {
    const { cache, vault } = await vaultWith({ 'Home.md': '', 'Notes/Alpha.md': '', 'A/Target.md': '', 'B/Target.md': '', 'assets/pic.png': '', 'Notes/Deep/Leaf.md': '' });
    const file = (path: string) => vault.getFiles().find((candidate) => candidate.path === path)!;
    expect(cache.fileToLinktext(file('Notes/Alpha.md'), 'Home.md')).toBe('Alpha');
    expect(cache.fileToLinktext(file('Notes/Alpha.md'), 'Home.md', false)).toBe('Alpha.md');
    expect(cache.fileToLinktext(file('A/Target.md'), 'A/Source.md')).toBe('A/Target');
    expect(cache.fileToLinktext(file('assets/pic.png'), 'Home.md')).toBe('pic.png');
    vault.config.newLinkFormat = 'relative';
    expect(cache.fileToLinktext(file('Notes/Alpha.md'), 'Notes/Deep/Leaf.md')).toBe('../Alpha');
    vault.config.newLinkFormat = 'absolute';
    expect(cache.fileToLinktext(file('Notes/Alpha.md'), 'Notes/Deep/Leaf.md')).toBe('Notes/Alpha');
  });

  it('getBacklinksForFile lists, per linking note, the references that point at the file', async () => {
    const { cache, vault } = await vaultWith({
      'Target.md': '# T',
      'One.md': '---\nrel: "[[Target]]"\n---\n[[Target]] and [[Target#T|alias]] and ![[Target]] and [[Other]]',
      'Two.md': '[x](Target.md)',
      'Three.md': '[[Other]]',
      'Other.md': '',
    });
    const target = vault.getFiles().find((file) => file.path === 'Target.md')!;
    const backlinks = cache.getBacklinksForFile(target);
    expect(backlinks.data).toBeInstanceOf(Map);
    expect([...backlinks.data.keys()].sort()).toEqual(['One.md', 'Two.md']);
    expect(backlinks.data.get('One.md')!.map((ref) => ref.original).sort()).toEqual(['![[Target]]', '[[Target#T|alias]]', '[[Target]]', '[[Target]]']);
    expect(backlinks.count()).toBe(5);
    // The way Copilot walks it.
    const sources: string[] = [];
    for (const [source] of backlinks.data) sources.push(source);
    expect(sources.sort()).toEqual(['One.md', 'Two.md']);
    expect(cache.getBacklinksForFile(vault.getFiles().find((file) => file.path === 'Three.md')!).data.size).toBe(0);
  });
});

describe('vault-wide views', () => {
  it('getTags counts inline and frontmatter tags, parents of nested tags included', async () => {
    const { cache, vault } = await vaultWith({
      'A.md': '---\ntags: [project, area/health]\n---\n#project #Area/health/sleep',
      'B.md': '#PROJECT text #area/work',
    });
    expect(cache.getTags()).toEqual({ '#project': 3, '#area/health': 2, '#area': 3, '#Area/health/sleep': 1, '#area/work': 1 });
    expect(cache.getFrontmatterTags()).toEqual({ '#project': 1, '#area/health': 1, '#area': 1 });
    vault.change('B.md', 'no tags');
    await settled(cache);
    expect(cache.getTags()['#project']).toBe(2);
    expect(cache.getTags()['#area/work']).toBeUndefined();
  });

  it('getLinkSuggestions offers files, aliases and missing targets', async () => {
    const { cache } = await vaultWith({
      'Home.md': '---\naliases: [Start, Front page]\n---\n[[Missing]] [[Missing#x]] [[Also missing|x]]',
      'pic.png': '',
    });
    const suggestions = cache.getLinkSuggestions().map((entry) => `${entry.file ? entry.file.path : 'null'}|${entry.path}|${entry.alias ?? ''}`);
    expect(suggestions.sort()).toEqual(['Home.md|Home.md|', 'Home.md|Home.md|Front page', 'Home.md|Home.md|Start', 'null|Also missing|', 'null|Missing|', 'pic.png|pic.png|'].sort());
  });

  it('property views: values per key and what each property looks like', async () => {
    const { cache, vault } = await vaultWith({
      'A.md': '---\nstatus: open\nDue: 2026-01-02\ncount: 3\ndone: true\nlist: [a, b]\nmeta: {x: 1}\nempty:\n---\n',
      'B.md': '---\nStatus: closed\ndue: 2026-02-03\ncount: many\nlist: [b, c]\nwhen: 2026-01-02T10:00:00\n---\n',
      'C.md': '---\nstatus: open\nempty: later\n---\n',
    });
    expect(cache.getFrontmatterPropertyValuesForKey('status')).toEqual(['open', 'closed']);
    expect(cache.getFrontmatterPropertyValuesForKey('LIST')).toEqual(['a', 'b', 'c']);
    expect(cache.getFrontmatterPropertyValuesForKey('count')).toEqual(['many']);
    expect(cache.getFrontmatterPropertyValuesForKey('nope')).toEqual([]);
    expect(cache.getAllPropertyInfos()).toEqual({
      status: { name: 'status', widget: 'text', occurrences: 3 },
      due: { name: 'Due', widget: 'date', occurrences: 2 },
      // A number in one note and text in another: text.
      count: { name: 'count', widget: 'text', occurrences: 2 },
      done: { name: 'done', widget: 'checkbox', occurrences: 1 },
      list: { name: 'list', widget: 'multitext', occurrences: 2 },
      meta: { name: 'meta', widget: 'unknown', occurrences: 1 },
      // An empty value says nothing; the other note decides.
      empty: { name: 'empty', widget: 'text', occurrences: 2 },
      // Observed: a date-time string is not inferred as `datetime`.
      when: { name: 'when', widget: 'text', occurrences: 1 },
    });
    vault.remove('B.md');
    await settled(cache);
    expect(cache.getAllPropertyInfos().count).toEqual({ name: 'count', widget: 'number', occurrences: 1 });
    expect(cache.getAllPropertyInfos().when).toBeUndefined();
  });

  it('isUserIgnored: prefixes and /regular expressions/, both case-insensitive, following the setting', async () => {
    const { cache, vault } = await vaultWith({});
    expect(cache.isUserIgnored('Templates/T1.md')).toBe(false);
    vault.config.userIgnoreFilters = ['Templates/', '  /\\.excalidraw\\.md$/ ', '', '/(/', '/'];
    expect(cache.isUserIgnored('Templates/T1.md')).toBe(true);
    expect(cache.isUserIgnored('templates/t1.md')).toBe(true);
    expect(cache.isUserIgnored('Notes/Templates/x.md')).toBe(false);
    expect(cache.isUserIgnored('Draw/Sketch.EXCALIDRAW.md')).toBe(true);
    expect(cache.isUserIgnored('Draw/Sketch.md')).toBe(false);
    // `/` alone is a prefix nothing starts with (paths have no leading slash).
    expect(cache.isUserIgnored('Home.md')).toBe(false);
    vault.config.userIgnoreFilters = null;
    expect(cache.isUserIgnored('Templates/T1.md')).toBe(false);
  });

  it('ignored files still resolve and are still indexed', async () => {
    const { cache, vault } = await vaultWith({ 'Templates/T1.md': '[[Home]]', 'Home.md': '[[T1]]' });
    vault.config.userIgnoreFilters = ['Templates/'];
    expect(cache.resolvedLinks['Home.md']).toEqual({ 'Templates/T1.md': 1 });
    expect(cache.getCache('Templates/T1.md')?.links).toHaveLength(1);
  });

  it('onCleanCache runs at once when clean, otherwise after the next resolved', async () => {
    const { cache, vault } = await vaultWith({ 'A.md': '' });
    const order: string[] = [];
    cache.onCleanCache(() => order.push('immediate'));
    expect(order).toEqual(['immediate']);
    cache.on('resolved', () => order.push('resolved'));
    vault.change('A.md', '[[A]]');
    expect(cache.isCacheClean()).toBe(false);
    cache.onCleanCache(() => order.push('clean'));
    expect(order).toEqual(['immediate']);
    await settled(cache);
    expect(order).toEqual(['immediate', 'resolved', 'clean']);
  });

  it('survives paths that are also object members', async () => {
    const { cache } = await vaultWith({ 'constructor.md': '[[__proto__]] [[toString]]', '__proto__.md': '# p', 'toString': 'x' });
    expect(cache.getCache('constructor.md')?.links).toHaveLength(2);
    expect(cache.resolvedLinks['constructor.md']).toEqual({ '__proto__.md': 1 });
    expect(cache.unresolvedLinks['constructor.md']).toEqual({ toString: 1 });
    expect(cache.getCache('hasOwnProperty')).toBeNull();
    expect(cache.getFileInfo('valueOf')).toBeUndefined();
    expect(cache.getCache('toString')).toEqual({});
  });
});

describe('seam types', () => {
  it('the classes fit the constructor types App is given', async () => {
    const { MetadataTypeManager } = await import('./metadata-type-manager');
    const cacheCtor: import('../internal').MetadataCacheConstructor = MetadataCache;
    const typesCtor: import('../internal').MetadataTypeManagerConstructor = MetadataTypeManager;
    expect(cacheCtor).toBe(MetadataCache);
    expect(typesCtor).toBe(MetadataTypeManager);
  });
});
