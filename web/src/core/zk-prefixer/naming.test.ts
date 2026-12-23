import { describe, expect, it } from 'vitest';
import { moment } from '@obsidian';
import { smallestUnit, uniqueName } from './naming';

describe('unique note names (vault-format §6.3)', () => {
  const now = moment('2026-12-23T00:21:40');

  it('finds the smallest unit a format expresses, ignoring literal text', () => {
    expect(smallestUnit('YYYYMMDDHHmm')).toBe('minute');
    expect(smallestUnit('YYYYMMDDHHmmss')).toBe('second');
    expect(smallestUnit('YYYY-MM-DD HH')).toBe('hour');
    expect(smallestUnit('YYYY-MM-DD')).toBe('day');
    expect(smallestUnit('GGGG-[W]WW')).toBe('week');
    expect(smallestUnit('YYYY-MM')).toBe('month');
    expect(smallestUnit('YYYY [some text]')).toBe('year');
    expect(smallestUnit('x')).toBe('millisecond');
  });

  it('uses the current moment when the name is free', () => {
    expect(uniqueName('YYYYMMDDHHmm', now, ['Welcome.md'])).toBe('202612230021');
  });

  it('moves forward by the smallest unit while a file name starts with the name', () => {
    // Observed: the second note in the same minute gets the next minute.
    expect(uniqueName('YYYYMMDDHHmm', now, ['202612230021.md'])).toBe('202612230022');
    expect(uniqueName('YYYYMMDDHHmm', now, ['202612230021 Meeting.md', '202612230022.md'])).toBe('202612230023');
    expect(uniqueName('YYYY-MM-DD', now, ['2026-12-23.md', '2026-12-24 trip.md'])).toBe('2026-12-25');
    expect(uniqueName('YYYY', now, ['2026.md'])).toBe('2027');
  });

  it('gives up on a format that cannot change', () => {
    expect(uniqueName('[note]', now, ['note.md'])).toBeNull();
    expect(uniqueName('[note]', now, [])).toBe('note');
  });
});
