import { describe, expect, it } from 'vitest';
import { bodyStart, chunkBySections } from './target';

const section = (start: number, end: number): { position: { start: { offset: number }; end: { offset: number } } } => ({ position: { start: { offset: start }, end: { offset: end } } });

describe('page preview targets', () => {
  it('finds where the body starts', () => {
    expect(bodyStart('---\na: 1\n---\nBody')).toBe(13);
    expect(bodyStart('Body\n---\n')).toBe(0);
    expect(bodyStart('---\nnever closed')).toBe(0);
  });

  it('cuts a long note at block boundaries', () => {
    const sections = [section(0, 40), section(42, 90), section(92, 120), section(122, 200), section(202, 210)];
    expect(chunkBySections(sections, 0, 210, 80)).toEqual([
      { from: 0, to: 90 },
      { from: 90, to: 200 },
      { from: 200, to: 210 },
    ]);
  });

  it('keeps a short note or a part of a note in one piece', () => {
    const sections = [section(0, 40), section(42, 90), section(92, 120)];
    expect(chunkBySections(sections, 0, 120, 1000)).toEqual([{ from: 0, to: 120 }]);
    expect(chunkBySections(sections, 42, 90, 10)).toEqual([{ from: 42, to: 90 }]);
    expect(chunkBySections([], 0, 0, 10)).toEqual([]);
  });
});
