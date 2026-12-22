/** Syntax rules of design/compat/markdown.md section 2, checked on the tree. */
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from './parse.ts';
import type { BlockNode, Callout, InlineNode, List, Paragraph, Table } from './types.ts';

/** Compact rendering of a node: `type{fields}(children)`, positions left out. */
function brief(node: unknown): string {
  const { type, position: _position, children, ...rest } = node as Record<string, unknown>;
  const title = Array.isArray(rest.title) ? rest.title : [];
  if (Array.isArray(rest.title)) delete rest.title;
  const fields = Object.keys(rest).length > 0 ? JSON.stringify(rest) : '';
  const kids = [...title.map((kid) => 'title:' + brief(kid)), ...(Array.isArray(children) ? children.map(brief) : [])].join(' ');
  return `${String(type)}${fields}${kids === '' ? '' : `(${kids})`}`;
}

function blocks(text: string): string[] {
  return parseMarkdown(text).children.map(brief);
}

/** The inline children of a note that is one paragraph, as compact strings. */
function inline(text: string): string[] {
  const tree = parseMarkdown(text);
  expect(tree.children).toHaveLength(1);
  return (tree.children[0] as Paragraph).children.map(brief);
}

function types(text: string): string[] {
  return parseMarkdown(text).children.map((node) => node.type);
}

function span(node: { position: { start: { offset: number }; end: { offset: number } } }, text: string): string {
  return text.slice(node.position.start.offset, node.position.end.offset);
}

describe('wikilinks', () => {
  it('splits at the first pipe and keeps later pipes in the alias', () => {
    expect(inline('[[Target Note|a|b]]')).toStrictEqual([
      'wikilink{"link":"Target Note","alias":"a|b","displayText":"a|b","original":"[[Target Note|a|b]]"}',
    ]);
  });

  it('trims both sides and keeps an empty alias', () => {
    expect(inline('[[ Target Note | shown ]] [[Target Note|]]')).toStrictEqual([
      'wikilink{"link":"Target Note","alias":"shown","displayText":"shown","original":"[[ Target Note | shown ]]"}',
      'text{"value":" "}',
      'wikilink{"link":"Target Note","alias":"","displayText":"","original":"[[Target Note|]]"}',
    ]);
  });

  it('shows subpaths with " > " when there is no alias', () => {
    const [a, , b, , c] = (parseMarkdown('[[Note#A#B]] [[#Local]] [[#^here]]').children[0] as Paragraph).children;
    expect((a as { displayText: string }).displayText).toBe('Note > A > B');
    expect((b as { displayText: string }).displayText).toBe('Local');
    expect((c as { displayText: string }).displayText).toBe('^here');
  });

  it('normalises no-break spaces and composes to NFC', () => {
    const [link] = (parseMarkdown('[[Café Note]]').children[0] as Paragraph).children;
    expect((link as { link: string }).link).toBe('Café Note');
  });

  it('is not a link when empty, blank, spanning lines or containing [[', () => {
    expect(inline('[[]] [[ ]]')).toStrictEqual(['text{"value":"[[]] [[ ]]"}']);
    expect(inline('[[a\nb]]').join(' ')).not.toContain('wikilink');
    expect(inline('[[a [[b]]')).toStrictEqual([
      'text{"value":"[[a "}',
      'wikilink{"link":"b","alias":null,"displayText":"b","original":"[[b]]"}',
    ]);
  });

  it('ends at the first ]] and treats a lone ] as text', () => {
    expect(inline('[[a]b]]]')).toStrictEqual([
      'wikilink{"link":"a]b","alias":null,"displayText":"a]b","original":"[[a]b]]"}',
      'text{"value":"]"}',
    ]);
  });

  it('is literal when escaped, and is not parsed in code, math or block HTML', () => {
    expect(inline('\\[\\[A]]')).toStrictEqual(['text{"value":"[[A]]"}']);
    expect(inline('`[[A]]` $[[A]]$')).toStrictEqual([
      'inlineCode{"value":"[[A]]"}',
      'text{"value":" "}',
      'inlineMath{"value":"[[A]]","display":false}',
    ]);
    expect(blocks('<div>[[A]] #t</div>')).toStrictEqual(['html{"value":"<div>[[A]] #t</div>"}']);
    expect(blocks('```\n[[A]] #t\n```')).toStrictEqual(['code{"lang":null,"meta":null,"value":"[[A]] #t"}']);
  });

  it('is parsed inside inline HTML, headings, emphasis and link text', () => {
    expect(inline('<span>[[A]]</span>')[1]).toContain('wikilink');
    expect(blocks('# H [[A]]')[0]).toContain('wikilink');
    expect(inline('**[[A]]**')[0]).toContain('wikilink');
  });

  it('drops the backslash of an escaped pipe, as needed in table cells', () => {
    const table = parseMarkdown('| a |\n|---|\n| [[Target Note\\|alias]] |').children[0] as Table;
    expect(brief(table.children[1]!.children[0]!.children[0])).toBe(
      'wikilink{"link":"Target Note","alias":"alias","displayText":"alias","original":"[[Target Note\\\\|alias]]"}',
    );
  });

  it('treats a caret without # as part of the file name', () => {
    expect(inline('[[Note^id]]')[0]).toContain('"link":"Note^id"');
  });
});

describe('embeds', () => {
  const embed = (text: string): Record<string, unknown> =>
    (parseMarkdown(text).children[0] as Paragraph).children[0] as unknown as Record<string, unknown>;

  it('takes a size from the text after the last pipe', () => {
    expect(embed('![[p.png|300]]')).toMatchObject({ type: 'embed', link: 'p.png', alt: 'p.png', width: 300 });
    expect(embed('![[p.png|300]]')).not.toHaveProperty('height');
    expect(embed('![[p.png|300x200]]')).toMatchObject({ alt: 'p.png', width: 300, height: 200, displayText: '300x200' });
    expect(embed('![[p.png|cap|100x50]]')).toMatchObject({ alt: 'cap', width: 100, height: 50, displayText: 'cap|100x50' });
    expect(embed('![[p.png| 100 x 50 ]]')).toMatchObject({ width: 100, height: 50 });
  });

  it('keeps anything that is not a size as alt text', () => {
    expect(embed('![[p.png|100|cap]]')).toMatchObject({ alt: '100|cap' });
    expect(embed('![[p.png|100|cap]]')).not.toHaveProperty('width');
    for (const text of ['![[p.png|x200]]', '![[p.png|100x]]', '![[p.png|1e2]]', '![[p.png|80px]]']) {
      expect(embed(text)).not.toHaveProperty('width');
    }
  });

  it('does not emit a zero height', () => {
    expect(embed('![[p.png|100x0]]')).toMatchObject({ width: 100 });
    expect(embed('![[p.png|100x0]]')).not.toHaveProperty('height');
  });

  it('keeps the subpath in the link', () => {
    expect(embed('![[doc.pdf#page=2&height=400]]')).toMatchObject({
      link: 'doc.pdf#page=2&height=400',
      displayText: 'doc.pdf > page=2&height=400',
    });
  });

  it('leaves a lone exclamation mark and Markdown images alone', () => {
    expect(inline('wow! [[A]]')[1]).toContain('wikilink');
    expect(inline('![alt|64](p.png)')).toStrictEqual(['image{"title":null,"url":"p.png","alt":"alt|64"}']);
  });
});

describe('Markdown links and autolinks', () => {
  it('requires angle brackets for a destination with spaces', () => {
    expect(inline('[x](Target Note.md)')).toStrictEqual(['text{"value":"[x](Target Note.md)"}']);
    expect(inline('[x](<Target Note.md>)')[0]).toContain('"url":"Target Note.md"');
  });

  it('auto-links http(s), www and e-mail, nothing else', () => {
    const out = inline('https://example.org/a www.example.com me@example.com ftp://x.y obsidian://open').join(' ');
    expect(out).toContain('link{"title":null,"url":"https://example.org/a"}');
    expect(out).toContain('link{"title":null,"url":"http://www.example.com"}');
    expect(out).toContain('link{"title":null,"url":"mailto:me@example.com"}');
    expect(out).toContain('text{"value":" ftp://x.y obsidian://open"}');
  });

  it('links bare e-mail addresses with exact positions', () => {
    const text = 'Mail me@example.com. Or first.last+tag@sub.example.org, thanks';
    const paragraph = parseMarkdown(text).children[0] as Paragraph;
    expect(paragraph.children.map(brief)).toStrictEqual([
      'text{"value":"Mail "}',
      'link{"title":null,"url":"mailto:me@example.com"}(text{"value":"me@example.com"})',
      'text{"value":". Or "}',
      'link{"title":null,"url":"mailto:first.last+tag@sub.example.org"}(text{"value":"first.last+tag@sub.example.org"})',
      'text{"value":", thanks"}',
    ]);
    expect(paragraph.children.map((node) => span(node, text))).toStrictEqual([
      'Mail ',
      'me@example.com',
      '. Or ',
      'first.last+tag@sub.example.org',
      ', thanks',
    ]);
  });

  it('does not link an address after a slash, without a dot, ending in a non-letter, or inside a link or code', () => {
    for (const text of ['a/b@c.de', 'x@y', 'x@y.co1', 'x@y.c-', '[me@example.com](https://x.y)', '`me@example.com`', 'me\\@example.com']) {
      const links = inline(text).filter((node) => node.includes('mailto:'));
      expect(links, text).toStrictEqual([]);
    }
  });

  it('links e-mail addresses in headings, table cells and emphasis too', () => {
    expect(blocks('# Ask me@example.com')[0]).toContain('mailto:me@example.com');
    expect(blocks('| me@example.com |\n|---|')[0]).toContain('mailto:me@example.com');
    expect(inline('*me@example.com*')[0]).toContain('mailto:me@example.com');
  });

  it('does not see a tag in a URL fragment', () => {
    expect(inline('https://example.com/#fragment').join(' ')).not.toContain('tag{');
  });

  it('keeps reference links as references and definitions as blocks', () => {
    const tree = parseMarkdown('[a][t] and [t]\n\n[t]: Target%20Note.md "T"');
    const [full, , shortcut] = (tree.children[0] as Paragraph).children;
    expect(full).toMatchObject({ type: 'linkReference', identifier: 't', referenceType: 'full' });
    expect(shortcut).toMatchObject({ type: 'linkReference', identifier: 't', referenceType: 'shortcut' });
    expect(tree.children[1]).toMatchObject({
      type: 'definition',
      identifier: 't',
      label: 't',
      url: 'Target%20Note.md',
      title: 'T',
    });
  });
});

describe('block identifiers', () => {
  it('reads an id at the very end of a block and removes it from the text', () => {
    const text = 'Some text. ^para-a';
    const paragraph = parseMarkdown(text).children[0] as Paragraph;
    expect(paragraph.blockId).toBe('para-a');
    expect(paragraph.children.map(brief)).toStrictEqual(['text{"value":"Some text. "}', 'blockId{"id":"para-a"}']);
    expect(span(paragraph.children[1]!, text)).toBe('^para-a');
    expect(span(paragraph.children[0]!, text)).toBe('Some text. ');
  });

  it('ignores ids that are glued to text, followed by text, or use other characters', () => {
    for (const text of ['text^id', 'text ^id.', 'text ^a_b', 'text ^ mid', '**b**^id', 'text \\^id']) {
      expect(parseMarkdown(text).children[0]!.blockId, text).toBeUndefined();
    }
  });

  it('accepts an id on its own last line of a paragraph', () => {
    expect(parseMarkdown('line one\n^own').children[0]!.blockId).toBe('own');
  });

  it('attaches a standalone id to the block before it, replacing its id, and drops the paragraph', () => {
    const tree = parseMarkdown('> quote\n\n^quote-id\n\ntext ^ID4\n\n^alone\n');
    expect(tree.children.map((node) => [node.type, node.blockId])).toStrictEqual([
      ['blockquote', 'quote-id'],
      ['paragraph', 'alone'],
    ]);
  });

  it('gives a list item the id at the end of its first paragraph only', () => {
    const list = parseMarkdown('- one ^item1\n- two\n\n  second ^nope\n  - child ^child-1').children[0] as List;
    expect(list.blockId).toBeUndefined();
    expect(list.children.map((item) => item.blockId)).toStrictEqual(['item1', undefined]);
    const nested = list.children[1]!.children[2] as List;
    expect(nested.children[0]!.blockId).toBe('child-1');
    expect(brief(list.children[1]!.children[1])).toBe('paragraph(text{"value":"second ^nope"})');
  });

  it('lifts an id inside a quote, a callout or a table cell to the top-level block', () => {
    expect(parseMarkdown('> a\n> b ^q').children[0]!.blockId).toBe('q');
    expect(parseMarkdown('> [!note]\n> body ^c').children[0]!.blockId).toBe('c');
    expect(parseMarkdown('| a | b ^t |\n|---|---|\n| 1 | 2 |').children[0]!.blockId).toBe('t');
  });
});

describe('callouts', () => {
  const callout = (text: string): Callout => parseMarkdown(text).children[0] as Callout;

  it.each([
    ['> [!note]', 'note', '', ''],
    ['> [!NOTE]', 'note', '', ''],
    ['> [! note ]', 'note', '', ''],
    ['> [!my type]', 'my-type', '', ''],
    ['> [!faq]- Title', 'faq', '-', ''],
    ['> [!warning]+ Title', 'warning', '+', ''],
    ['> [!INFO|wide extra] T', 'info', '', 'wide extra'],
    ['>[!note]', 'note', '', ''],
  ])('%s', (text, type, fold, metadata) => {
    expect(callout(text)).toMatchObject({ type: 'callout', calloutType: type, fold, metadata });
  });

  it.each(['> [!note]no space', '> [!note]-title', '> text\n> [!note]', '> [!]', '> \\[!note]', '> [!note]**b**'])(
    '%s is a plain block quote',
    (text) => {
      expect(types(text)).toStrictEqual(['blockquote']);
    },
  );

  it('splits the first line into an inline title and keeps the rest as body', () => {
    const text = '> [!tip] Custom **title**\n> Body with [[Target Note]].\n>\n> Second.';
    const node = callout(text);
    expect(node.title.map(brief)).toStrictEqual(['text{"value":"Custom "}', 'strong(text{"value":"title"})']);
    expect(span(node.title[0]!, text)).toBe('Custom ');
    expect(node.children.map((child) => span(child, text))).toStrictEqual(['Body with [[Target Note]].', 'Second.']);
  });

  it('has an empty title and no body when there is only the marker', () => {
    const node = callout('> [!quote]');
    expect(node.title).toStrictEqual([]);
    expect(node.children).toStrictEqual([]);
  });

  it('nests', () => {
    const outer = callout('> [!question] Outer\n> Outer body.\n> > [!todo] Inner\n> > Inner body.');
    expect(outer.children.map((child) => child.type)).toStrictEqual(['paragraph', 'callout']);
    expect((outer.children[1] as Callout).calloutType).toBe('todo');
  });

  it('ends the title at a hard break', () => {
    expect(callout('> [!note] T  \n> body').title.map(brief)).toStrictEqual(['text{"value":"T"}']);
  });
});

describe('tags', () => {
  const tags = (text: string): string[] => {
    const found: string[] = [];
    const visit = (nodes: InlineNode[]): void => {
      for (const node of nodes) {
        if (node.type === 'tag') found.push(node.tag);
        if ('children' in node) visit(node.children);
      }
    };
    for (const block of parseMarkdown(text).children) {
      if (block.type === 'paragraph' || block.type === 'heading') visit(block.children);
    }
    return found;
  };

  it('accepts letters, digits, underscore, hyphen, slash, emoji and other scripts', () => {
    expect(tags('#alpha #beta/gamma #with_underscore #with-dash #1a #çalışma #🎉party #trail/ #a//b')).toStrictEqual([
      '#alpha',
      '#beta/gamma',
      '#with_underscore',
      '#with-dash',
      '#1a',
      '#çalışma',
      '#🎉party',
      '#trail/',
      '#a//b',
    ]);
  });

  it('rejects a tag made only of digits', () => {
    expect(tags('#2026 #y2026')).toStrictEqual(['#y2026']);
  });

  it('ends at punctuation, general punctuation and whitespace', () => {
    expect(tags('#end. #comma, #paren) #semi; #bang! #q? #quote’s #dash—x #nb sp')).toStrictEqual([
      '#end',
      '#comma',
      '#paren',
      '#semi',
      '#bang',
      '#q',
      '#quote',
      '#dash',
      '#nb',
    ]);
  });

  it('must start an inline run or follow whitespace', () => {
    expect(tags('word#x "#x" (#x) -#x text,#x \\#x')).toStrictEqual([]);
    expect(tags('#a#b [#c] *#d* ==#e== ~~#f~~')).toStrictEqual(['#a', '#b', '#c', '#d', '#e', '#f']);
  });

  it('wins over a heading without a space, and ## is neither', () => {
    expect(types('#Heading')).toStrictEqual(['paragraph']);
    expect(tags('#Heading')).toStrictEqual(['#Heading']);
    expect(tags('##x')).toStrictEqual([]);
    expect(tags('# Real #tag')).toStrictEqual(['#tag']);
  });
});

describe('comments', () => {
  it('removes an inline comment on one line and keeps an unmatched %% literal', () => {
    expect(inline('a %%b%% c %% d')).toStrictEqual([
      'text{"value":"a "}',
      'inlineComment(text{"value":"b"})',
      'text{"value":" c %% d"}',
    ]);
  });

  it('makes %%text%% alone on a line a paragraph, not a comment block', () => {
    expect(blocks('%% #incomment %%')).toStrictEqual([
      'paragraph(inlineComment(text{"value":" "} tag{"tag":"#incomment"}))',
    ]);
  });

  it('makes a %% that starts a block a comment block, blank lines included', () => {
    const text = 'before\n\n%%\nBlock [[A]]\n\nstill #t\n%%\n\nafter';
    const tree = parseMarkdown(text);
    expect(tree.children.map((node) => node.type)).toStrictEqual(['paragraph', 'comment', 'paragraph']);
    expect(span(tree.children[1]!, text)).toBe('%%\nBlock [[A]]\n\nstill #t\n%%');
    expect(brief(tree.children[1])).toContain('wikilink');
    expect(brief(tree.children[1])).toContain('tag{"tag":"#t"}');
  });

  it('runs to the end of the document when the closing %% is missing', () => {
    const text = '%%\nopen\n\nstill open\n';
    const tree = parseMarkdown(text);
    expect(tree.children.map((node) => node.type)).toStrictEqual(['comment']);
    expect(span(tree.children[0]!, text)).toBe('%%\nopen\n\nstill open');
  });

  it('interrupts a paragraph', () => {
    expect(types('text\n%%\nhidden\n%%\nafter')).toStrictEqual(['paragraph', 'comment', 'paragraph']);
  });

  it('stays inside its block quote', () => {
    expect(blocks('> %%\n> c\n\nafter')).toStrictEqual([
      'blockquote(comment(text{"value":"\\n"} text{"value":"c"}))',
      'paragraph(text{"value":"after"})',
    ]);
  });
});

describe('inline formatting', () => {
  it('parses highlights with inline content', () => {
    expect(inline('==a *b* c== and a==b==c')).toStrictEqual([
      'highlight(text{"value":"a "} emphasis(text{"value":"b"}) text{"value":" c"})',
      'text{"value":" and a"}',
      'highlight(text{"value":"b"})',
      'text{"value":"c"}',
    ]);
  });

  it('needs non-space after the opening and before the closing ==, and never uses ====', () => {
    expect(inline('== spaced == and ====x====')).toStrictEqual(['text{"value":"== spaced == and ====x===="}']);
    expect(inline('\\==literal\\==')).toStrictEqual(['text{"value":"==literal=="}']);
  });

  it('nests highlight and strikethrough both ways', () => {
    expect(inline('~~strike with ==mark==~~')).toStrictEqual([
      'delete(text{"value":"strike with "} highlight(text{"value":"mark"}))',
    ]);
    expect(inline('==mark with ~~strike~~==')).toStrictEqual([
      'highlight(text{"value":"mark with "} delete(text{"value":"strike"}))',
    ]);
  });

  it('combines highlight with emphasis in both orders and leaves CommonMark flanking alone', () => {
    expect(inline('**==x==** and ==**y**==')).toStrictEqual([
      'strong(highlight(text{"value":"x"}))',
      'text{"value":" and "}',
      'highlight(strong(text{"value":"y"}))',
    ]);
    expect(inline('a*=b*')).toStrictEqual(['text{"value":"a*=b*"}']);
  });

  it('needs two tildes for strikethrough', () => {
    expect(inline('~no~ ~~yes~~')).toStrictEqual(['text{"value":"~no~ "}', 'delete(text{"value":"yes"})']);
  });

  it('does not have sub/superscript, insert or emoji shortcodes', () => {
    expect(inline('H~2~O x^2^ ++ins++ :smile:')).toStrictEqual(['text{"value":"H~2~O x^2^ ++ins++ :smile:"}']);
  });

  it('gives every soft break its own text node and keeps hard breaks', () => {
    const text = 'one\ntwo  \nthree\\\nfour';
    const paragraph = parseMarkdown(text).children[0] as Paragraph;
    expect(paragraph.children.map(brief)).toStrictEqual([
      'text{"value":"one"}',
      'text{"value":"\\n"}',
      'text{"value":"two"}',
      'break',
      'text{"value":"three"}',
      'break',
      'text{"value":"four"}',
    ]);
    expect(paragraph.children.filter((node) => node.type === 'text').map((node) => span(node, text))).toStrictEqual([
      'one',
      '\n',
      'two',
      'three',
      'four',
    ]);
  });

  it('normalises a CRLF soft break to a newline value', () => {
    expect(inline('one\r\ntwo')[1]).toBe('text{"value":"\\n"}');
  });
});

describe('math', () => {
  it('parses inline math and leaves money alone', () => {
    expect(inline('Inline $e^{i\\pi}+1=0$ and money $5 and $10 stays text.')).toStrictEqual([
      'text{"value":"Inline "}',
      'inlineMath{"value":"e^{i\\\\pi}+1=0","display":false}',
      'text{"value":" and money $5 and $10 stays text."}',
    ]);
  });

  it('applies the blank and digit rules to single dollars', () => {
    expect(inline('$ x$ and $x $ and $x$5')).toStrictEqual(['text{"value":"$ x$ and $x $ and $x$5"}']);
    expect(inline('costs $5 and $10 but $x$ is math')[1]).toBe('inlineMath{"value":"x","display":false}');
    expect(inline('\\$x$')).toStrictEqual(['text{"value":"$x$"}']);
    expect(inline('$a\\$b$')).toStrictEqual(['inlineMath{"value":"a\\\\$b","display":false}']);
  });

  it('marks $$...$$ inside a paragraph as display math', () => {
    expect(inline('Inline block $$a^2+b^2=c^2$$ on a line.')[1]).toBe('inlineMath{"value":"a^2+b^2=c^2","display":true}');
  });

  it('parses a fenced math block, in containers too', () => {
    expect(blocks('$$\n\\int_0^1 x^2\n\n= 1/3\n$$')).toStrictEqual(['math{"meta":null,"value":"\\\\int_0^1 x^2\\n\\n= 1/3"}']);
    expect(blocks('> $$\n> a\n> $$')).toStrictEqual(['blockquote(math{"meta":null,"value":"a"})']);
    expect(blocks('text\n$$\na\n$$')).toStrictEqual(['paragraph(text{"value":"text"})', 'math{"meta":null,"value":"a"}']);
  });
});

describe('footnotes', () => {
  it('parses references with and without a definition, and inline footnotes', () => {
    expect(inline('a[^1] b[^missing] c^[inline with [[A]] and [brackets]].')).toStrictEqual([
      'text{"value":"a"}',
      'footnoteReference{"identifier":"1","label":"1"}',
      'text{"value":" b"}',
      'footnoteReference{"identifier":"missing","label":"missing"}',
      'text{"value":" c"}',
      'inlineFootnote(text{"value":"inline with "} wikilink{"link":"A","alias":null,"displayText":"A","original":"[[A]]"} text{"value":" and [brackets]"})',
      'text{"value":"."}',
    ]);
  });

  it('keeps an escaped inline footnote and an empty one literal', () => {
    expect(inline('\\^[x] ^[]')).toStrictEqual(['text{"value":"^[x] ^[]"}']);
  });

  it('parses definitions with continuation paragraphs; a new definition ends the previous one', () => {
    const tree = parseMarkdown('[^1]: One.\n[^note]: Two\n    continues.\n\n    Second paragraph.\n[^u]: Three.');
    expect(tree.children.map(brief)).toStrictEqual([
      'footnoteDefinition{"identifier":"1","label":"1"}(paragraph(text{"value":"One."}))',
      'footnoteDefinition{"identifier":"note","label":"note"}(paragraph(text{"value":"Two"} text{"value":"\\n"} text{"value":"continues."}) paragraph(text{"value":"Second paragraph."}))',
      'footnoteDefinition{"identifier":"u","label":"u"}(paragraph(text{"value":"Three."}))',
    ]);
  });
});

describe('lists and tasks', () => {
  const items = (text: string): Array<[string | undefined, boolean | null]> =>
    parseMarkdown(text)
      .children.flatMap((node) => (node.type === 'list' ? node.children : []))
      .map((item) => [item.task, item.checked]);

  it('keeps the status character and treats anything but a space as checked', () => {
    expect(items('- [ ] a\n- [x] b\n- [X] c\n- [/] d\n- [-] e\n- [?] f\n1. [>] g')).toStrictEqual([
      [' ', false],
      ['x', true],
      ['X', true],
      ['/', true],
      ['-', true],
      ['?', true],
      ['>', true],
    ]);
  });

  it('needs exactly one character, a space after it and some text', () => {
    expect(items('- [] a\n- [xx] a\n- [ ]\n- [x]')).toStrictEqual([
      [undefined, null],
      [undefined, null],
      [undefined, null],
      [undefined, null],
    ]);
    expect(types('-[ ] no space')).toStrictEqual(['paragraph']);
  });

  it('removes the marker from the item text and keeps positions exact', () => {
    const text = '- [x] done [[A]]';
    const list = parseMarkdown(text).children[0] as List;
    const paragraph = list.children[0]!.children[0] as Paragraph;
    expect(paragraph.children.map(brief)[0]).toBe('text{"value":"done "}');
    expect(span(paragraph.children[0]!, text)).toBe('done ');
  });

  it('accepts a task whose text is a link', () => {
    expect(items('- [ ] [[A]]')).toStrictEqual([[' ', false]]);
  });

  it('starts a new list when the marker or the delimiter changes', () => {
    expect(types('- a\n* b\n+ c\n\n1. d\n2) e')).toStrictEqual(['list', 'list', 'list', 'list', 'list']);
  });

  it('keeps one loose list across a blank line and a number jump', () => {
    const tree = parseMarkdown('1. one\n1. two\n\n5. five');
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0]).toMatchObject({ type: 'list', ordered: true, start: 1, spread: true });
  });
});

describe('blocks', () => {
  it('produces only section types from the closed set, one per top-level block', () => {
    const text =
      '---\nk: v\n---\n\n# H\n\nP\n\n- l\n\n> q\n\n> [!note]\n> c\n\n```\ncode\n```\n\n| t |\n|---|\n\n<div>h</div>\n\n---\n\n$$\nm\n$$\n\n%%\nc\n%%\n\n[^f]: d\n\n[r]: u\n\n    indented\n';
    expect(types(text)).toStrictEqual([
      'yaml',
      'heading',
      'paragraph',
      'list',
      'blockquote',
      'callout',
      'code',
      'table',
      'html',
      'thematicBreak',
      'math',
      'comment',
      'footnoteDefinition',
      'definition',
      'code',
    ]);
  });

  it('only accepts frontmatter on the first line; later --- is a break or a setext underline', () => {
    expect(types('---\nk: v\n---\ntext')).toStrictEqual(['yaml', 'paragraph']);
    expect(types('\n---\nk: v\n---')).toStrictEqual(['thematicBreak', 'heading']);
    expect(types('+++\nk = 1\n+++')).toStrictEqual(['paragraph']);
    expect(blocks('---\n---')).toStrictEqual(['yaml{"value":""}']);
  });

  it('keeps the frontmatter text between the fences verbatim', () => {
    expect((parseMarkdown('---\r\na: 1\r\nb:\r\n  - x\r\n---\r\n').children[0] as { value: string }).value).toBe(
      'a: 1\r\nb:\r\n  - x',
    );
  });

  it('parses headings: ATX with closing hashes, empty, setext; seven hashes is a paragraph', () => {
    expect(blocks('###### Six ######\n\n# \n\n####### seven\n\nSet\n===\n\nSet\n---')).toStrictEqual([
      'heading{"depth":6}(text{"value":"Six"})',
      'heading{"depth":1}',
      'paragraph(text{"value":"####### seven"})',
      'heading{"depth":1}(text{"value":"Set"})',
      'heading{"depth":2}(text{"value":"Set"})',
    ]);
  });

  it('keeps the info string split into language and rest', () => {
    expect(blocks('~~~Python title="x"\nprint()\n~~~')).toStrictEqual([
      'code{"lang":"Python","meta":"title=\\"x\\"","value":"print()"}',
    ]);
  });

  it('reads table alignment and escaped pipes', () => {
    const table = parseMarkdown('| L | C | R | P |\n|:--|:-:|--:|---|\n| a | `x \\| y` | c |').children[0] as Table;
    expect(table.align).toStrictEqual(['left', 'center', 'right', null]);
    // The backslash stays inside inline code, as observed.
    expect(brief(table.children[1]!.children[1]!.children[0])).toBe('inlineCode{"value":"x \\\\| y"}');
    expect(types('a | b\n--- | ---\nx | y')).toStrictEqual(['table']);
  });

  it('parses the same with and without other table-like text in the note', () => {
    // The table construct is only switched on when a table is possible; the result must not depend on that.
    expect(types('a\n:-:')).toStrictEqual(['table']);
    expect(types('a\n--:\n\ntext')).toStrictEqual(['table', 'paragraph']);
    for (const text of ['Title\n---\n\npara\n- item', 'a\n-\n\nb']) {
      expect(types(text + '\n\n| x |\n|---|').slice(0, -1), text).toStrictEqual(types(text));
    }
  });

  it('keeps soft breaks separate inside link text and normalises line endings in literal values', () => {
    expect(inline('[a\nb](x.md)')).toStrictEqual([
      'link{"title":null,"url":"x.md"}(text{"value":"a"} text{"value":"\\n"} text{"value":"b"})',
    ]);
    expect(blocks('```\r\na\r\nb\r\n```\r\n\r\n<div>\r\nx\r\n</div>')).toStrictEqual([
      'code{"lang":null,"meta":null,"value":"a\\nb"}',
      'html{"value":"<div>\\nx\\n</div>"}',
    ]);
    expect(inline('![a\nb](x.png)')).toStrictEqual(['image{"title":null,"url":"x.png","alt":"a\\nb"}']);
  });

  it('follows CommonMark for HTML blocks', () => {
    expect(types('<div>x</div>\n\ninline <b>x</b>\n\n<img src="p.png">\n\n<!-- c -->\n\n<br>')).toStrictEqual([
      'html',
      'paragraph',
      'html',
      'html',
      'html',
    ]);
  });
});

describe('positions', () => {
  const position = (node: BlockNode | InlineNode): number[] => {
    const { start, end } = node.position;
    return [start.line, start.col, start.offset, end.line, end.col, end.offset];
  };

  it('counts UTF-16 code units: an astral emoji is 2, a combining mark 1, a tab 1', () => {
    const text = '🎉 [[A]]\né [[A]]\n\t[[A]]';
    const links = (parseMarkdown(text).children[0] as Paragraph).children.filter((node) => node.type === 'wikilink');
    expect(links.map(position)).toStrictEqual([
      [0, 3, 3, 0, 8, 8],
      [1, 3, 12, 1, 8, 17],
      [2, 1, 19, 2, 6, 24],
    ]);
  });

  it('counts each CR in offsets and leaves it out of line-end columns', () => {
    const tree = parseMarkdown('# H\r\n\r\nFirst\r\nSecond\r\n');
    expect(tree.children.map(position)).toStrictEqual([
      [0, 0, 0, 0, 3, 3],
      [2, 0, 7, 3, 6, 20],
    ]);
  });

  it('reports indented code from the start of its line', () => {
    expect(position(parseMarkdown('text\n\n    code\n').children[1]!)).toStrictEqual([2, 0, 6, 2, 8, 14]);
  });

  it('keeps offsets in the original text when it starts with a byte-order mark', () => {
    const text = '﻿# T [[A]]\n\nx #t';
    const tree = parseMarkdown(text);
    expect(position(tree.children[0]!)).toStrictEqual([0, 1, 1, 0, 10, 10]);
    expect(span((tree.children[1] as Paragraph).children[1]!, text)).toBe('#t');
  });

  it('ends a block that is still open at the end of the document at its last character', () => {
    for (const [text, end] of [
      ['```\nx\n', [1, 1, 5]],
      ['$$\nx\n\n', [1, 1, 4]],
      ['%%\nx\n\n\n', [1, 1, 4]],
      ['- ```\n  x\n', [1, 3, 9]],
      ['> $$\n> x\n', [1, 3, 8]],
      ['```\r\nx\r\n', [1, 1, 6]],
    ] as Array<[string, number[]]>) {
      expect(position(parseMarkdown(text).children[0]!).slice(3), JSON.stringify(text)).toStrictEqual(end);
    }
  });

  it('ends a fence inside a container where the container ends', () => {
    const tree = parseMarkdown('[^1]: %%\n[^1]: x\n> $$\ny\n');
    expect(tree.children.map(position)).toStrictEqual([
      [0, 0, 0, 0, 8, 8],
      [1, 0, 9, 1, 7, 16],
      [2, 0, 17, 2, 4, 21],
      [3, 0, 22, 3, 1, 23],
    ]);
  });

  it('does not let a setext heading overlap the definitions above it', () => {
    const tree = parseMarkdown('[x]: url\nTitle\n---\n');
    expect(tree.children.map((node) => [node.type, ...position(node)])).toStrictEqual([
      ['definition', 0, 0, 0, 0, 8, 8],
      ['heading', 1, 0, 9, 2, 3, 18],
    ]);
  });

  it('parses an empty document', () => {
    expect(parseMarkdown('').children).toStrictEqual([]);
    expect(parseMarkdown('\n\n').children).toStrictEqual([]);
  });
});
