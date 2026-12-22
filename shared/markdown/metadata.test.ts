/** `CachedMetadata` rules of design/compat/markdown.md section 6 beyond the golden vectors. */
import type { Pos } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { extractMetadata, listFootnotes } from './metadata.ts';
import { parseMarkdown } from './parse.ts';

function pos(a: number, b: number, c: number, d: number, e: number, f: number): Pos {
  return { start: { line: a, col: b, offset: c }, end: { line: d, col: e, offset: f } };
}

describe('additional cache observations', () => {
  it('empty file', () => {
    expect(extractMetadata('')).toStrictEqual({ v: 1 });
  });

  it('reference without a definition: no footnoteRefs, no artefact sections', () => {
    expect(extractMetadata('Ref without def.[^a]')).toStrictEqual({
      sections: [{ type: 'paragraph', position: pos(0, 0, 0, 0, 20, 20) }],
      v: 1,
    });
  });

  it('definition without a reference: listed, no artefact sections', () => {
    expect(extractMetadata('No refs.\n\n[^a]: def only')).toStrictEqual({
      footnotes: [{ position: pos(2, 0, 10, 2, 14, 24), id: 'a' }],
      sections: [
        { type: 'paragraph', position: pos(0, 0, 0, 0, 8, 8) },
        { type: 'footnoteDefinition', position: pos(2, 0, 10, 2, 14, 24) },
      ],
      v: 1,
    });
  });

  it('only an inline footnote: inner position, id [inline0, artefact sections', () => {
    expect(extractMetadata('Only inline.^[note text] here.')).toStrictEqual({
      footnotes: [{ position: pos(0, 14, 14, 0, 23, 23), id: '[inline0' }],
      sections: [
        { type: 'paragraph', position: pos(0, 0, 0, 0, 30, 30) },
        { type: 'text', position: pos(1, 0, 30, 1, 0, 30) },
        { type: 'element', position: pos(1, 0, 30, 1, 0, 30) },
      ],
      v: 1,
    });
  });

  it('a standalone id replaces the id written on the block', () => {
    const cache = extractMetadata('text ^ID4\n\n^alone\n');
    expect(cache.sections).toStrictEqual([{ type: 'paragraph', position: pos(0, 0, 0, 0, 9, 9), id: 'alone' }]);
    expect(cache.blocks).toStrictEqual({ alone: { position: pos(0, 0, 0, 0, 9, 9), id: 'alone' } });
  });

  it('a standalone id never becomes a section, not even as the first block', () => {
    // markdown.md 6.2: "A standalone ^id line never becomes a section."
    const cache = extractMetadata('^first\n\ntext\n');
    expect(cache.sections).toStrictEqual([{ type: 'paragraph', position: pos(2, 0, 8, 2, 4, 12) }]);
    expect(cache.blocks).toBeUndefined();
    expect(extractMetadata('^only\n')).toStrictEqual({ v: 1 });
    // Indentation does not make it a block either.
    expect(extractMetadata('  ^lead\n\n# H\n').sections).toStrictEqual([{ type: 'heading', position: pos(2, 0, 9, 2, 3, 12) }]);
  });

  it('a heading inside a quote is not a heading, a tag inside it is a tag', () => {
    const cache = extractMetadata('> # Quoted #intag');
    expect(cache.headings).toBeUndefined();
    expect(cache.tags).toStrictEqual([{ position: pos(0, 11, 11, 0, 17, 17), tag: '#intag' }]);
  });

  it('records a link inside inline HTML and nothing inside block HTML, code, math or escapes', () => {
    expect(extractMetadata('<span>[[A]]</span>').links).toHaveLength(1);
    expect(extractMetadata('<div>[[A]] #t</div>')).toStrictEqual({
      sections: [{ type: 'html', position: pos(0, 0, 0, 0, 19, 19) }],
      v: 1,
    });
    for (const text of ['`[[A]]`', '$[[A]]$', '\\[\\[A]]', '```\n[[A]] #t\n```', '    [[A]] #t']) {
      const cache = extractMetadata(text);
      expect(cache.links, text).toBeUndefined();
      expect(cache.tags, text).toBeUndefined();
    }
  });

  it('[[A#]] keeps the hash in link and drops it from the display text', () => {
    expect(extractMetadata('[[A#]]').links).toStrictEqual([
      { position: pos(0, 0, 0, 0, 6, 6), link: 'A#', original: '[[A#]]', displayText: 'A' },
    ]);
  });

  it('odd link entries: [[|alias]] and [[#]]', () => {
    expect(extractMetadata('[[|alias]]').links![0]).toMatchObject({ link: '|alias' });
    expect(extractMetadata('[[#]]').links![0]).toMatchObject({ link: '#' });
  });

  it('empty or non-mapping frontmatter: yaml section, no frontmatter keys', () => {
    for (const text of ['---\n---', '---\n- a\n- b\n---', '---\njust a string\n---', '---\na: [unclosed\n---']) {
      const cache = extractMetadata(text);
      expect(cache.sections![0]!.type).toBe('yaml');
      expect(cache).not.toHaveProperty('frontmatter');
      expect(cache).not.toHaveProperty('frontmatterPosition');
      expect(cache).not.toHaveProperty('frontmatterLinks');
    }
  });
});

describe('links and embeds', () => {
  it('records internal Markdown links decoded, and skips external ones', () => {
    const cache = extractMetadata('[a](Target%20Note.md#Sec%20Two) [b](https://x.y) [c](mailto:a@b.c) <https://x.y> https://x.y');
    expect(cache.links).toStrictEqual([
      {
        position: pos(0, 0, 0, 0, 31, 31),
        link: 'Target Note.md#Sec Two',
        original: '[a](Target%20Note.md#Sec%20Two)',
        displayText: 'a',
      },
    ]);
  });

  it('treats ./ and ../ URLs as internal even with a colon, and undecodable URLs as external', () => {
    expect(extractMetadata('[a](./a:b.md)').links![0]).toMatchObject({ link: './a:b.md' });
    expect(extractMetadata('[a](100%.md)').links).toBeUndefined();
  });

  it('uses the plain text of the link text as display text', () => {
    expect(extractMetadata('[**bold** and `code`](Note.md)').links![0]!.displayText).toBe('bold and code');
  });

  it('records internal images as embeds and skips external images and reference links', () => {
    const cache = extractMetadata('![alt|64](p.png) ![r](https://x.y/r.png) [t][d] ![i][d]\n\n[d]: Note.md');
    expect(cache.embeds).toStrictEqual([
      { position: pos(0, 0, 0, 0, 16, 16), link: 'p.png', original: '![alt|64](p.png)', displayText: 'alt|64' },
    ]);
    expect(cache.links).toBeUndefined();
    expect(cache.referenceLinks).toStrictEqual([{ position: pos(2, 0, 57, 2, 12, 69), id: 'd', link: 'Note.md' }]);
  });

  it('indexes links and tags inside comments, callout titles, table cells and footnotes', () => {
    const cache = extractMetadata(
      '%%[[In Comment]] #c1%%\n\n> [!note] [[In Title]] #c2\n> body\n\n| [[In Cell]] |\n|---|\n\n[^f]: [[In Footnote]] #c3\n',
    );
    expect(cache.links!.map((link) => link.link)).toStrictEqual(['In Comment', 'In Title', 'In Cell', 'In Footnote']);
    expect(cache.tags!.map((tag) => tag.tag)).toStrictEqual(['#c1', '#c2', '#c3']);
  });

  it('keeps document order across block types', () => {
    const cache = extractMetadata('[[A]]\n\n- [[B]]\n  - ![[C]]\n\n> [[D]]\n');
    expect(cache.links!.map((link) => link.link)).toStrictEqual(['A', 'B', 'D']);
    expect(cache.embeds!.map((link) => link.link)).toStrictEqual(['C']);
  });
});

describe('frontmatter', () => {
  it('records wikilinks and internal Markdown links that are a whole value, with their key path', () => {
    const cache = extractMetadata(
      '---\nrelated: "[[Target Note|shown]]"\nmd: "[text](Other%20Note.md)"\nweb: "[site](https://x.y)"\npartial: "see [[A]]"\nlist:\n  - "[[B#H]]"\n  - plain\nnested:\n  deep:\n    - "[[C]]"\n---\n',
    );
    expect(cache.frontmatterLinks).toStrictEqual([
      { key: 'related', link: 'Target Note', original: '[[Target Note|shown]]', displayText: 'shown' },
      { key: 'md', link: 'Other Note.md', original: '[text](Other%20Note.md)', displayText: 'text' },
      { key: 'list.0', link: 'B#H', original: '[[B#H]]', displayText: 'B > H' },
      { key: 'nested.deep.0', link: 'C', original: '[[C]]', displayText: 'C' },
    ]);
  });

  it('does not put frontmatter tags into tags', () => {
    const cache = extractMetadata('---\ntags: [a, b]\n---\n#body\n');
    expect(cache.tags!.map((tag) => tag.tag)).toStrictEqual(['#body']);
    expect(cache.frontmatter).toStrictEqual({ tags: ['a', 'b'] });
  });

  it('keeps an empty mapping as frontmatter', () => {
    const cache = extractMetadata('---\n{}\n---\n');
    expect(cache.frontmatter).toStrictEqual({});
    expect(cache.frontmatterLinks).toStrictEqual([]);
  });
});

describe('list items', () => {
  it('encodes the parent: negated list line at the top, parent line below', () => {
    const cache = extractMetadata('intro\n\n- a\n  - b\n    - c\n- d\n\n> - quoted\n>   - child\n');
    expect(cache.listItems!.map((item) => [item.position.start.line, item.parent])).toStrictEqual([
      [2, -2],
      [3, 2],
      [4, 3],
      [5, -2],
      [7, -7],
      [8, 7],
    ]);
  });

  it('uses -1 for a list that starts on line 0', () => {
    expect(extractMetadata('- a\n- b').listItems!.map((item) => item.parent)).toStrictEqual([-1, -1]);
  });

  it('ends an item before its nested list and includes lazy continuation lines', () => {
    const cache = extractMetadata('- parent\n  continued\n  - child\n- last\nlazy');
    expect(cache.listItems!.map((item) => item.position)).toStrictEqual([
      pos(0, 0, 0, 1, 11, 20),
      pos(2, 2, 23, 2, 9, 30),
      pos(3, 0, 31, 4, 4, 42),
    ]);
  });

  it('lists section ids before list item ids in blocks', () => {
    const cache = extractMetadata('- item ^i1\n\npara ^p1\n');
    expect(Object.keys(cache.blocks!)).toStrictEqual(['p1', 'i1']);
  });

  it('keys blocks by the lower-cased id and keeps the spelling in the entry', () => {
    expect(extractMetadata('text ^MixedCase').blocks).toStrictEqual({
      mixedcase: { position: pos(0, 0, 0, 0, 15, 15), id: 'MixedCase' },
    });
  });
});

describe('footnotes', () => {
  it('numbers by first reference and names inline footnotes after their number', () => {
    const text = 'a[^b] b^[one] c[^a] d[^b] e^[two]\n\n[^a]: A\n[^b]: B\n[^c]: C\n';
    const cache = extractMetadata(text);
    expect(cache.footnotes!.map((entry) => entry.id)).toStrictEqual(['[inline1', '[inline3', 'a', 'b', 'c']);
    expect(cache.footnoteRefs!.map((entry) => entry.id)).toStrictEqual(['b', 'a', 'b']);
    expect(listFootnotes(parseMarkdown(text)).map((entry) => [entry.id, entry.index, entry.references])).toStrictEqual([
      ['b', 0, 2],
      ['[inline1', 1, 1],
      ['a', 2, 1],
      ['[inline3', 3, 1],
    ]);
  });

  it('places the artefact sections after the last non-blank line, whatever the trailing newlines', () => {
    for (const tail of ['', '\n', '\n\n\n', '\r\n\r\n']) {
      const sections = extractMetadata('x^[n]\n\nlast line' + tail).sections!;
      expect(sections.slice(-2)).toStrictEqual([
        { type: 'text', position: pos(3, 0, 16, 3, 0, 16) },
        { type: 'element', position: pos(3, 0, 16, 3, 0, 16) },
      ]);
    }
  });
});
