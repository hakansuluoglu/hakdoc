// Ranking for the command palette. Pure, so the order is pinned down in unit tests.
import type { SearchMatches } from 'obsidian';
import { prepareFuzzySearch } from '@obsidian/base/search';

export interface PaletteCommand {
  id: string;
  name: string;
}

export interface RankedCommand<T extends PaletteCommand = PaletteCommand> {
  command: T;
  score: number;
  /** Ranges in `command.name`. */
  matches: SearchMatches;
  pinned: boolean;
}

function position(list: readonly string[], id: string): number {
  const at = list.indexOf(id);
  return at === -1 ? Infinity : at;
}

/**
 * Without a query: pinned commands in pin order, then the recently used ones (latest first), then
 * the rest by name. With a query the fuzzy score decides; pinned and recent only break ties, so a
 * closer name always wins over a command that merely was used before.
 */
export function rankCommands<T extends PaletteCommand>(
  query: string,
  commands: readonly T[],
  pinned: readonly string[],
  recent: readonly string[],
  limit: number,
): RankedCommand<T>[] {
  const order = (a: T, b: T): number =>
    position(pinned, a.id) - position(pinned, b.id) ||
    // `Infinity - Infinity` is NaN, which `||` skips like a tie.
    position(recent, a.id) - position(recent, b.id) ||
    a.name.localeCompare(b.name);

  if (query.trim() === '') {
    return commands
      .slice()
      .sort(order)
      .slice(0, limit)
      .map((command) => ({ command, score: 0, matches: [], pinned: pinned.includes(command.id) }));
  }
  const search = prepareFuzzySearch(query);
  const out: RankedCommand<T>[] = [];
  for (const command of commands) {
    const found = search(command.name);
    if (found) out.push({ command, score: found.score, matches: found.matches, pinned: pinned.includes(command.id) });
  }
  out.sort((a, b) => b.score - a.score || order(a.command, b.command));
  return out.slice(0, limit);
}

/** Where the plugin prefix of a command name ends (`"Editor: Toggle bold"` → 8), or 0 without one. */
export function prefixLength(name: string): number {
  const at = name.indexOf(': ');
  return at > 0 && at <= 40 ? at + 2 : 0;
}

/** `id` moved to the front of the recent list, which keeps at most `max` entries. */
export function pushRecent(recent: readonly string[], id: string, max: number): string[] {
  return [id, ...recent.filter((other) => other !== id)].slice(0, max);
}
