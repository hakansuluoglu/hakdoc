import { describe, expect, it } from 'vitest';
import { collectOutgoing, outgoingSignature } from './model';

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
