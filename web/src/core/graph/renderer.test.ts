import { describe, expect, it } from 'vitest';
import { labelOpacity, nodeRadius } from './renderer';

describe('graph drawing rules', () => {
  it('grows nodes with their links, within bounds, and scales them with the size option', () => {
    expect(nodeRadius(0, 1)).toBeCloseTo(3.5);
    expect(nodeRadius(4, 1)).toBeGreaterThan(nodeRadius(1, 1));
    expect(nodeRadius(10_000, 1)).toBe(18);
    expect(nodeRadius(4, 2)).toBeCloseTo(nodeRadius(4, 1) * 2);
  });

  it('fades labels in with the zoom; the threshold option moves where that happens', () => {
    expect(labelOpacity(0.3, 0)).toBe(0);
    expect(labelOpacity(2, 0)).toBe(1);
    expect(labelOpacity(0.8, 0)).toBeGreaterThan(0);
    expect(labelOpacity(0.8, 0)).toBeLessThan(1);
    // A higher threshold value shows text when zoomed further out; a lower one hides it longer.
    expect(labelOpacity(0.3, 3)).toBe(1);
    expect(labelOpacity(2, -3)).toBe(0);
  });
});
