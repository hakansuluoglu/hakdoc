/**
 * Robustness of the parser on input nobody wrote a vector for: position
 * invariants over real notes (LF, CRLF and CR), nesting far beyond anything
 * sensible, and input shapes that used to take quadratic time.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractMetadata, metadataFromTree } from './metadata.ts';
import type { NoteMetadata } from './metadata.ts';
import { parseMarkdown } from './parse.ts';
import type { Loc, Pos } from './types.ts';

function markdownFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = dir + '/' + name;
    if (statSync(path).isDirectory()) markdownFiles(path, out);
    else if (name.endsWith('.md')) out.push(path);
  }
  return out;
}

const root = fileURLToPath(new URL('../../', import.meta.url));
// The captured vectors, the repository's own sample vault, and the two specifications this
// code implements (the largest Markdown files at hand, full of tables, code and nested lists).
const notes = [
  ...['shared/markdown/__fixtures__', 'test/fixtures/vault'].flatMap((dir) => markdownFiles(root + dir)),
  root + 'design/compat/markdown.md',
  root + 'design/compat/vault-format.md',
];

/** Line starts computed independently of the parser: LF, CRLF and a lone CR each end a line. */
function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '\n') starts.push(index + 1);
    else if (char === '\r') {
      if (text[index + 1] === '\n') index++;
      starts.push(index + 1);
    }
  }
  return starts;
}

interface AnyNode {
  type: string;
  position: Pos;
  children?: AnyNode[];
  /** Inline nodes on a callout; a plain string on links and definitions. */
  title?: AnyNode[] | string | null;
}

/** Everything that must hold for any text, whatever it contains: the problems found, and the metadata. */
function inspect(text: string): { problems: string[]; cache: NoteMetadata } {
  const problems: string[] = [];
  const starts = lineStartsOf(text);

  const checkLoc = (loc: Loc, what: string): void => {
    if (!Number.isInteger(loc.line) || loc.line < 0 || loc.line >= starts.length) {
      problems.push(`${what}: line ${loc.line} does not exist`);
    } else if (starts[loc.line]! + loc.col !== loc.offset) {
      problems.push(`${what}: line ${loc.line} col ${loc.col} is not offset ${loc.offset}`);
    } else if (loc.offset > text.length || (loc.line + 1 < starts.length && loc.offset >= starts[loc.line + 1]!)) {
      problems.push(`${what}: col ${loc.col} lies beyond line ${loc.line}`);
    }
  };

  const parsed = parseMarkdown(text);
  const tree = parsed as unknown as AnyNode;
  const stack: Array<{ node: AnyNode; parent: AnyNode | null }> = [{ node: tree, parent: null }];
  while (stack.length > 0) {
    const { node, parent } = stack.pop()!;
    const { start, end } = node.position;
    checkLoc(start, node.type + ' start');
    checkLoc(end, node.type + ' end');
    if (end.offset < start.offset) problems.push(`${node.type}: ends before it starts`);
    if (parent !== null && parent.type !== 'root') {
      if (start.offset < parent.position.start.offset || end.offset > parent.position.end.offset) {
        problems.push(`${node.type} at ${start.offset}-${end.offset} lies outside its ${parent.type}`);
      }
    }
    const title = Array.isArray(node.title) ? node.title : [];
    for (const child of [...title, ...(node.children ?? [])]) stack.push({ node: child, parent: node });
  }

  const cache = metadataFromTree(parsed, text);
  let last = 0;
  for (const section of cache.sections ?? []) {
    if (section.type === 'text' || section.type === 'element') continue;
    const { start, end } = section.position;
    if (start.offset < last) problems.push(`section ${section.type} at ${start.offset} overlaps the one before`);
    if (end.offset <= start.offset) problems.push(`section ${section.type} at ${start.offset} is empty`);
    // A block's end excludes its trailing newline, and no block starts on one.
    if (/[\r\n]/.test(text.charAt(end.offset - 1))) problems.push(`section ${section.type} ends on a line ending`);
    if (/[\r\n]/.test(text.charAt(start.offset))) problems.push(`section ${section.type} starts on a line ending`);
    last = end.offset;
  }
  for (const ref of [...(cache.links ?? []), ...(cache.embeds ?? [])]) {
    const source = text.slice(ref.position.start.offset, ref.position.end.offset);
    if (source !== ref.original) problems.push(`original ${JSON.stringify(ref.original)} is ${JSON.stringify(source)} in the text`);
  }
  for (const tag of cache.tags ?? []) {
    if (text.slice(tag.position.start.offset, tag.position.end.offset) !== tag.tag) problems.push(`tag ${tag.tag} is not at its position`);
  }
  const lines = new Set((cache.listItems ?? []).map((item) => item.position.start.line));
  for (const item of cache.listItems ?? []) {
    // A non-negative parent is the line of the parent item; it lies above and holds an item.
    if (item.parent >= 0 && (!lines.has(item.parent) || item.parent >= item.position.start.line)) {
      problems.push(`list item on line ${item.position.start.line} has parent ${item.parent}`);
    }
  }
  return { problems, cache };
}

/** The metadata without offsets and with line endings in strings normalised: what must not depend on LF or CRLF. */
function shape(cache: NoteMetadata): string {
  return JSON.stringify(cache, (key, value: unknown) => (key === 'offset' ? undefined : value)).replace(/\\r\\n|\\r/g, '\\n');
}

function locs(cache: NoteMetadata): Loc[] {
  const out: Loc[] = [];
  JSON.stringify(cache, (_key, value: unknown) => {
    if (value !== null && typeof value === 'object' && 'offset' in value && 'col' in value) out.push(value as Loc);
    return value;
  });
  return out;
}

describe('positions on real notes', () => {
  it('finds the sample notes', () => {
    expect(notes.length).toBeGreaterThan(30);
  });

  it.each(notes.map((path) => [path.slice(root.length), path]))('%s: LF, CRLF and CR', (_name, path) => {
    const text = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
    const lf = inspect(text);
    const crlf = inspect(text.replace(/\n/g, '\r\n'));
    const cr = inspect(text.replace(/\n/g, '\r'));
    expect(lf.problems).toStrictEqual([]);
    expect(crlf.problems).toStrictEqual([]);
    expect(cr.problems).toStrictEqual([]);

    // Line endings change offsets only: same entries, same lines and columns ...
    expect(shape(crlf.cache)).toBe(shape(lf.cache));
    expect(shape(cr.cache)).toBe(shape(lf.cache));
    // ... and every offset moves by one per line ending before it. (The two artefact
    // sections behind a footnote sit one line below the last text, hence `line - 1`.)
    const plain = locs(lf.cache);
    const shifted = locs(crlf.cache);
    expect(shifted.length).toBe(plain.length);
    const drift = plain.filter((loc, index) => {
      const moved = shifted[index]!.offset - loc.offset;
      return moved !== loc.line && moved !== loc.line - 1;
    });
    expect(drift).toStrictEqual([]);
  });
});

describe('deep nesting', () => {
  it('survives thousands of nested block quotes', () => {
    // 5000 levels overflowed the call stack while the tokeniser itself copes.
    const text = '>'.repeat(5000) + ' deep [[Target]] #tag ^id\n';
    const cache = extractMetadata(text);
    expect(cache.sections).toStrictEqual([
      { type: 'blockquote', position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 5025, offset: 5025 } }, id: 'id' },
    ]);
    expect(cache.links?.[0]?.position.start.offset).toBe(5006);
    expect(cache.tags?.[0]?.tag).toBe('#tag');

    let depth = 0;
    for (let node = parseMarkdown(text).children[0] as unknown as AnyNode; node.type === 'blockquote'; node = node.children![0]!) depth++;
    expect(depth).toBe(5000);
  });

  it('keeps callouts, tasks and list parents right below nested containers', () => {
    const text = '> [!note] Title\n> - [x] done\n>   - [ ] child\n>     > [!tip]\n>     > - deep ^d\n';
    const cache = extractMetadata(text);
    expect(cache.sections?.map((section) => section.type)).toStrictEqual(['callout']);
    expect(cache.listItems?.map((item) => [item.position.start.line, item.parent, item.task, item.id])).toStrictEqual([
      [1, -1, 'x', undefined],
      [2, 1, ' ', undefined],
      [4, 2, undefined, 'd'],
    ]);
    const callout = parseMarkdown(text).children[0] as unknown as { type: string; children: AnyNode[] };
    const inner = callout.children[0]!.children![0]!.children![1]!.children![0]!.children![1]!;
    expect(inner.type).toBe('callout');
  });
});

describe('input that must not take quadratic time', () => {
  /** Wall-clock time of one extraction, in ms. */
  function timeOf(text: string): number {
    const before = performance.now();
    extractMetadata(text);
    return performance.now() - before;
  }

  // Each budget is many times what the linear implementation needs and a
  // fraction of what the quadratic one took, so load on the machine does not
  // decide the outcome.
  it('a long run of name characters around an @', () => {
    const run = 'a'.repeat(40_000);
    expect(timeOf(`${run} @ ${run}@${run} ${'a.'.repeat(20_000)}@x`)).toBeLessThan(1500);
  }, 60_000);

  it('a line of highlight closers with nothing to close', () => {
    expect(timeOf('a== '.repeat(32_000))).toBeLessThan(2500);
  }, 60_000);

  it('long lines of inline footnote openers that never close', () => {
    const lines = ['^[a '.repeat(6000), '^[[x] y '.repeat(3000), '^[ ' + '^[a] '.repeat(4000)];
    expect(timeOf(lines.join('\n\n'))).toBeLessThan(4000);
  }, 60_000);

  it('a huge run of blank lines before the end of a note with a footnote', () => {
    const text = 'x^[note]' + '\n'.repeat(100_000) + 'y';
    const before = performance.now();
    const cache = extractMetadata(text);
    expect(performance.now() - before).toBeLessThan(4000);
    expect(cache.sections?.at(-1)).toStrictEqual({
      type: 'element',
      position: { start: { line: 100_001, col: 0, offset: 100_009 }, end: { line: 100_001, col: 0, offset: 100_009 } },
    });
  }, 60_000);
});

describe('bare e-mail addresses', () => {
  const MAIL = /[A-Za-z0-9._+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;

  /** What GFM's rule links in a plain run of text: not after a `/`, and the domain ends in a letter. */
  function expected(value: string): string[] {
    const out: string[] = [];
    for (const match of value.matchAll(MAIL)) {
      if (value.charAt(match.index - 1) !== '/' && /[A-Za-z]$/.test(match[0])) out.push(`${match.index}:${match[0]}`);
    }
    return out;
  }

  function linked(text: string): string[] {
    const paragraph = parseMarkdown(text).children[0] as unknown as { children: Array<AnyNode & { url?: string }> };
    return paragraph.children
      .filter((node) => node.type === 'link')
      .map((node) => `${node.position.start.offset}:${node.url!.replace(/^mailto:/, '')}`);
  }

  it.each([
    'x aa@ bb@cc.dd',
    'x a@b.co@d.ee and f@g.hi',
    'x http/a@b.co but b/ c@d.ee',
    'x a@b.c1 a@b.c1d a@b..c a@b.co. a@.b.co',
    'x first.last+tag@sub.example-site.org, next_one@a_b.cd!',
    'x @b.co a@ @ a@b',
  ])('%s', (text) => {
    expect(linked(text)).toStrictEqual(expected(text));
  });

  it('links exactly what the GFM pattern matches in random runs', () => {
    const alphabet = ['a', 'b', 'Z', '1', '.', '.', '@', '@', ' ', '/', '-', '+'];
    let seed = 20261223;
    const random = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
    const failures: string[] = [];
    for (let round = 0; round < 3000; round++) {
      let text = 'x ';
      const size = 1 + Math.floor(random() * 24);
      for (let index = 0; index < size; index++) text += alphabet[Math.floor(random() * alphabet.length)]!;
      // Trailing blanks are not part of the paragraph; `+` and `-` runs must not start a list.
      text = text.trimEnd();
      if (JSON.stringify(linked(text)) !== JSON.stringify(expected(text))) failures.push(text);
    }
    expect(failures.slice(0, 5)).toStrictEqual([]);
  });
});
