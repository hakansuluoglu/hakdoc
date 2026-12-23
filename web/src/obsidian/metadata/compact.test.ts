import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { compactMetadata, expandMetadata } from './compact';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../shared/markdown/__fixtures__') + '/';

describe('stored form of metadata', () => {
  it('writes positions as six numbers and nothing else differently', () => {
    const meta = extractMetadata('---\nposition: top\npos: [1, 2]\n---\n# H ^id\n\n- [ ] a [[L]] #t\n\ntext ^blk\n');
    const compact = compactMetadata(meta);
    const flat = (position: { start: { line: number; col: number; offset: number }; end: { line: number; col: number; offset: number } }): number[] => [
      position.start.line, position.start.col, position.start.offset, position.end.line, position.end.col, position.end.offset,
    ];
    expect(compact.frontmatterPos).toEqual(flat(meta.frontmatterPosition!));
    expect(compact.frontmatterPos![3]).toBe(3);
    expect(compact.frontmatterPosition).toBeUndefined();
    expect((compact.headings as Array<Record<string, unknown>>)[0]).toEqual({ pos: flat(meta.headings![0]!.position), heading: 'H ^id', level: 1 });
    expect((compact.blocks as Record<string, Record<string, unknown>>).blk).toEqual({ pos: flat(meta.blocks!.blk!.position), id: 'blk' });
    expect(Object.keys((compact.listItems as Array<Record<string, unknown>>)[0]!)).toEqual(Object.keys(meta.listItems![0]!).map((key) => (key === 'position' ? 'pos' : key)));
    // User data is never rewritten, whatever its keys are called.
    expect(compact.frontmatter).toEqual({ position: 'top', pos: [1, 2] });
    expect(JSON.stringify(compact)).not.toContain('"position":{');
  });

  it('round-trips every observed vector, key order included', () => {
    const names = readdirSync(fixtures).filter((name) => name.endsWith('.md'));
    expect(names.length).toBeGreaterThan(15);
    for (const name of names) {
      const meta = extractMetadata(readFileSync(fixtures + name, 'utf8'));
      const back = expandMetadata(JSON.parse(JSON.stringify(compactMetadata(meta))));
      expect(back, name).toEqual(meta);
      expect(JSON.stringify(back), name).toBe(JSON.stringify(meta));
    }
  });

  it('keeps an empty note empty', () => {
    expect(expandMetadata(compactMetadata(extractMetadata('')))).toEqual({ v: 1 });
  });
});
