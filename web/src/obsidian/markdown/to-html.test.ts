// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '@shared/markdown/parse.ts';
import { serializeSections } from './to-html';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '__fixtures__');
const sources = path.resolve(here, '../../../../shared/markdown/__fixtures__');

interface Captured {
  lineStart: number;
  lineEnd: number;
  level: number;
  elClass: string;
  workerHtml: string;
}

const names = fs
  .readdirSync(fixtures)
  .filter((file) => file.endsWith('.sections.json'))
  .map((file) => file.replace('.sections.json', ''));

/**
 * Captured section strings that are knowingly not reproduced. Key: fixture name; value: indexes
 * into the captured body sections (header and footer left out).
 */
const KNOWN_DIFFERENCES: Record<string, number[]> = {
  // A dangling `==` pairing with a later `\==` (markdown.md §9, shared/markdown/README.md): not reproduced.
  '08-inline-formatting': [0],
};

function render(name: string): ReturnType<typeof serializeSections> {
  const source = fs.readFileSync(path.join(sources, `${name}.md`), 'utf8');
  return serializeSections(parseMarkdown(source), source, { lineBreaks: true, dataLine: true });
}

function captured(name: string): Captured[] {
  const all = JSON.parse(fs.readFileSync(path.join(fixtures, `${name}.sections.json`), 'utf8')) as Captured[];
  return all.filter((section) => section.level !== 0);
}

describe('section HTML strings match the captures', () => {
  it('finds the fixtures', () => {
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  for (const name of names) {
    it(name, () => {
      const want = captured(name);
      const got = render(name);
      expect(got.map((section) => [section.start.line, section.end.line, section.level])).toEqual(
        want.map((section) => [section.lineStart, section.lineEnd, section.level]),
      );
      const skip = new Set(KNOWN_DIFFERENCES[name] ?? []);
      got.forEach((section, index) => {
        if (skip.has(index)) return;
        expect(section.html, `section ${index}`).toBe(want[index]!.workerHtml);
      });
    });
  }
});

function html(source: string, options: Partial<Parameters<typeof serializeSections>[2]> = {}): string[] {
  return serializeSections(parseMarkdown(source), source, { lineBreaks: true, dataLine: true, ...options }).map(
    (section) => section.html,
  );
}

describe('serialiser details', () => {
  it('keeps a single newline as a newline under strict line breaks, but not a hard break', () => {
    expect(html('one\ntwo  \nthree', { lineBreaks: false })).toEqual(['<p>one\ntwo<br>\nthree</p>']);
  });

  it('omits data-line for MarkdownRenderer.render', () => {
    expect(html('- [x] a\n\n```js\nx\n```', { dataLine: false })).toEqual([
      '<ul class="contains-task-list">\n<li class="task-list-item is-checked" data-task="x"><input class="task-list-item-checkbox" type="checkbox" checked>a</li>\n</ul>',
      '<pre><code class="language-js">x\n</code></pre>',
    ]);
  });

  it('lower-cases the code language and ignores the rest of the info string', () => {
    expect(html('```JavaScript {1,2}\nx\n```')).toEqual(['<pre><code class="language-javascript" data-line="0">x\n</code></pre>']);
  });

  it('wraps loose list items in paragraphs with the checkbox inside', () => {
    expect(html('- [ ] a\n\n- b')).toEqual([
      '<ul class="contains-task-list">\n<li class="task-list-item" data-task=" " data-line="0">\n<p><input class="task-list-item-checkbox" type="checkbox" data-line="0">a</p>\n</li>\n<li data-line="2">\n<p>b</p>\n</li>\n</ul>',
    ]);
  });

  it('sets the highlight colour from a leading colour emoji and drops the emoji', () => {
    expect(html('==🔴alert== ==plain==')).toEqual(['<p><mark data-highlight="red">alert</mark> <mark data-highlight="">plain</mark></p>']);
  });

  it('escapes text and attribute values', () => {
    expect(html('a < b & c `x<y`')).toEqual(['<p>a &#x3C; b &#x26; c <code>x&#x3C;y</code></p>']);
    expect(html('[[a"b|<i>x</i>]]')[0]).toBe(
      '<p><a class="internal-link" href="a&#x22;b" data-href="a&#x22;b" aria-label="a&#x22;b" data-tooltip-position="top">&#x3C;i>x&#x3C;/i></a></p>',
    );
  });

  it('pads short table rows and cuts long ones', () => {
    const [table] = html('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |');
    expect(table).toContain('<tr>\n<td>1</td>\n<td></td>\n</tr>');
    expect(table).toContain('<tr>\n<td>1</td>\n<td>2</td>\n</tr>');
  });

  it('renders a reference without a definition as its source text', () => {
    expect(html('[text][nope] and [^nope]')).toEqual(['<p>[text][nope] and nope</p>']);
  });

  it('survives nesting deeper than the call stack', () => {
    const deep = `${'> '.repeat(20000)}deep`;
    const out = html(deep);
    expect(out).toHaveLength(1);
    expect(out[0]!.length).toBeGreaterThan(0);
  });

  it('gives sections the heading depth as level, 7 otherwise', () => {
    const source = '# a\n\ntext\n\n### b';
    expect(serializeSections(parseMarkdown(source), source, { lineBreaks: true, dataLine: true }).map((s) => s.level)).toEqual([1, 7, 3]);
  });
});
