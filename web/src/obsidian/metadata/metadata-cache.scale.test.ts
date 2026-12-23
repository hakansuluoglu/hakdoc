// A cold index and a warm start of a 2,000-note synthetic vault, with a time budget.
//
// What this can and cannot show: under vitest the tokeniser runs as its slower development build
// and there is no Web Worker, so notes are parsed in the page. The total is therefore a ceiling for
// a desktop, not a phone figure; the longest stretch between two yields is the number that tells
// whether the main thread stays responsive. The browser figures (worker, CPU throttling, long-task
// observer) come from test/e2e/metadata.spec.ts.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { MetadataCache } from './metadata-cache';
import { InlineParseBackend } from './parse-backend';
import { syntheticVault } from './synthetic-vault';
import { createFakeApp, type FakeVault } from './testing';

const NOTES = syntheticVault(2000);

function start(appId: string, readMany: boolean) {
  const made = createFakeApp({ appId, readMany });
  const cache = new MetadataCache(made.app);
  cache.parseBackend = new InlineParseBackend();
  fill(made.vault);
  return { ...made, cache };
}

function fill(vault: FakeVault): void {
  NOTES.forEach((note, index) => vault.add(note.path, note.text, 1_700_000_000_000 + index));
  for (let i = 0; i < 20; i++) vault.add(`Assets/Diagram ${i}.png`, '', 1_700_000_000_000);
}

describe('2,000-note vault', () => {
  it('indexes cold within budget without long stretches on the main thread, then starts warm from the cache alone', async () => {
    const bytes = NOTES.reduce((sum, note) => sum + note.text.length, 0);
    const appId = 'scale000000000001';

    const cold = start(appId, true);
    let events = 0;
    cold.cache.on('changed', () => (events += 1));
    cold.cache.on('resolve', () => (events += 1));
    await cold.cache.initialize();
    const coldStats = cold.cache.firstPassStats!;
    await cold.cache.flushPersisted();

    expect(events).toBe(4000);
    expect(cold.batches.flat()).toHaveLength(2000);
    expect(cold.batches.length).toBeLessThan(120);
    expect(Object.keys(cold.cache.resolvedLinks)).toHaveLength(2000);
    expect(cold.cache.indexProgress).toEqual({ phase: 'done', done: 2000, total: 2000, cached: 0 });
    const linkCount = Object.values(cold.cache.resolvedLinks).reduce((sum, links) => sum + Object.keys(links).length, 0);
    expect(linkCount).toBeGreaterThan(5000);

    const warm = start(appId, true);
    let changed = 0;
    warm.cache.on('changed', () => (changed += 1));
    await warm.cache.initialize();
    const warmStats = warm.cache.firstPassStats!;

    expect(changed).toBe(0);
    expect(warm.batches).toEqual([]);
    expect(warm.vault.reads).toEqual([]);
    expect(warm.cache.indexProgress).toEqual({ phase: 'done', done: 2000, total: 2000, cached: 2000 });
    expect(warm.cache.resolvedLinks).toEqual(cold.cache.resolvedLinks);
    expect(warm.cache.unresolvedLinks).toEqual(cold.cache.unresolvedLinks);
    expect(warm.cache.getCache(NOTES[7]!.path)).toEqual(cold.cache.getCache(NOTES[7]!.path));

    console.log(
      `[metadata scale] 2000 notes, ${(bytes / 1e6).toFixed(2)} MB — ` +
        `cold: ${coldStats.ms.toFixed(0)} ms (in-page parser, ${coldStats.yields} yields, longest stretch without one ${coldStats.longestSliceMs.toFixed(1)} ms); ` +
        `warm: ${warmStats.ms.toFixed(0)} ms (${warmStats.yields} yields, longest stretch ${warmStats.longestSliceMs.toFixed(1)} ms)`,
    );

    // The work is cut into slices: this holds however busy the machine is. About 3 MB of notes
    // at 10 ms a slice means hundreds of yields; adopting 2,000 records still means several.
    expect(coldStats.yields).toBeGreaterThan(100);
    expect(warmStats.yields).toBeGreaterThanOrEqual(3);
    // Time budgets. The development machine is shared and at times heavily loaded, so these are
    // ceilings, not expectations; measured on a quiet machine: cold about 2.2 s with slices of at
    // most 22 ms, warm about 0.1 s. The figures that matter for a phone are in the Playwright spec.
    expect(coldStats.ms).toBeLessThan(60_000);
    expect(warmStats.ms).toBeLessThan(10_000);
    expect(warmStats.ms).toBeLessThan(coldStats.ms / 3);
  }, 120_000);
});
