import { describe, expect, it } from 'vitest';
import { prefixLength, pushRecent, rankCommands, type PaletteCommand } from './rank';

const commands: PaletteCommand[] = [
  { id: 'editor:toggle-bold', name: 'Toggle bold' },
  { id: 'app:open-settings', name: 'Open settings' },
  { id: 'theme:toggle', name: 'Toggle light/dark mode' },
  { id: 'kanban:new', name: 'Kanban: Create new board' },
  { id: 'app:reload', name: 'Reload app without saving' },
];

const ids = (ranked: Array<{ command: PaletteCommand }>): string[] => ranked.map((entry) => entry.command.id);

describe('rankCommands', () => {
  it('lists pinned commands in pin order, then recent ones, then the rest by name', () => {
    const ranked = rankCommands('', commands, ['app:reload', 'editor:toggle-bold'], ['theme:toggle'], 100);
    expect(ids(ranked)).toEqual(['app:reload', 'editor:toggle-bold', 'theme:toggle', 'kanban:new', 'app:open-settings']);
    expect(ranked.map((entry) => entry.pinned)).toEqual([true, true, false, false, false]);
  });

  it('ignores pinned and recent ids that are not available', () => {
    expect(ids(rankCommands('', commands.slice(0, 2), ['gone:command'], ['also:gone'], 100))).toEqual(['app:open-settings', 'editor:toggle-bold']);
  });

  it('ranks by the fuzzy score once there is a query, with matches into the name', () => {
    const ranked = rankCommands('tog', commands, [], [], 100);
    // A scattered match ("wiThOut savinG") is still a match; it comes last.
    expect(ids(ranked)).toEqual(['editor:toggle-bold', 'theme:toggle', 'app:reload']);
    expect(ranked[0]?.matches).toEqual([[0, 3]]);
  });

  it('lets a closer name win over a recently used or pinned command', () => {
    const ranked = rankCommands('toggle bold', commands, ['theme:toggle'], ['theme:toggle'], 100);
    expect(ids(ranked)[0]).toBe('editor:toggle-bold');
  });

  it('breaks ties between equal scores by pin, then by recency', () => {
    const twins: PaletteCommand[] = [
      { id: 'a', name: 'Insert table' },
      { id: 'b', name: 'Insert table' },
      { id: 'c', name: 'Insert table' },
    ];
    expect(ids(rankCommands('table', twins, ['c'], ['b'], 100))).toEqual(['c', 'b', 'a']);
  });

  it('cuts the list at the limit', () => {
    expect(rankCommands('', commands, [], [], 2)).toHaveLength(2);
  });
});

describe('helpers', () => {
  it('finds the plugin prefix of a name', () => {
    expect(prefixLength('Kanban: Create new board')).toBe(8);
    expect(prefixLength('Toggle bold')).toBe(0);
    expect(prefixLength(': odd')).toBe(0);
  });

  it('keeps the recent list short, latest first, without duplicates', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b', 3)).toEqual(['b', 'a', 'c']);
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
});
