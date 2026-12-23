// Token vectors of design/compat/editor.md §5.4-5.6, encoded with our own sample text.
// Every expected class string is the sorted, space-separated form the syntax tree carries.
import { beforeAll, describe, expect, it } from 'vitest';
import { getLegacyCodeMirror } from '../cm5-global';
import { lineClasses, lineTokens, tokenize } from '../testing/tokens';

beforeAll(async () => {
  getLegacyCodeMirror();
  // Fenced-code vectors need a legacy language mode, which is otherwise loaded on demand.
  await import('codemirror/mode/javascript/javascript');
});

describe('frontmatter', () => {
  it('uses the yaml tokens plus hmd-frontmatter when line 1 is exactly ---', () => {
    const doc = '---\ntitle: Garden\ntags: [herb, tree]\nlist:\n  - one\ncount: 12\ndone: true\nq: "s" # why\n---\nbody';
    const lines = tokenize(doc);
    expect(lines[0]!.tokens).toEqual([['def hmd-frontmatter', '---']]);
    expect(lines[1]!.tokens).toEqual([
      ['atom hmd-frontmatter', 'title'],
      ['hmd-frontmatter meta', ': '],
      ['hmd-frontmatter', 'Garden'],
    ]);
    expect(lines[2]!.tokens).toEqual([
      ['atom hmd-frontmatter', 'tags'],
      ['hmd-frontmatter meta', ': ['],
      ['hmd-frontmatter', 'herb'],
      ['hmd-frontmatter meta', ','],
      ['hmd-frontmatter', ' tree'],
      ['hmd-frontmatter meta', ']'],
    ]);
    expect(lines[4]!.tokens).toEqual([
      ['hmd-frontmatter meta', '  - '],
      ['hmd-frontmatter', 'one'],
    ]);
    expect(lines[5]!.tokens[2]).toEqual(['hmd-frontmatter number', '12']);
    expect(lines[6]!.tokens[2]).toEqual(['hmd-frontmatter keyword', 'true']);
    expect(lines[7]!.tokens.slice(2)).toEqual([
      ['hmd-frontmatter string', '"s"'],
      ['hmd-frontmatter', ' '],
      ['comment hmd-frontmatter', '# why'],
    ]);
    expect(lines[8]!.tokens).toEqual([['def hmd-frontmatter', '---']]);
    expect(lines[9]!.tokens).toEqual([]);
    expect(lines.every((entry) => entry.line === '')).toBe(true);
  });

  it('is not recognised after a blank first line or with front_matter: false', () => {
    expect(tokenize('\n---\nkey: 1\n---')[1]!.tokens).toEqual([['hr', '---']]);
    expect(tokenize('---\nkey: 1', { front_matter: false })[0]!.tokens).toEqual([['hr', '---']]);
  });
});

describe('headings', () => {
  it('marks ATX headings of every level', () => {
    for (let level = 1; level <= 6; level++) {
      const marks = '#'.repeat(level);
      const [entry] = tokenize(`${marks} Field notes`);
      expect(entry!.line).toBe(`HyperMD-header HyperMD-header-${level}`);
      expect(entry!.tokens).toEqual([
        [`formatting formatting-header formatting-header-${level} header header-${level}`, `${marks} `],
        [`header header-${level}`, 'Field notes'],
      ]);
    }
  });

  it('marks both lines of a setext heading', () => {
    const lines = tokenize('Big title\n====\n\nSmaller\n----');
    expect(lines[0]).toEqual({ line: 'HyperMD-header HyperMD-header-1', tokens: [['header header-1', 'Big title']] });
    expect(lines[1]).toEqual({
      line: 'HyperMD-header-line HyperMD-header-line-1',
      tokens: [['formatting formatting-header formatting-header-1 header header-1', '====']],
    });
    expect(lines[3]!.line).toBe('HyperMD-header HyperMD-header-2');
    expect(lines[4]).toEqual({
      line: 'HyperMD-header-line HyperMD-header-line-2',
      tokens: [['formatting formatting-header formatting-header-2 header header-2', '----']],
    });
  });

  it('adds the heading context to inline tokens', () => {
    expect(lineTokens('# Plan for #garden')).toEqual([
      ['formatting formatting-header formatting-header-1 header header-1', '# '],
      ['header header-1', 'Plan for '],
      ['formatting formatting-hashtag hashtag hashtag-begin header header-1 meta tag-garden', '#'],
      ['hashtag hashtag-end header header-1 meta tag-garden', 'garden'],
    ]);
  });
});

describe('inline emphasis', () => {
  it('marks em, strong and both', () => {
    expect(lineTokens('a *soft* b _soft_ c')).toEqual([
      ['em formatting formatting-em', '*'],
      ['em', 'soft'],
      ['em formatting formatting-em formatting-em-end', '*'],
      ['em formatting formatting-em', '_'],
      ['em', 'soft'],
      ['em formatting formatting-em formatting-em-end', '_'],
    ]);
    expect(lineTokens('**loud** __loud__')).toEqual([
      ['formatting formatting-strong strong', '**'],
      ['strong', 'loud'],
      ['formatting formatting-strong formatting-strong-end strong', '**'],
      ['formatting formatting-strong strong', '__'],
      ['strong', 'loud'],
      ['formatting formatting-strong formatting-strong-end strong', '__'],
    ]);
    expect(lineTokens('***both***')).toEqual([
      ['em formatting formatting-em formatting-strong strong', '***'],
      ['em strong', 'both'],
      ['em formatting formatting-em formatting-em-end formatting-strong formatting-strong-end strong', '***'],
    ]);
  });

  it('marks strikethrough, highlight and inline code', () => {
    expect(lineTokens('~~gone~~ ==kept== `raw`')).toEqual([
      ['formatting formatting-strikethrough strikethrough', '~~'],
      ['strikethrough', 'gone'],
      ['formatting formatting-strikethrough formatting-strikethrough-end strikethrough', '~~'],
      ['formatting formatting-highlight highlight', '=='],
      ['highlight', 'kept'],
      ['formatting formatting-highlight formatting-highlight-end highlight', '=='],
      ['formatting formatting-code inline-code', '`'],
      ['inline-code', 'raw'],
      ['formatting formatting-code formatting-code-end inline-code', '`'],
    ]);
  });

  it('puts the colour of a highlight on all three tokens, the emoji being part of the opening one', () => {
    const colours: Array<[string, string]> = [
      ['\u{1F534}', 'red'],
      ['\u{1F7E7}', 'orange'],
      ['\u{1F7E1}', 'yellow'],
      ['\u{1F7E9}', 'green'],
      ['\u{1F535}', 'blue'],
      ['\u{1F7EA}', 'purple'],
    ];
    for (const [emoji, name] of colours) {
      expect(lineTokens(`==${emoji}note==`)).toEqual([
        [`formatting formatting-highlight highlight highlight-${name}`, `==${emoji}`],
        [`highlight highlight-${name}`, 'note'],
        [`formatting formatting-highlight formatting-highlight-end highlight highlight-${name}`, '=='],
      ]);
    }
  });

  it('alternates trailing-space tokens before a hard break', () => {
    expect(tokenize('first  \nsecond')[0]!.tokens).toEqual([
      ['trailing-space-a', ' '],
      ['trailing-space-new-line', ' '],
    ]);
  });

  it('splits an escape into backslash and character', () => {
    expect(lineTokens('not \\* a star')).toEqual([
      ['formatting-escape hmd-escape-backslash', '\\'],
      ['escape hmd-escape-char', '*'],
    ]);
    // A backslash at the end of a line is a line break, not an escape.
    expect(tokenize('broken\\\nline')[0]!.tokens).toEqual([]);
  });

  it('accumulates the tokens of every enclosing construct', () => {
    expect(lineTokens('**a `b` _c_ [[d]]**')).toEqual([
      ['formatting formatting-strong strong', '**'],
      ['strong', 'a '],
      ['formatting formatting-code inline-code strong', '`'],
      ['inline-code strong', 'b'],
      ['formatting formatting-code formatting-code-end inline-code strong', '`'],
      ['strong', ' '],
      ['em formatting formatting-em strong', '_'],
      ['em strong', 'c'],
      ['em formatting formatting-em formatting-em-end strong', '_'],
      ['strong', ' '],
      ['formatting-link formatting-link-start strong', '[['],
      ['hmd-internal-link strong', 'd'],
      ['formatting-link formatting-link-end strong', ']]'],
      ['formatting formatting-strong formatting-strong-end strong', '**'],
    ]);
    expect(lineTokens('~~x *y*~~ ==h *i*==')).toEqual([
      ['formatting formatting-strikethrough strikethrough', '~~'],
      ['strikethrough', 'x '],
      ['em formatting formatting-em strikethrough', '*'],
      ['em strikethrough', 'y'],
      ['em formatting formatting-em formatting-em-end strikethrough', '*'],
      ['formatting formatting-strikethrough formatting-strikethrough-end strikethrough', '~~'],
      ['formatting formatting-highlight highlight', '=='],
      ['highlight', 'h '],
      ['em formatting formatting-em highlight', '*'],
      ['em highlight', 'i'],
      ['em formatting formatting-em formatting-em-end highlight', '*'],
      ['formatting formatting-highlight formatting-highlight-end highlight', '=='],
    ]);
  });
});

describe('links, embeds, images', () => {
  it('marks wikilinks with and without alias', () => {
    expect(lineTokens('[[Seed list]]')).toEqual([
      ['formatting-link formatting-link-start', '[['],
      ['hmd-internal-link', 'Seed list'],
      ['formatting-link formatting-link-end', ']]'],
    ]);
    expect(lineTokens('[[Seed list#Spring|this year]]')).toEqual([
      ['formatting-link formatting-link-start', '[['],
      ['hmd-internal-link link-has-alias', 'Seed list#Spring'],
      ['hmd-internal-link link-alias-pipe', '|'],
      ['hmd-internal-link link-alias', 'this year'],
      ['formatting-link formatting-link-end', ']]'],
    ]);
    expect(lineTokens('[[Seed list#^b1]]')[1]).toEqual(['hmd-internal-link', 'Seed list#^b1']);
  });

  it('marks embeds', () => {
    expect(lineTokens('![[plot.png]]')).toEqual([
      ['formatting-embed formatting-link formatting-link-start', '![['],
      ['hmd-embed hmd-internal-link', 'plot.png'],
      ['formatting-link formatting-link-end', ']]'],
    ]);
    expect(lineTokens('![[plot.png|120]]')).toEqual([
      ['formatting-embed formatting-link formatting-link-start', '![['],
      ['hmd-embed hmd-internal-link link-has-alias', 'plot.png'],
      ['hmd-embed hmd-internal-link link-alias-pipe', '|'],
      ['hmd-embed hmd-internal-link link-alias', '120'],
      ['formatting-link formatting-link-end', ']]'],
    ]);
  });

  it('marks markdown links, autolinks and bare URLs', () => {
    expect(lineTokens('[docs](https://docs.test/a "tip")')).toEqual([
      ['formatting formatting-link link', '['],
      ['link', 'docs'],
      ['formatting formatting-link link', ']'],
      ['formatting formatting-link-string string url', '('],
      ['string url', 'https://docs.test/a "tip"'],
      ['formatting formatting-link-string string url', ')'],
    ]);
    expect(lineTokens('see <https://docs.test> now')).toEqual([
      ['formatting formatting-link link', '<'],
      ['link url', 'https://docs.test'],
      ['formatting formatting-link link', '>'],
    ]);
    expect(lineTokens('go https://docs.test/x or www.docs.test or mail me@docs.test now')).toEqual([
      ['url', 'https://docs.test/x'],
      ['url', 'www.docs.test'],
      ['url', 'me@docs.test'],
    ]);
    expect(tokenize('https://docs.test/start then text')[0]!.tokens).toEqual([['url', 'https://docs.test/start']]);
  });

  it('marks images', () => {
    expect(lineTokens('![a bee](bee.png)')).toEqual([
      ['formatting formatting-image image image-marker', '!'],
      ['formatting formatting-image image image-alt-text link', '['],
      ['image image-alt-text link', 'a bee'],
      ['formatting formatting-image image image-alt-text link', ']'],
      ['formatting formatting-link-string string url', '('],
      ['string url', 'bee.png'],
      ['formatting formatting-link-string string url', ')'],
    ]);
  });

  it('marks reference-style links', () => {
    expect(lineTokens('[text][label]')).toEqual([
      ['formatting formatting-link link', '['],
      ['link', 'text'],
      ['formatting formatting-link link', ']'],
      ['formatting formatting-link-string hmd-footref2 string url', '['],
      ['hmd-footref2 string url', 'label'],
      ['formatting formatting-link-string hmd-footref2 string url', ']'],
    ]);
    expect(lineTokens('[text][]')).toEqual([
      ['formatting formatting-link hmd-barelink2 link', '['],
      ['hmd-barelink2 link', 'text'],
      ['formatting formatting-link hmd-barelink2 link', ']'],
      ['formatting formatting-link-string string url', '[]'],
    ]);
    expect(lineTokens('a [shortcut] b')[1]).toEqual(['hmd-barelink link', 'shortcut']);
  });
});

describe('footnotes and definitions', () => {
  it('marks references and inline footnotes', () => {
    expect(lineTokens('claim[^src] and ^[an aside]')).toEqual([
      ['footref formatting formatting-link formatting-link-start hmd-barelink', '[^'],
      ['footref hmd-barelink', 'src'],
      ['footref formatting formatting-link formatting-link-end hmd-barelink', ']'],
      ['footref formatting-inline-footnote inline-footnote inline-footnote-start', '^['],
      ['footref inline-footnote', 'an aside'],
      ['footref formatting-inline-footnote inline-footnote inline-footnote-end', ']'],
    ]);
  });

  it('marks definition lines, their continuation and the blank lines after', () => {
    const lines = tokenize('text\n\n[^src]: Where it is from.\n    More of it.\n\n[home]: https://home.test/x "Home"\n\nafter');
    expect(lines[2]).toEqual({
      line: 'HyperMD-footnote',
      tokens: [
        ['formatting formatting-link hmd-barelink hmd-footnote link', '[^'],
        ['hmd-barelink hmd-barelink hmd-footnote hmd-footnote link', 'src'],
        ['formatting formatting-link hmd-barelink hmd-footnote link', ']:'],
      ],
    });
    expect(lines[3]).toEqual({ line: 'HyperMD-footnote', tokens: [] });
    expect(lines[4]).toEqual({ line: 'HyperMD-footnote', tokens: [] });
    expect(lines[5]).toEqual({
      line: 'HyperMD-footnote',
      tokens: [
        ['formatting formatting-link hmd-barelink hmd-footnote link', '['],
        ['hmd-barelink hmd-barelink hmd-footnote hmd-footnote link', 'home'],
        ['formatting formatting-link hmd-barelink hmd-footnote link', ']:'],
        ['hmd-footnote-url url', 'https://home.test/x'],
        ['hmd-footnote-url-title', '"Home"'],
      ],
    });
    expect(lines[6]!.line).toBe('HyperMD-footnote');
    expect(lines[7]).toEqual({ line: '', tokens: [] });
    expect(lines[1]!.line).toBe('');
  });
});

describe('tags', () => {
  it('marks a tag with its id', () => {
    expect(lineTokens('about #herbs today')).toEqual([
      ['formatting formatting-hashtag hashtag hashtag-begin meta tag-herbs', '#'],
      ['hashtag hashtag-end meta tag-herbs', 'herbs'],
    ]);
  });

  it('removes characters outside [A-Za-z0-9_-] from the id', () => {
    expect(lineTokens('#area/north')).toEqual([
      ['formatting formatting-hashtag hashtag hashtag-begin meta tag-areanorth', '#'],
      ['hashtag hashtag-end meta tag-areanorth', 'area/north'],
    ]);
  });

  it('keeps the whole id on # and the piece id on the last piece when the body is split', () => {
    expect(lineTokens('#to-do_soon')).toEqual([
      ['formatting formatting-hashtag hashtag hashtag-begin meta tag-to-do_soon', '#'],
      ['hashtag meta', 'to-do_'],
      ['hashtag hashtag-end meta tag-soon', 'soon'],
    ]);
  });

  it('starts a tag only at line start or after white space, and never for digits only', () => {
    expect(lineTokens('#2024 and word#x and [#x](y)').filter(([cls]) => cls.includes('hashtag'))).toEqual([]);
    expect(lineTokens('#y2024')[0]![0]).toContain('hashtag-begin');
  });
});

describe('math', () => {
  it('marks inline math with stex tokens', () => {
    expect(lineTokens('so $x^2 + 1$ holds')).toEqual([
      ['formatting formatting-math formatting-math-begin keyword math', '$'],
      ['math variable-2', 'x'],
      ['math tag', '^'],
      ['math number', '2'],
      ['math', ' + '],
      ['math number', '1'],
      ['formatting formatting-math formatting-math-end keyword math math-', '$'],
    ]);
  });

  it('marks a block and every one of its lines', () => {
    const lines = tokenize('$$\n\\frac ab\n\nz\n$$\nafter');
    expect(lines.map((entry) => entry.line)).toEqual(['HyperMD-math', 'HyperMD-math', 'HyperMD-math', 'HyperMD-math', 'HyperMD-math', '']);
    expect(lines[0]!.tokens).toEqual([['formatting formatting-math formatting-math-begin keyword math math-block', '$$']]);
    expect(lines[1]!.tokens[0]).toEqual(['math tag', '\\frac']);
    expect(lines[4]!.tokens).toEqual([['formatting formatting-math formatting-math-end keyword math math-', '$$']]);
  });

  it('opens inline math only for a properly closed pair', () => {
    expect(lineTokens('costs $5 and $6 today')).toEqual([]);
    expect(lineTokens('a $ b$ c')).toEqual([]);
    expect(lineTokens('a \\$b\\$ c').map(([cls]) => cls)).toEqual([
      'formatting-escape hmd-escape-backslash',
      'escape hmd-escape-char',
      'formatting-escape hmd-escape-backslash',
      'escape hmd-escape-char',
    ]);
  });

  it('gives the lines of a block inside a quote the lazy quote classes instead', () => {
    const lines = tokenize('> $$\n> a\n> $$');
    expect(lines.map((entry) => entry.line)).toEqual(Array(3).fill('HyperMD-quote HyperMD-quote-1 HyperMD-quote-lazy'));
    expect(lines[1]!.tokens[0]).toEqual(['math', '> ']);
  });
});

describe('comments', () => {
  it('marks an inline comment and what is inside it', () => {
    expect(lineTokens('a %%note [[n]] #t%% b')).toEqual([
      ['comment comment-start formatting', '%%'],
      ['comment', 'note '],
      ['comment formatting-link formatting-link-start', '[['],
      ['comment hmd-internal-link', 'n'],
      ['comment formatting-link formatting-link-end', ']]'],
      ['comment', ' '],
      ['comment formatting formatting-hashtag hashtag hashtag-begin meta tag-t', '#'],
      ['comment hashtag hashtag-end meta tag-t', 't'],
      ['comment comment-end formatting', '%%'],
    ]);
  });

  it('carries a block comment over lines, blank ones included', () => {
    const lines = tokenize('%%\nhidden\n\nstill\n%%\nshown');
    expect(lines[0]!.tokens).toEqual([['comment comment-start formatting', '%%']]);
    expect(lines[1]!.tokens).toEqual([['comment', 'hidden']]);
    expect(lines[3]!.tokens).toEqual([['comment', 'still']]);
    expect(lines[4]!.tokens).toEqual([['comment comment-end formatting', '%%']]);
    expect(lines[5]!.tokens).toEqual([]);
  });
});

describe('HTML', () => {
  it('marks the first and last bracket of an inline run', () => {
    expect(lineTokens('x <span class="k">y</span> z <br> w')).toEqual([
      ['bracket hmd-html-begin tag', '<'],
      ['tag', 'span'],
      ['attribute', 'class'],
      ['string', '"k"'],
      ['bracket tag', '>'],
      ['bracket tag', '</'],
      ['tag', 'span'],
      ['bracket hmd-html-end tag', '>'],
      ['bracket hmd-html-begin tag', '<'],
      ['tag', 'br'],
      ['bracket hmd-html-end tag', '>'],
    ]);
  });

  it('keeps a block open over lines and leaves markdown inside it alone', () => {
    const lines = tokenize('<div id="a">\n**not bold**\n</div>\nafter **bold**');
    expect(lines[0]!.tokens[0]).toEqual(['bracket hmd-html-begin tag', '<']);
    expect(lines[1]!.tokens).toEqual([]);
    expect(lines[2]!.tokens).toEqual([
      ['bracket tag', '</'],
      ['tag', 'div'],
      ['bracket hmd-html-end tag', '>'],
    ]);
    expect(lines[3]!.tokens[0]).toEqual(['formatting formatting-strong strong', '**']);
  });

  it('marks comments, CDATA and processing instructions that start a line', () => {
    expect(lineTokens('<!-- quiet -->')).toEqual([['comment', '<!-- quiet -->']]);
    expect(lineTokens('<![CDATA[ raw ]]>')).toEqual([['atom', '<![CDATA[ raw ]]>']]);
    expect(lineTokens('<?proc run ?>')).toEqual([
      ['hmd-html-begin meta', '<?proc'],
      ['hmd-html-end meta', 'run ?>'],
    ]);
  });
});

describe('blockquotes and callouts', () => {
  it('marks every marker with its depth', () => {
    const lines = tokenize('> one\n>> two **b**\nlazy');
    expect(lines[0]).toEqual({
      line: 'HyperMD-quote HyperMD-quote-1',
      tokens: [
        ['formatting formatting-quote formatting-quote-1 quote quote-1', '> '],
        ['quote quote-1', 'one'],
      ],
    });
    expect(lines[1]).toEqual({
      line: 'HyperMD-quote HyperMD-quote-2',
      tokens: [
        ['formatting formatting-quote formatting-quote-1 quote quote-1', '>'],
        ['formatting formatting-quote formatting-quote-2 quote quote-2', '> '],
        ['quote quote-2', 'two '],
        ['formatting formatting-strong quote quote-2 strong', '**'],
        ['quote quote-2 strong', 'b'],
        ['formatting formatting-strong formatting-strong-end quote quote-2 strong', '**'],
      ],
    });
    expect(lines[2]).toEqual({ line: 'HyperMD-quote HyperMD-quote-2 HyperMD-quote-lazy', tokens: [['quote quote-2', 'lazy']] });
  });

  it('makes the callout marker, fold mark included, part of the quote marker', () => {
    const lines = tokenize('> [!tip] Water early\n> body\n\n> [!faq]- Folded\n\n> plain\n> [!note] not first');
    expect(lines[0]).toEqual({
      line: 'HyperMD-callout HyperMD-quote HyperMD-quote-1',
      tokens: [
        ['formatting formatting-quote formatting-quote-1 hmd-callout quote quote-1', '> [!tip] '],
        ['quote quote-1', 'Water early'],
      ],
    });
    expect(lines[1]!.line).toBe('HyperMD-quote HyperMD-quote-1');
    expect(lines[3]!.tokens[0]).toEqual(['formatting formatting-quote formatting-quote-1 hmd-callout quote quote-1', '> [!faq]- ']);
    expect(lines[6]!.line).toBe('HyperMD-quote HyperMD-quote-1');
    expect(lines[6]!.tokens[0]).toEqual(['formatting formatting-quote formatting-quote-1 quote quote-1', '> ']);
  });

  it('tokenizes fenced code inside a quote as inline code without code-block line classes', () => {
    const lines = tokenize('> ```sh\n> ls -a\n> ```\n> after');
    expect(lines.map((entry) => entry.line)).toEqual(Array(4).fill('HyperMD-quote HyperMD-quote-1'));
    expect(lines[0]!.tokens[1]).toEqual(['inline-code quote quote-1', '```sh']);
    expect(lines[1]!.tokens[1]).toEqual(['inline-code quote quote-1', 'ls -a']);
    expect(lines[2]!.tokens[1]).toEqual(['inline-code quote quote-1', '```']);
    expect(lines[3]!.tokens[1]).toEqual(['quote quote-1', 'after']);
  });
});

describe('lists and tasks', () => {
  it('cycles list-1..3 while the line class keeps counting', () => {
    const doc = ['- a', '    - b', '        - c', '            - d', '                - e'].join('\n');
    const lines = tokenize(doc);
    expect(lines.map((entry) => entry.line)).toEqual([1, 2, 3, 4, 5].map((d) => `HyperMD-list-line HyperMD-list-line-${d}`));
    expect(lines[0]!.tokens).toEqual([
      ['formatting formatting-list formatting-list-ul list-1', '- '],
      ['list-1', 'a'],
    ]);
    expect(lines[3]!.tokens).toEqual([
      ['hmd-list-indent hmd-list-indent-3', '            '],
      ['formatting formatting-list formatting-list-ul list-1', '- '],
      ['list-1', 'd'],
    ]);
    expect(lines[4]!.tokens[1]).toEqual(['formatting formatting-list formatting-list-ul list-2', '- ']);
  });

  it('marks ordered markers and the other bullet characters', () => {
    expect(lineTokens('1. first')[0]).toEqual(['formatting formatting-list formatting-list-ol list-1', '1. ']);
    expect(lineTokens('7) seventh')[0]).toEqual(['formatting formatting-list formatting-list-ol list-1', '7) ']);
    expect(lineTokens('* star')[0]).toEqual(['formatting formatting-list formatting-list-ul list-1', '* ']);
    expect(lineTokens('+ plus')[0]).toEqual(['formatting formatting-list formatting-list-ul list-1', '+ ']);
  });

  it('marks task markers of any character, without the following space', () => {
    const lines = tokenize('- [ ] open\n- [x] done\n- [X] done\n- [/] half\n- [?] unsure');
    expect(lines.map((entry) => entry.line)).toEqual(Array(5).fill('HyperMD-list-line HyperMD-list-line-1 HyperMD-task-line'));
    expect(lines[0]!.tokens).toEqual([
      ['formatting formatting-list formatting-list-ul list-1', '- '],
      ['formatting formatting-task meta', '[ ]'],
      ['list-1', ' open'],
    ]);
    for (const [index, marker] of [[1, '[x]'], [2, '[X]'], [3, '[/]'], [4, '[?]']] as const) {
      expect(lines[index]!.tokens[1]).toEqual(['formatting formatting-task property', marker]);
    }
  });

  it('marks an indented continuation line with nobullet', () => {
    const lines = tokenize('- item\n    more of it');
    expect(lines[1]).toEqual({
      line: 'HyperMD-list-line HyperMD-list-line-1 HyperMD-list-line-nobullet',
      tokens: [
        ['hmd-list-indent hmd-list-indent-1', '    '],
        ['list-1', 'more of it'],
      ],
    });
  });

  it('gives a heading inside a list item the plain heading marker', () => {
    expect(tokenize('- # Title')[0]).toEqual({
      line: 'HyperMD-list-line HyperMD-list-line-1',
      tokens: [
        ['formatting formatting-list formatting-list-ul list-1', '- '],
        ['formatting formatting-header formatting-header-1 header header-1', '# '],
        ['header header-1 list-1', 'Title'],
      ],
    });
  });

  it('adds the list context to inline tokens', () => {
    expect(lineTokens('- see [[Map]]').slice(2)).toEqual([
      ['formatting-link formatting-link-start list-1', '[['],
      ['hmd-internal-link list-1', 'Map'],
      ['formatting-link formatting-link-end list-1', ']]'],
    ]);
  });
});

describe('code', () => {
  it('marks a fenced block with an inner mode', () => {
    const lines = tokenize('```js\nlet n = 1; // c\n\n```\nafter');
    expect(lines[0]).toEqual({
      line: 'HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg',
      tokens: [['formatting formatting-code-block hmd-codeblock', '```js']],
    });
    expect(lines[1]).toEqual({
      line: 'HyperMD-codeblock HyperMD-codeblock-bg',
      tokens: [
        ['hmd-codeblock keyword', 'let'],
        ['hmd-codeblock', ' '],
        ['def hmd-codeblock', 'n'],
        ['hmd-codeblock', ' '],
        ['hmd-codeblock operator', '='],
        ['hmd-codeblock', ' '],
        ['hmd-codeblock number', '1'],
        ['hmd-codeblock', '; '],
        ['comment hmd-codeblock', '// c'],
      ],
    });
    expect(lines[2]!.line).toBe('HyperMD-codeblock HyperMD-codeblock-bg');
    expect(lines[3]).toEqual({
      line: 'HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg',
      tokens: [['formatting formatting-code-block hmd-codeblock', '```']],
    });
    expect(lines[4]!.line).toBe('');
  });

  it('marks a block without or with an unknown language, and tilde fences', () => {
    expect(tokenize('```\nplain\n```')[1]!.tokens).toEqual([['hmd-codeblock', 'plain']]);
    expect(tokenize('```no-such-lang\nplain\n```')[1]!.tokens).toEqual([['hmd-codeblock', 'plain']]);
    const tilde = tokenize('~~~\nplain\n~~~');
    expect(tilde[0]!.tokens).toEqual([['formatting formatting-code-block hmd-codeblock', '~~~']]);
    expect(tilde[2]!.line).toBe('HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg');
  });

  it('adds the list classes to a block inside a list item', () => {
    const lines = tokenize('- item:\n    ```js\n    let k;\n    ```');
    expect(lines[1]).toEqual({
      line: 'HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg HyperMD-list-line HyperMD-list-line-1 HyperMD-list-line-nobullet',
      tokens: [
        ['hmd-list-indent hmd-list-indent-1', '    '],
        ['formatting formatting-code-block hmd-codeblock list-1', '```js'],
      ],
    });
    expect(lines[2]!.line).toBe('HyperMD-codeblock HyperMD-codeblock-bg HyperMD-list-line HyperMD-list-line-nobullet');
    expect(lines[2]!.tokens.slice(0, 2)).toEqual([
      ['hmd-codeblock', '    '],
      ['hmd-codeblock keyword', 'let'],
    ]);
    expect(lines[3]).toEqual({
      line: 'HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg HyperMD-list-line HyperMD-list-line-nobullet',
      tokens: [['formatting formatting-code-block hmd-codeblock list-1', '    ```']],
    });
  });

  it('marks indented code', () => {
    expect(tokenize('para\n\n    raw text')[2]).toEqual({ line: '', tokens: [['hmd-indented-code inline-code', 'raw text']] });
  });

  it('highlights a fence with a mode a plugin defined under that name', () => {
    const CM = getLegacyCodeMirror();
    CM.defineMode('probe-lang', () => ({ token: (stream: { skipToEnd(): void }) => (stream.skipToEnd(), 'atom') }));
    try {
      expect(tokenize('```probe-lang\nanything\n```')[1]!.tokens).toEqual([['atom hmd-codeblock', 'anything']]);
    } finally {
      delete (CM.modes as Record<string, unknown>)['probe-lang'];
    }
  });
});

describe('tables, rules, block ids', () => {
  it('marks a table with leading pipes', () => {
    const lines = tokenize('| Herb | Sun | Soil |\n|:--|:-:|--:|\n| Mint | **low** | wet |\nafter');
    expect(lines.map((entry) => entry.line)).toEqual([
      'HyperMD-table-2 HyperMD-table-row HyperMD-table-row-0',
      'HyperMD-table-2 HyperMD-table-row HyperMD-table-row-1',
      'HyperMD-table-2 HyperMD-table-row HyperMD-table-row-2',
      '',
    ]);
    expect(lines[0]!.tokens).toEqual([
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
      ['hmd-table-sep hmd-table-sep-0', '|'],
      ['hmd-table-sep hmd-table-sep-1', '|'],
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
    ]);
    expect(lines[2]!.tokens).toEqual([
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
      ['hmd-table-sep hmd-table-sep-0', '|'],
      ['formatting formatting-strong strong', '**'],
      ['strong', 'low'],
      ['formatting formatting-strong formatting-strong-end strong', '**'],
      ['hmd-table-sep hmd-table-sep-1', '|'],
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
    ]);
  });

  it('marks a table without leading pipes', () => {
    const lines = tokenize('Herb | Sun\n--- | ---:\nMint | low');
    expect(lines.map((entry) => entry.line)).toEqual([0, 1, 2].map((r) => `HyperMD-table-1 HyperMD-table-row HyperMD-table-row-${r}`));
    expect(lines[0]!.tokens).toEqual([['hmd-table-sep hmd-table-sep-0', '|']]);
  });

  it('needs a delimiter row and keeps an escaped pipe inside its cell', () => {
    expect(tokenize('| a | b |\n| c | d |')[0]!.line).toBe('');
    expect(tokenize('| a | b |\n|---|---|\n| c \\| d | e |')[2]!.tokens).toEqual([
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
      ['formatting-escape hmd-escape-backslash', '\\'],
      ['escape hmd-escape-char', '|'],
      ['hmd-table-sep hmd-table-sep-0', '|'],
      ['hmd-table-sep hmd-table-sep-dummy', '|'],
    ]);
  });

  it('marks thematic breaks', () => {
    for (const rule of ['---', '***', '___', '* * *']) {
      expect(tokenize(`text\n\n${rule}`)[2]).toEqual({ line: 'HyperMD-hr HyperMD-hr-bg', tokens: [['hr', rule]] });
    }
  });

  it('marks a block id at the end of a line', () => {
    expect(lineTokens('A claim ^claim-1')).toEqual([['blockid', '^claim-1']]);
    expect(lineTokens('- item ^li-1').at(-1)).toEqual(['blockid', '^li-1']);
    expect(lineTokens('2^10 is big')).toEqual([]);
  });
});

describe('language variants', () => {
  it('turns block constructs off for the inline-only variant', () => {
    const inlineOnly = {
      front_matter: false,
      table: false,
      fencedCodeBlockHighlighting: false,
      taskLists: false,
      headers: false,
      blockquotes: false,
      indentedCode: false,
      lists: false,
      hr: false,
      blockId: false,
    };
    const doc = '---\n# h\n- l\n> q\n    code\n**b** #t [[x]] ^id';
    const lines = tokenize(doc, inlineOnly);
    expect(lines.slice(0, 5).every((entry) => entry.line === '' && entry.tokens.length === 0)).toBe(true);
    expect(lines[5]!.tokens.map(([cls]) => cls)).toEqual([
      'formatting formatting-strong strong',
      'strong',
      'formatting formatting-strong formatting-strong-end strong',
      'formatting formatting-hashtag hashtag hashtag-begin meta tag-t',
      'hashtag hashtag-end meta tag-t',
      'formatting-link formatting-link-start',
      'hmd-internal-link',
      'formatting-link formatting-link-end',
    ]);
  });

  it('keeps line classes for every line of a long document (chunked parsing)', () => {
    const doc = Array.from({ length: 400 }, (_, i) => (i % 2 ? `- item ${i}` : `## Section ${i}`)).join('\n');
    const classes = lineClasses(doc);
    expect(classes.filter((c) => c === 'HyperMD-header HyperMD-header-2')).toHaveLength(200);
    expect(classes.filter((c) => c === 'HyperMD-list-line HyperMD-list-line-1')).toHaveLength(200);
  });
});
