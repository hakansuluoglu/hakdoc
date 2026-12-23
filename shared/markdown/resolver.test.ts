/** Link resolution and generation: design/compat/vault-format.md sections 3.2-3.5 and markdown.md 6.3. */
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { LinkResolver, fileToLinktext, generateMarkdownLink, resolveNoteLinks } from './resolver.ts';

/** The fixture vault of vault-format.md 3.3. The hidden folder is not part of the tree, so it is not indexed. */
const VAULT = [
  'Home.md',
  'Notes/Alpha.md',
  'Notes/Beta.md',
  'A/Target.md',
  'B/Target.md',
  'A/Source.md',
  'B/Source.md',
  'C1/Readme.md',
  'C2/readme.md',
  'Notes/Deep/Space Name.md',
  'Notes/Deep/Deeper/Leaf.md',
  'assets/pic.png',
  'assets/doc.pdf',
  'Board.canvas',
  'data.xyz',
  'Templates/T1.md',
];

const vault = new LinkResolver(VAULT);

describe('LinkResolver.resolve (getFirstLinkpathDest)', () => {
  const rows: Array<[string[], string, string | null]> = [
    [['Alpha', 'alpha', 'ALPHA.MD', 'Alpha.md'], 'Home.md', 'Notes/Alpha.md'],
    [['Notes/Alpha', 'notes/alpha', '/Notes/Alpha'], 'Home.md', 'Notes/Alpha.md'],
    [['/Alpha'], 'Home.md', null],
    [['Alfa'], 'Home.md', null],
    [['Target'], 'A/Source.md', 'A/Target.md'],
    [['Target'], 'B/Source.md', 'B/Target.md'],
    [['A/Target', '/A/Target', '../A/Target', './../A/Target'], 'B/Source.md', 'A/Target.md'],
    [['./Target'], 'B/Source.md', 'B/Target.md'],
    [['../Target'], 'Notes/Deep/Space Name.md', null],
    [['readme'], 'C1/x.md', 'C1/Readme.md'],
    [['readme'], 'C2/x.md', 'C2/readme.md'],
    [['C2/readme'], 'Home.md', 'C2/readme.md'],
    [['pic.png', 'assets/pic.png'], 'Home.md', 'assets/pic.png'],
    [['pic', 'doc', 'Board', 'data'], 'Home.md', null],
    [['doc.pdf'], 'Home.md', 'assets/doc.pdf'],
    [['Board.canvas'], 'Home.md', 'Board.canvas'],
    [['data.xyz'], 'Home.md', 'data.xyz'],
    [['Space Name'], 'Home.md', 'Notes/Deep/Space Name.md'],
    [['Leaf', 'Leaf.md', 'Deeper/Leaf', 'Deep/Deeper/Leaf'], 'Home.md', 'Notes/Deep/Deeper/Leaf.md'],
    [['eep/Deeper/Leaf', 'er/Leaf'], 'Home.md', 'Notes/Deep/Deeper/Leaf.md'],
    [[''], 'Home.md', 'Home.md'],
    [[''], 'Nope.md', null],
    [['Alpha.', 'Notes/', 'Nope'], 'Home.md', null],
    [['Alpha#Heading Two'], 'Home.md', null],
    [['secret'], '.hidden/x.md', null],
  ];

  for (const [linkpaths, source, expected] of rows) {
    for (const linkpath of linkpaths) {
      it(`${JSON.stringify(linkpath)} from ${source} -> ${String(expected)}`, () => {
        expect(vault.resolve(linkpath, source)).toBe(expected);
      });
    }
  }

  it('ranks the second candidate behind the same-folder one', () => {
    expect(vault.candidates('Target', 'A/Source.md')).toStrictEqual(['A/Target.md', 'B/Target.md']);
    expect(vault.candidates('Target', 'B/Source.md')).toStrictEqual(['B/Target.md', 'A/Target.md']);
  });

  it('breaks a tie between equally long paths lexicographically, whatever the insertion order', () => {
    for (const source of ['Home.md', 'Notes/Beta.md', '']) {
      expect(vault.candidates('Target', source)).toStrictEqual(['A/Target.md', 'B/Target.md']);
    }
    const reversed = new LinkResolver([...VAULT].reverse());
    expect(reversed.candidates('Target', 'Home.md')).toStrictEqual(['A/Target.md', 'B/Target.md']);
  });

  it('does not need the source file to exist; only its folder matters', () => {
    expect(vault.resolve('Target', 'B/not-there.md')).toBe('B/Target.md');
  });

  it('finds a dotted name without its .md extension (bundle-only rule)', () => {
    expect(new LinkResolver(['Note.v2.md']).resolve('Note.v2', 'Home.md')).toBe('Note.v2.md');
  });

  it('prefers the source folder by plain string prefix, descendants and look-alikes included', () => {
    const index = new LinkResolver(['A/x/Same.md', 'Archive/Same.md', 'B/Same.md']);
    expect(index.candidates('Same', 'A/note.md')).toStrictEqual(['A/x/Same.md', 'Archive/Same.md', 'B/Same.md']);
  });
});

describe('ranking with duplicate names (markdown.md 6.3)', () => {
  const dup = new LinkResolver(['dup/a/Same.md', 'dup/a/deep/Same.md', 'dup/b/Same.md', 'dup/zz/Same.md', 'root.md']);

  it('orders by path length from a root note', () => {
    expect(dup.candidates('Same', 'root.md')).toStrictEqual([
      'dup/a/Same.md',
      'dup/b/Same.md',
      'dup/zz/Same.md',
      'dup/a/deep/Same.md',
    ]);
  });

  it('puts the source folder and its descendants first', () => {
    expect(dup.candidates('Same', 'dup/b/src.md')).toStrictEqual([
      'dup/b/Same.md',
      'dup/a/Same.md',
      'dup/zz/Same.md',
      'dup/a/deep/Same.md',
    ]);
    expect(dup.candidates('Same', 'dup/a/x.md')).toStrictEqual([
      'dup/a/Same.md',
      'dup/a/deep/Same.md',
      'dup/b/Same.md',
      'dup/zz/Same.md',
    ]);
  });

  it('matches a partial path by suffix', () => {
    expect(dup.candidates('a/Same', 'root.md')).toStrictEqual(['dup/a/Same.md']);
  });

  it('lets a root-level file win outright from any folder', () => {
    const withRoot = dup.clone();
    withRoot.add('Same.md');
    for (const source of ['root.md', 'dup/b/src.md', 'dup/a/deep/x.md']) {
      expect(withRoot.candidates('Same', source)).toStrictEqual(['Same.md']);
    }
  });
});

describe('resolution observed in the Markdown study', () => {
  const index = new LinkResolver(['Target Note.md', 'folder/Deep Note.md', 'folder/src.md', 'pixel.png']);

  it.each(['Target Note', 'target note', 'Target Note.md', 'Deep Note', 'folder/Deep Note', '/Target Note'])('%s resolves', (link) => {
    expect(index.resolve(link, 'note.md')).not.toBeNull();
  });

  it('resolves ../ from a folder and not ./ to a file that is elsewhere', () => {
    expect(index.resolve('../Target Note', 'folder/src.md')).toBe('Target Note.md');
    expect(index.resolve('./Target Note', 'folder/src.md')).toBeNull();
  });

  it('does not find an attachment without its extension', () => {
    expect(index.resolve('pixel', 'note.md')).toBeNull();
  });
});

describe('LinkResolver bookkeeping', () => {
  it('adds, removes and renames paths', () => {
    const index = new LinkResolver(['a/One.md']);
    expect(index.size).toBe(1);
    index.add('a/One.md');
    expect(index.size).toBe(1);
    index.add('b/Two.md');
    index.rename('a/One.md', 'c/Uno.md');
    expect(index.has('a/One.md')).toBe(false);
    expect(index.resolve('One', '')).toBeNull();
    expect(index.resolve('uno', '')).toBe('c/Uno.md');
    index.remove('b/Two.md');
    index.remove('b/Two.md');
    expect([...index.all()]).toStrictEqual(['c/Uno.md']);
    const copy = index.clone();
    index.clear();
    expect(index.size).toBe(0);
    expect(copy.resolve('Uno', '')).toBe('c/Uno.md');
  });
});

describe('fileToLinktext', () => {
  it('shortest: bare name when it resolves to exactly this file, otherwise the full path', () => {
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'Home.md')).toBe('Alpha');
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'Home.md', false)).toBe('Alpha.md');
    expect(fileToLinktext(vault, 'A/Target.md', 'A/Source.md')).toBe('A/Target');
    expect(fileToLinktext(vault, 'A/Target.md', 'Home.md')).toBe('A/Target');
    expect(fileToLinktext(vault, 'C1/Readme.md', 'Home.md')).toBe('C1/Readme');
  });

  it('always keeps the extension of non-Markdown files', () => {
    expect(fileToLinktext(vault, 'assets/pic.png', 'Home.md')).toBe('pic.png');
    expect(fileToLinktext(vault, 'Board.canvas', 'Notes/Beta.md')).toBe('Board.canvas');
    expect(fileToLinktext(vault, 'assets/pic.png', 'Home.md', true, 'absolute')).toBe('assets/pic.png');
  });

  it('relative: path from the source folder without a ./ prefix', () => {
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'Notes/Deep/Space Name.md', true, 'relative')).toBe('../Alpha');
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'Home.md', true, 'relative')).toBe('Notes/Alpha');
    expect(fileToLinktext(vault, 'Notes/Beta.md', 'Notes/Alpha.md', true, 'relative')).toBe('Beta');
    expect(fileToLinktext(vault, 'A/Target.md', 'Notes/Beta.md', false, 'relative')).toBe('../A/Target.md');
    expect(fileToLinktext(vault, 'Home.md', 'Notes/Deep/Deeper/Leaf.md', true, 'relative')).toBe('../../../Home');
  });

  it('absolute: the vault path', () => {
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'A/Source.md', true, 'absolute')).toBe('Notes/Alpha');
    expect(fileToLinktext(vault, 'Notes/Alpha.md', 'A/Source.md', false, 'absolute')).toBe('Notes/Alpha.md');
  });
});

describe('generateMarkdownLink', () => {
  const md = { useMarkdownLinks: true };

  it('wikilinks, shortest', () => {
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'Home.md')).toBe('[[Alpha]]');
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'Home.md', '#Heading Two', 'Alias X')).toBe('[[Alpha#Heading Two|Alias X]]');
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'Home.md', '', 'alpha')).toBe('[[alpha]]');
    expect(generateMarkdownLink(vault, 'Home.md', 'Home.md', '#Home')).toBe('[[#Home]]');
    expect(generateMarkdownLink(vault, 'assets/pic.png', 'Home.md', '', '100')).toBe('[[pic.png|100]]');
    expect(generateMarkdownLink(vault, 'A/Target.md', 'Home.md')).toBe('[[A/Target]]');
    expect(generateMarkdownLink(vault, 'A/Target.md', 'A/Source.md')).toBe('[[A/Target]]');
  });

  it('wikilinks, relative and absolute', () => {
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'Notes/Deep/Space Name.md', '', '', { newLinkFormat: 'relative' })).toBe(
      '[[../Alpha]]',
    );
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'A/Source.md', '', '', { newLinkFormat: 'absolute' })).toBe('[[Notes/Alpha]]');
  });

  it('Markdown links', () => {
    expect(generateMarkdownLink(vault, 'Notes/Alpha.md', 'Home.md', '', '', md)).toBe('[Alpha](Alpha.md)');
    expect(generateMarkdownLink(vault, 'Notes/Deep/Space Name.md', 'Home.md', '#Heading Two', 'Alias X', md)).toBe(
      '[Alias X](Space%20Name.md#Heading%20Two)',
    );
    expect(generateMarkdownLink(vault, 'assets/pic.png', 'Home.md', '', '', md)).toBe('[](pic.png)');
    expect(generateMarkdownLink(vault, 'Home.md', 'Home.md', '#Home', '', md)).toBe('[Home](#Home)');
    expect(generateMarkdownLink(vault, 'A/Target.md', 'Notes/Beta.md', '', '', { ...md, newLinkFormat: 'relative' })).toBe(
      '[Target](../A/Target.md)',
    );
  });

  it('round-trips: a generated link resolves back to the file', () => {
    for (const source of ['Home.md', 'A/Source.md', 'Notes/Deep/Space Name.md']) {
      for (const path of VAULT) {
        for (const format of ['shortest', 'relative', 'absolute'] as const) {
          const wiki = fileToLinktext(vault, path, source, true, format);
          expect(vault.resolve(wiki, source), `${wiki} from ${source}`).toBe(path);
        }
      }
    }
  });
});

describe('resolveNoteLinks', () => {
  it('counts links, embeds and frontmatter links per destination and ignores subpaths', () => {
    const cache = extractMetadata(
      '---\nrel: "[[alpha]]"\n---\n[[Alpha]] [[ALPHA#H|x]] ![[pic.png]] [[Nope]] [[Nope#x|alias]] [up](../outside.md) [[#Local]]\n',
    );
    expect(resolveNoteLinks(vault, cache, 'Home.md')).toStrictEqual({
      resolved: { 'Notes/Alpha.md': 3, 'assets/pic.png': 1, 'Home.md': 1 },
      unresolved: { Nope: 2, '../outside': 1 },
    });
  });
});

describe('resolveNoteLinks with targets named like Object members', () => {
  it('counts them like any other name', () => {
    const resolver = new LinkResolver();
    resolver.add('toString.md');
    const links = resolveNoteLinks(resolver, extractMetadata('[[constructor]] [[constructor]] [[toString]]'), 'Home.md');
    expect(links.unresolved).toEqual({ constructor: 2 });
    expect(links.resolved).toEqual({ 'toString.md': 1 });
  });
});
