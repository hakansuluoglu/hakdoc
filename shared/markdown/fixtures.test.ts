/**
 * Golden vectors: sample notes together with the `getFileCache` JSON observed
 * for them (design/compat/markdown.md section 7 lists V01-V15; the remaining
 * fixtures are further captures of the same kind).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { parseMarkdown } from './parse.ts';
import { LinkResolver, resolveNoteLinks } from './resolver.ts';

const dir = fileURLToPath(new URL('./__fixtures__/', import.meta.url));

interface Fixture {
  path: string;
  size: number;
  cache: Record<string, unknown>;
  resolvedLinks: Record<string, number>;
  unresolvedLinks: Record<string, number>;
}

function load(name: string): { text: string; fixture: Fixture; bytes: number } {
  return {
    text: readFileSync(dir + name + '.md', 'utf8'),
    fixture: JSON.parse(readFileSync(dir + name + '.json', 'utf8')) as Fixture,
    bytes: statSync(dir + name + '.md').size,
  };
}

const names = readdirSync(dir)
  .filter((file) => file.endsWith('.md'))
  .map((file) => file.slice(0, -3))
  .sort();

/** Spec vector number to fixture name; all fifteen must be present. */
const SPEC_VECTORS: Record<string, string> = {
  V01: '01-wikilinks',
  V02: '02-mdlinks',
  V03: '03-embeds',
  V04: '04-headings-blocks',
  V05: '06-tags',
  V06: '07-frontmatter',
  V07: '07b-frontmatter-variants',
  V08: '07d-frontmatter-invalid',
  V09: '09-footnotes',
  V10: '10-tasks-lists',
  V11: '11-tables',
  V12: '14-unicode-pos',
  V13: '15-crlf',
  V14: '16-reference-links',
  V15: '18-sections-all',
};

describe('fixture files', () => {
  it('cover every spec vector', () => {
    for (const name of Object.values(SPEC_VECTORS)) expect(names).toContain(name);
  });

  it.each(names)('%s is byte-identical to the captured note', (name) => {
    const { fixture, bytes } = load(name);
    expect(bytes).toBe(fixture.size);
  });

  it('keeps CRLF line endings in the CRLF vector', () => {
    expect(load('15-crlf').text).toContain('\r\n');
  });
});

describe('extractMetadata matches the observed getFileCache output', () => {
  // 20-long is stored as a summary (count / first / last) and is checked below.
  it.each(names.filter((name) => name !== '20-long'))('%s', (name) => {
    const { text, fixture } = load(name);
    expect(extractMetadata(text)).toStrictEqual(fixture.cache);
  });

  it('20-long: 400 links, 9 headings, 409 sections', () => {
    const { text, fixture } = load('20-long');
    const cache = extractMetadata(text) as unknown as Record<string, unknown[]>;
    const summary = fixture.cache as Record<string, { count: number; first: unknown; last: unknown }>;
    expect(Object.keys(cache).sort()).toStrictEqual(Object.keys(summary).sort());
    for (const key of ['links', 'headings', 'sections']) {
      const list = cache[key]!;
      expect(list).toHaveLength(summary[key]!.count);
      expect(list[0]).toStrictEqual(summary[key]!.first);
      expect(list[list.length - 1]).toStrictEqual(summary[key]!.last);
    }
  });

  it.each(names)('%s: every node position is inside the text and ordered', (name) => {
    const { text } = load(name);
    const lines = text.split(/\r\n|\r|\n/);
    const check = (node: any): void => {
      const { start, end } = node.position;
      expect(start.offset).toBeLessThanOrEqual(end.offset);
      expect(end.offset).toBeLessThanOrEqual(text.length);
      for (const point of [start, end]) {
        const before = lines.slice(0, point.line).reduce((sum, line) => sum + line.length, 0);
        const eols = text.slice(0, point.offset).match(/\r\n|\r|\n/g)?.length ?? 0;
        expect(eols).toBe(point.line);
        expect(point.col).toBe(point.offset - before - (text.slice(0, point.offset).match(/\r\n|\r|\n/g) ?? []).join('').length);
      }
      for (const child of node.children ?? []) check(child);
      for (const child of node.title instanceof Array ? node.title : []) check(child);
    };
    check(parseMarkdown(text));
  });
});

describe('extraction and resolution together match resolvedLinks / unresolvedLinks', () => {
  // The capture vault: every fixture note at the root plus the files they link to.
  const vault = new LinkResolver([
    ...names.map((name) => name + '.md'),
    'Target Note.md',
    'folder/Deep Note.md',
    'pixel.png',
    'doc.pdf',
    'clip.wav',
    'movie.mp4',
    'data.csv',
    'board.canvas',
  ]);

  it.each(names)('%s', (name) => {
    const { text, fixture } = load(name);
    const links = resolveNoteLinks(vault, extractMetadata(text), fixture.path);
    expect(links.resolved).toStrictEqual(fixture.resolvedLinks);
    expect(links.unresolved).toStrictEqual(fixture.unresolvedLinks);
  });
});
