// The name of a unique note (design/compat/vault-format.md §6.3): the current moment in the
// configured format, moved forward until no file name in the vault starts with it.
import { moment } from '@obsidian';

export const DEFAULT_FORMAT = 'YYYYMMDDHHmm';

type Moment = ReturnType<typeof moment>;
export type Unit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

/** The smallest unit of time a Moment.js format can express; text in `[brackets]` is literal. */
export function smallestUnit(format: string): Unit {
  const tokens = format.replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  if (/S|x/.test(tokens)) return 'millisecond';
  if (/s|X|LTS/.test(tokens)) return 'second';
  if (/m|LT|LLL|lll/.test(tokens)) return 'minute';
  if (/[Hhk]/.test(tokens)) return 'hour';
  if (/[DdEe]|L|l/.test(tokens)) return 'day';
  if (/[wW]/.test(tokens)) return 'week';
  if (/[MQ]/.test(tokens)) return 'month';
  return 'year';
}

/**
 * The first name, counting forward from `now`, that no existing file name starts with. `null`
 * when the format cannot produce one (it has no date part at all, or the steps run out).
 */
export function uniqueName(format: string, now: Moment, fileNames: Iterable<string>, limit: number = 5000): string | null {
  const names = Array.from(fileNames, (name) => name.toLowerCase());
  const unit = smallestUnit(format);
  const at = now.clone();
  let previous: string | null = null;
  for (let step = 0; step < limit; step++) {
    const name = at.format(format).trim();
    // A format made of literal text only never changes: there is no unique name to find.
    if (name === previous) return null;
    const lower = name.toLowerCase();
    if (name !== '' && !names.some((existing) => existing.startsWith(lower))) return name;
    previous = name;
    at.add(1, unit);
  }
  return null;
}
