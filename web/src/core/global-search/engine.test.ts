import type { App, TFile } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { SearchRun, TextStore } from './engine';

interface FirstPass {
  files: Array<[string, number]>;
  indexed: number;
  skipped: string[];
}

/** An app with just what a search run touches: the file list, the metadata cache and the server's two answers. */
function fakeApp(texts: Record<string, string>, firstPass: (terms: string[]) => FirstPass): App {
  const files = Object.entries(texts).map(([path, text]) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), stat: { mtime: 1, ctime: 1, size: text.length } } as unknown as TFile;
  });
  return {
    vault: {
      getFiles: () => files,
      cachedRead: async (file: TFile) => texts[file.path] as string,
    },
    metadataCache: { getFileCache: () => null },
    api: {
      searchTerms: async (terms: string[]) => firstPass(terms),
      readMany: async (paths: string[]) => Object.fromEntries(paths.map((path) => [path, { data: texts[path] as string, mtime: 1, size: (texts[path] as string).length }])),
    },
  } as unknown as App;
}

async function results(app: App, query: string): Promise<string[]> {
  const run = new SearchRun(app, new TextStore(app), { query, matchCase: false, sortOrder: 'alphabetical' }, () => undefined);
  await run.start();
  return run.entries.filter((entry) => entry.state === 'match' || (entry.state === 'pending' && entry.verdict === 'yes')).map((entry) => entry.file.path);
}

describe('a search run', () => {
  it('reads a note the server did not index instead of ruling it out', async () => {
    const texts = { 'Big.md': 'a zebra in a very large note', 'Large.md': 'a very large note with no animal', 'Small.md': 'a zebra', 'Other.md': 'nothing here' };
    // The server covers the small notes only and says so.
    const app = fakeApp(texts, (terms) => ({
      files: terms[0] === 'zebra' ? [['Small.md', 1]] : [],
      indexed: 2,
      skipped: ['Big.md', 'Large.md'],
    }));
    expect(await results(app, 'zebra')).toEqual(['Big.md', 'Small.md']);
    expect(await results(app, 'line:(zebra)')).toEqual(['Big.md', 'Small.md']);
    expect(await results(app, '-zebra')).toEqual(['Large.md', 'Other.md']);
  });
});
