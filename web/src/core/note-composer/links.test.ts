import { describe, expect, it } from 'vitest';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { applyEdits, fateOf, followEdits, headingSectionAt, isHeadingLine, movedText, retargetOriginal, type MoveContext } from './links';

const SOURCE = 'Notes/Source.md';
const TARGET = 'Notes/Alpha.md';

function context(text: string, from: number, to: number, contentFrom: number = from): MoveContext {
  return {
    text,
    cache: extractMetadata(text),
    from,
    to,
    contentFrom,
    sourcePath: SOURCE,
    targetPath: TARGET,
    pointsToSource: (linkpath) => ['source', 'notes/source', 'source.md', 'notes/source.md'].includes(linkpath.toLowerCase()),
    linktext: (toPath, _fromPath, wikilink) => {
      const name = toPath.slice(toPath.lastIndexOf('/') + 1);
      return wikilink ? name.replace(/\.md$/, '') : name;
    },
  };
}

describe('rewriting the target of a written link', () => {
  it('keeps alias, embed marker and an escaped pipe of a wikilink', () => {
    expect(retargetOriginal('[[Old]]', 'New#H')).toBe('[[New#H]]');
    expect(retargetOriginal('[[Old#H|shown]]', 'New#H')).toBe('[[New#H|shown]]');
    expect(retargetOriginal('![[Old#^b]]', 'New#^b')).toBe('![[New#^b]]');
    expect(retargetOriginal('[[Old\\|in a table]]', 'New')).toBe('[[New\\|in a table]]');
  });

  it('keeps label, title and angle brackets of a Markdown link and encodes the destination', () => {
    expect(retargetOriginal('[label](Old.md#H)', 'New note.md#H')).toBe('[label](New%20note.md#H)');
    expect(retargetOriginal('[a [nested] label](Old.md "Title")', 'New.md')).toBe('[a [nested] label](New.md "Title")');
    expect(retargetOriginal('![alt](<Old note.md>)', 'New note.md')).toBe('![alt](<New note.md>)');
    expect(retargetOriginal('not a link', 'New')).toBeNull();
  });
});

describe('the section of a heading', () => {
  const text = '# Top\nintro\n\n## Alpha\na1\n\n### Deep\nd1\n\n## Beta\nb1\n';
  const cache = extractMetadata(text);

  it('runs to the next heading of the same or a higher level and includes deeper ones', () => {
    const section = headingSectionAt(text, cache, text.indexOf('## Alpha') + 4)!;
    expect(text.slice(section.from, section.to)).toBe('## Alpha\na1\n\n### Deep\nd1\n\n');
    expect(text.slice(section.contentFrom, section.to)).toBe('a1\n\n### Deep\nd1\n\n');
    expect(section.heading).toBe('Alpha');
    expect(section.level).toBe(2);
  });

  it('is found from anywhere inside it, and the last section runs to the end of the note', () => {
    expect(headingSectionAt(text, cache, text.indexOf('d1'))!.heading).toBe('Deep');
    const last = headingSectionAt(text, cache, text.indexOf('b1'))!;
    expect(text.slice(last.from, last.to)).toBe('## Beta\nb1\n');
    expect(headingSectionAt('no headings here', extractMetadata('no headings here'), 3)).toBeNull();
  });

  it('knows a heading line from any other line', () => {
    expect(isHeadingLine(text, cache, text.indexOf('## Alpha'))).toBe(true);
    expect(isHeadingLine(text, cache, text.indexOf('## Alpha') + 8)).toBe(true);
    expect(isHeadingLine(text, cache, text.indexOf('a1'))).toBe(false);
  });
});

describe('links when a piece of a note moves (note composer)', () => {
  const text = [
    '# Top',
    'See [[#Alpha]], [[#Deep|deep]] and [[#Beta]]. Block: [[#^keep]] and [[Source#^gone]].',
    '',
    '## Alpha',
    'Back to [[#Top]] and [[#Beta]]; down to [[#Deep]]; self [[Source#Alpha]]. Other [[Elsewhere#Alpha]].',
    'A moved block ^gone',
    '',
    '### Deep',
    'deep text',
    '',
    '## Beta',
    'A kept block ^keep',
    '',
  ].join('\n');
  const from = text.indexOf('## Alpha');
  const to = text.indexOf('## Beta');
  const contentFrom = text.indexOf('Back to');

  it('tells what stays, what moves and what becomes the title', () => {
    const ctx = context(text, from, to, contentFrom);
    expect(fateOf(ctx, '#Top')).toBe('stays');
    expect(fateOf(ctx, '#Beta')).toBe('stays');
    expect(fateOf(ctx, '#^keep')).toBe('stays');
    expect(fateOf(ctx, '#Alpha')).toBe('title');
    expect(fateOf(ctx, '#Deep')).toBe('moves');
    expect(fateOf(ctx, '#Alpha#Deep')).toBe('moves');
    expect(fateOf(ctx, '#^gone')).toBe('moves');
    expect(fateOf(ctx, '#No such heading')).toBe('stays');
    // With the heading line moving along, the heading is an ordinary moved anchor.
    expect(fateOf(context(text, from, to), '#Alpha')).toBe('moves');
  });

  it('rewrites the moved text for its new home', () => {
    expect(movedText(context(text, from, to, contentFrom))).toBe(
      [
        'Back to [[Source#Top]] and [[Source#Beta]]; down to [[#Deep]]; self [[Alpha]]. Other [[Elsewhere#Alpha]].',
        'A moved block ^gone',
        '',
        '### Deep',
        'deep text',
        '',
        '',
      ].join('\n'),
    );
    // Heading kept (appended to an existing note): the explicit self link becomes a same-note link.
    expect(movedText(context(text, from, to)).split('\n')[1]).toContain('self [[#Alpha]].');
  });

  it('makes the links that stay behind follow what moved', () => {
    const ctx = context(text, from, to, contentFrom);
    const kept = applyEdits(text, followEdits(ctx, SOURCE, text, ctx.cache));
    expect(kept.split('\n')[1]).toBe('See [[Alpha]], [[Alpha#Deep|deep]] and [[#Beta]]. Block: [[#^keep]] and [[Alpha#^gone]].');
    // Nothing inside the range is touched: it is replaced as a whole.
    expect(kept.slice(kept.indexOf('## Alpha'), kept.indexOf('## Beta'))).toBe(text.slice(from, to));
  });

  it('makes links in other notes follow, and leaves the rest alone', () => {
    const ctx = context(text, from, to, contentFrom);
    const other = 'To [[Source#Alpha]], [[Source#Deep|d]], [md](Source.md#^gone), [[Source#Beta]], [[Source]], [[#Alpha]], [[Elsewhere#Alpha]].';
    expect(applyEdits(other, followEdits(ctx, 'Other.md', other, extractMetadata(other)))).toBe(
      'To [[Alpha]], [[Alpha#Deep|d]], [md](Alpha.md#^gone), [[Source#Beta]], [[Source]], [[#Alpha]], [[Elsewhere#Alpha]].',
    );
  });

  it('handles a plain selection: only block ids and headings inside it move', () => {
    const start = text.indexOf('A moved block');
    const end = start + 'A moved block ^gone\n'.length;
    const ctx = context(text, start, end);
    expect(movedText(ctx)).toBe('A moved block ^gone\n');
    const kept = applyEdits(text, followEdits(ctx, SOURCE, text, ctx.cache));
    expect(kept.split('\n')[1]).toBe('See [[#Alpha]], [[#Deep|deep]] and [[#Beta]]. Block: [[#^keep]] and [[Alpha#^gone]].');
  });
});
