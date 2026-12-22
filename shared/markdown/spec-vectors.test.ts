/**
 * The metadata vectors of design/compat/markdown.md section 7, read straight
 * from the spec: every `### V..` entry gives the note as a JSON string, the
 * expected `getFileCache()` result and the note's `resolvedLinks` /
 * `unresolvedLinks`. Nothing is copied by hand, so the spec and the parser
 * cannot drift apart unnoticed.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { LinkResolver, resolveNoteLinks } from './resolver.ts';

const spec = readFileSync(new URL('../../design/compat/markdown.md', import.meta.url), 'utf8');
const chapter = spec.slice(spec.indexOf('## 7. Test vectors: metadata cache'), spec.indexOf('### Additional cache observations'));

/** "Files the vectors link to"; every vector lives at the vault root next to them. */
const SUPPORT = ['Target Note.md', 'folder/Deep Note.md', 'pixel.png', 'doc.pdf', 'clip.wav', 'movie.mp4'];

interface Vector {
  title: string;
  fixture: string;
  input: string;
  expected: unknown;
  resolved: Record<string, number>;
  unresolved: Record<string, number>;
}

/** `[a, b, c, d, e, f]` stands for `{start: {line, col, offset}, end: {line, col, offset}}`. */
function expandPositions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandPositions);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if ((key === 'position' || key === 'frontmatterPosition') && Array.isArray(entry) && entry.length === 6) {
      const [line, col, offset, endLine, endCol, endOffset] = entry as number[];
      out[key] = { start: { line, col, offset }, end: { line: endLine, col: endCol, offset: endOffset } };
    } else {
      out[key] = expandPositions(entry);
    }
  }
  return out;
}

const vectors: Vector[] = chapter
  .split(/^### /m)
  .slice(1)
  .map((entry) => {
    const blocks = [...entry.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => match[1]!);
    const maps = /`resolvedLinks\[path\]` = `([^`]*)`, `unresolvedLinks\[path\]` = `([^`]*)`/.exec(entry);
    const fixture = /Fixture `([^`]+)`/.exec(entry);
    if (blocks.length !== 2 || maps === null || fixture === null) throw new Error('unexpected vector layout: ' + entry.slice(0, 60));
    return {
      title: entry.slice(0, entry.indexOf('\n')),
      fixture: fixture[1]!,
      input: JSON.parse(blocks[0]!) as string,
      expected: expandPositions(JSON.parse(blocks[1]!)),
      resolved: JSON.parse(maps[1]!) as Record<string, number>,
      unresolved: JSON.parse(maps[2]!) as Record<string, number>,
    };
  });

describe('markdown.md section 7, as written in the spec', () => {
  it('has the fifteen vectors V01-V15', () => {
    expect(vectors.map((vector) => vector.title.slice(0, 3))).toStrictEqual(
      Array.from({ length: 15 }, (_, index) => 'V' + String(index + 1).padStart(2, '0')),
    );
  });

  it.each(vectors)('$title', ({ fixture, input, expected, resolved, unresolved }) => {
    const cache = extractMetadata(input);
    // Field for field, absent keys included.
    expect(JSON.parse(JSON.stringify(cache))).toStrictEqual(expected);

    const path = fixture + '.md';
    const links = resolveNoteLinks(new LinkResolver([...SUPPORT, path]), cache, path);
    expect(links.resolved).toStrictEqual(resolved);
    expect(links.unresolved).toStrictEqual(unresolved);
  });
});
