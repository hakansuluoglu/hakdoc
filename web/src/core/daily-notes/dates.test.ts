import { describe, expect, it } from 'vitest';
import { moment } from '@obsidian';
import { dateOfPath, datedPaths, folderOf, formatOf, neighbour, noteName, notePath } from './dates';

describe('daily note paths (vault-format §6.1)', () => {
  it('falls back to the default format when the setting is missing or blank', () => {
    expect(formatOf(undefined)).toBe('YYYY-MM-DD');
    expect(formatOf('   ')).toBe('YYYY-MM-DD');
    expect(formatOf('YYYY/MM/DD')).toBe('YYYY/MM/DD');
  });

  it('normalises the folder setting', () => {
    expect(folderOf(undefined)).toBe('');
    expect(folderOf('/')).toBe('');
    expect(folderOf(' /Journal/Daily/ ')).toBe('Journal/Daily');
  });

  it('builds the path from folder and formatted name, subfolders included', () => {
    const date = moment('2026-03-05');
    expect(notePath('Daily', noteName(date, 'YYYY-MM-DD'))).toBe('Daily/2026-03-05.md');
    expect(notePath('', noteName(date, 'YYYY/MM/YYYY-MM-DD'))).toBe('2026/03/2026-03-05.md');
    // The name is trimmed, as the agent does on the server.
    expect(notePath('Daily', noteName(date, ' YYYY-MM-DD '))).toBe('Daily/2026-03-05.md');
  });

  it('recognises a daily note only by a strict parse of the path below the folder', () => {
    expect(dateOfPath('Daily/2026-12-23.md', 'Daily', 'YYYY-MM-DD')?.format('YYYY-MM-DD')).toBe('2026-12-23');
    expect(dateOfPath('daily/2026-12-23.md', 'Daily', 'YYYY-MM-DD')?.format('YYYY-MM-DD')).toBe('2026-12-23');
    expect(dateOfPath('Daily/2026-12-23 notes.md', 'Daily', 'YYYY-MM-DD')).toBeNull();
    expect(dateOfPath('Daily/2026-13-40.md', 'Daily', 'YYYY-MM-DD')).toBeNull();
    expect(dateOfPath('Other/2026-12-23.md', 'Daily', 'YYYY-MM-DD')).toBeNull();
    expect(dateOfPath('Daily/2026-12-23.canvas', 'Daily', 'YYYY-MM-DD')).toBeNull();
    expect(dateOfPath('2026/03/2026-03-05.md', '', 'YYYY/MM/YYYY-MM-DD')?.format('YYYY-MM-DD')).toBe('2026-03-05');
    expect(dateOfPath('Daily/2026/03/05.md', 'Daily', 'YYYY/MM/DD')?.format('YYYY-MM-DD')).toBe('2026-03-05');
  });

  it('finds the previous and the next existing note, skipping gaps and the day itself', () => {
    const dated = datedPaths(['Daily/2026-12-20.md', 'Daily/2026-12-23.md', 'Welcome.md', 'Daily/2026-12-22.md', 'Daily/2027-01-02.md'], 'Daily', 'YYYY-MM-DD');
    expect(dated.map((entry) => entry.path)).toEqual(['Daily/2026-12-20.md', 'Daily/2026-12-22.md', 'Daily/2026-12-23.md', 'Daily/2027-01-02.md']);
    expect(neighbour(dated, moment('2026-12-22T15:00:00'), -1)?.path).toBe('Daily/2026-12-20.md');
    expect(neighbour(dated, moment('2026-12-22T15:00:00'), 1)?.path).toBe('Daily/2026-12-23.md');
    expect(neighbour(dated, moment('2026-12-21'), 1)?.path).toBe('Daily/2026-12-22.md');
    expect(neighbour(dated, moment('2026-12-20'), -1)).toBeNull();
    expect(neighbour(dated, moment('2027-01-02'), 1)).toBeNull();
  });
});
