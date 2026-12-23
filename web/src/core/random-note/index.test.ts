import { describe, expect, it } from 'vitest';
import { pickRandom } from './index';

describe('random note', () => {
  it('never picks the current note while there is another', () => {
    for (const value of [0, 0.3, 0.5, 0.99, 1]) {
      expect(pickRandom(['a', 'b', 'c'], 'b', () => value)).not.toBe('b');
    }
    expect(pickRandom(['a', 'b'], 'a', () => 0.9)).toBe('b');
  });

  it('covers every candidate and has nothing to offer when the current note is the only one', () => {
    expect([0, 0.34, 0.67].map((value) => pickRandom(['a', 'b', 'c'], null, () => value))).toEqual(['a', 'b', 'c']);
    expect(pickRandom(['a'], 'a')).toBeNull();
    expect(pickRandom([], null)).toBeNull();
  });
});
