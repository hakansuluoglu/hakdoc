import { describe, expect, it } from 'vitest';
import { buildOutline, canMoveSection, currentHeadingIndex, filterOutline, headingKeys, moveSection, outlineSignature, siblingIndex, type OutlineHeading } from './model';

/** Headings of a text written with ATX headings only. */
function headingsOf(text: string): OutlineHeading[] {
  const out: OutlineHeading[] = [];
  text.split('\n').forEach((line, index) => {
    const match = /^(#{1,6}) (.*)$/.exec(line);
    if (match) out.push({ heading: match[2] as string, level: (match[1] as string).length, line: index, endLine: index });
  });
  return out;
}

const NOTE = ['# One', 'a', '## One A', 'b', '## One B', 'c', '# Two', 'd', '### Two deep', 'e', '# Three', 'f', ''].join('\n');

describe('outline tree', () => {
  it('nests each heading under the nearest earlier heading of a lower level', () => {
    const tree = buildOutline(headingsOf(NOTE));
    expect(tree.map((node) => node.heading.heading)).toEqual(['One', 'Two', 'Three']);
    expect(tree[0]!.children.map((node) => node.heading.heading)).toEqual(['One A', 'One B']);
    // A skipped level still nests.
    expect(tree[1]!.children.map((node) => node.heading.heading)).toEqual(['Two deep']);
    expect(tree[1]!.children[0]!.index).toBe(4);
  });

  it('starts with a deep heading without inventing parents', () => {
    const tree = buildOutline(headingsOf('### Deep\n# Top\n## Sub'));
    expect(tree.map((node) => node.heading.heading)).toEqual(['Deep', 'Top']);
  });

  it('has a signature that ignores line numbers and keys that tell repeated headings apart', () => {
    const a = headingsOf('# A\n## Notes\n# B\n## Notes');
    const b = headingsOf('# A\n\n\n## Notes\ntext\n# B\n## Notes');
    expect(outlineSignature(a)).toBe(outlineSignature(b));
    expect(outlineSignature(a)).not.toBe(outlineSignature(headingsOf('# A\n## Notes\n# B\n### Notes')));
    const keys = headingKeys(a);
    expect(new Set(keys).size).toBe(4);
    expect(keys).toEqual(headingKeys(b));
  });

  it('finds the heading a line belongs to', () => {
    const headings = headingsOf(NOTE);
    expect(currentHeadingIndex(headings, 0)).toBe(0);
    expect(currentHeadingIndex(headings, 3)).toBe(1);
    expect(currentHeadingIndex(headings, 9)).toBe(4);
    expect(currentHeadingIndex(headings, 500)).toBe(5);
    expect(currentHeadingIndex(headingsOf('text\n# Late'), 0)).toBe(-1);
    expect(currentHeadingIndex([], 3)).toBe(-1);
  });

  it('filters to the matches and their ancestors', () => {
    const tree = filterOutline(buildOutline(headingsOf(NOTE)), 'DEEP', (heading) => heading.heading);
    expect(tree.map((node) => node.heading.heading)).toEqual(['Two']);
    expect(tree[0]!.children.map((node) => node.heading.heading)).toEqual(['Two deep']);
    expect(filterOutline(buildOutline(headingsOf(NOTE)), '  ', (heading) => heading.heading)).toHaveLength(3);
    expect(filterOutline(buildOutline(headingsOf(NOTE)), 'zzz', (heading) => heading.heading)).toEqual([]);
  });
});

describe('moving a section', () => {
  const headings = headingsOf(NOTE);

  it('knows the siblings of a section', () => {
    expect(siblingIndex(headings, 0, 1)).toBe(3);
    expect(siblingIndex(headings, 3, -1)).toBe(0);
    expect(siblingIndex(headings, 1, -1)).toBe(-1);
    expect(siblingIndex(headings, 1, 1)).toBe(2);
    expect(siblingIndex(headings, 2, 1)).toBe(-1);
    expect(siblingIndex(headings, 5, 1)).toBe(-1);
    expect(siblingIndex(headings, 4, -1)).toBe(-1);
  });

  it('refuses to move a section into itself', () => {
    expect(canMoveSection(headings, 0, 0)).toBe(false);
    expect(canMoveSection(headings, 0, 2)).toBe(false);
    expect(canMoveSection(headings, 0, 3)).toBe(true);
    expect(canMoveSection(headings, 3, 1)).toBe(true);
    expect(moveSection(NOTE, headings, 0, 1, 'before')).toBeNull();
  });

  it('moves a section with its subsections before another heading', () => {
    const moved = moveSection(NOTE, headings, 3, 0, 'before');
    expect(moved).toBe(['# Two', 'd', '### Two deep', 'e', '# One', 'a', '## One A', 'b', '## One B', 'c', '# Three', 'f', ''].join('\n'));
  });

  it('moves a section after another section', () => {
    const moved = moveSection(NOTE, headings, 0, 3, 'after');
    expect(moved).toBe(['# Two', 'd', '### Two deep', 'e', '# One', 'a', '## One A', 'b', '## One B', 'c', '# Three', 'f', ''].join('\n'));
    // Swapping two subsections stays inside the parent.
    expect(moveSection(NOTE, headings, 1, 2, 'after')).toBe(['# One', 'a', '## One B', 'c', '## One A', 'b', '# Two', 'd', '### Two deep', 'e', '# Three', 'f', ''].join('\n'));
  });

  it('returns null when the section is already there', () => {
    expect(moveSection(NOTE, headings, 0, 3, 'before')).toBeNull();
    expect(moveSection(NOTE, headings, 3, 0, 'after')).toBeNull();
  });

  it('keeps blank lines between sections when the last section has no final newline', () => {
    const text = '# A\na\n\n# B\nb';
    const moved = moveSection(text, headingsOf(text), 1, 0, 'before');
    expect(moved).toBe('# B\nb\n\n# A\na');
    const back = moveSection(moved!, headingsOf(moved!), 0, 1, 'after');
    expect(back).toBe('# A\na\n\n# B\nb');
  });

  it('moves the last section up in a note that ends with a newline, and back', () => {
    const text = '# A\na\n\n# B\nb\n';
    const moved = moveSection(text, headingsOf(text), 1, 0, 'before');
    expect(moved).toBe('# B\nb\n\n# A\na\n');
    expect(moveSection(moved!, headingsOf(moved!), 0, 1, 'after')).toBe('# A\na\n\n# B\nb\n');
  });

  it('keeps CRLF line endings', () => {
    const text = '# A\r\na\r\n\r\n# B\r\nb\r\n';
    const headingsCr = [
      { heading: 'A', level: 1, line: 0, endLine: 0 },
      { heading: 'B', level: 1, line: 3, endLine: 3 },
    ];
    expect(moveSection(text, headingsCr, 1, 0, 'before')).toBe('# B\r\nb\r\n\r\n# A\r\na\r\n');
  });
});
