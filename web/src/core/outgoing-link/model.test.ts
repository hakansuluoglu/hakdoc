import { describe, expect, it } from 'vitest';
import { collectOutgoing, firstWord, lineNumbers, outgoingSignature, wordsOf } from './model';

const files: Record<string, string> = { Roadmap: 'Projects/Roadmap.md', 'Markdown Tour': 'Markdown Tour.md', 'markdown tour': 'Markdown Tour.md' };
const resolve = (linkpath: string): string | null => files[linkpath] ?? null;

describe('outgoing links', () => {
  it('lists each target once, resolved ones first, in the order of first appearance', () => {
    const links = collectOutgoing(
      [{ link: 'Unwritten Note' }, { link: 'Roadmap' }, { link: 'Markdown Tour#Callouts' }, { link: 'markdown tour#^quote' }, { link: 'unwritten note' }, { link: '#Local heading' }],
      resolve,
    );
    expect(links).toEqual([
      { key: 'Projects/Roadmap.md', path: 'Projects/Roadmap.md', linkpath: 'Roadmap', count: 1 },
      { key: 'Markdown Tour.md', path: 'Markdown Tour.md', linkpath: 'Markdown Tour', count: 2 },
      { key: '?unwritten note', path: null, linkpath: 'Unwritten Note', count: 2 },
    ]);
  });

  it('has a signature that follows the targets and their counts', () => {
    const a = collectOutgoing([{ link: 'Roadmap' }], resolve);
    const b = collectOutgoing([{ link: 'Roadmap' }, { link: 'Roadmap#Part' }], resolve);
    expect(outgoingSignature(a)).not.toBe(outgoingSignature(b));
    expect(outgoingSignature(collectOutgoing([], resolve))).toBe('');
  });
});

describe('looking for names in a note', () => {
  it('lists the words of a text, lower-cased, split where a mention could start or end', () => {
    expect([...wordsOf('The Project-plan, foo_bar (draft) C++ 2024 İstanbul ışık cafe\u0301s')]).toEqual([
      'the',
      'project',
      'plan',
      'foo_bar',
      'draft',
      'c',
      '2024',
      'i\u0307stanbul',
      'ışık',
      'cafe',
      's',
    ]);
  });

  it('gives the first word of a name, or nothing when the name starts otherwise', () => {
    expect(firstWord('Project Plan')).toBe('project');
    expect(firstWord('C++ Primer')).toBe('c');
    expect(firstWord('foo_bar-baz')).toBe('foo_bar');
    expect(firstWord('(draft) notes')).toBeNull();
    expect(firstWord('#1 idea')).toBeNull();
  });

  it('numbers the lines of offsets in one pass, like counting the line breaks before each', () => {
    const text = 'one\ntwo\r\nthree\n\nfive\nsix';
    const offsets = [0, 3, 4, 7, 9, 15, 16, 17, 22, text.length, 5];
    const lines = lineNumbers(text, offsets);
    for (const offset of offsets) expect(lines.get(offset)).toBe(text.slice(0, offset).split('\n').length);
  });
});
