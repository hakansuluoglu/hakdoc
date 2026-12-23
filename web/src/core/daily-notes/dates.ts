// Where a daily note lives and which day a path stands for (design/compat/vault-format.md §6.1).
// The server-side agent computes the same paths in server/agent/tools/daily.ts; keep the two in step.
import { moment, normalizePath } from '@obsidian';

export const DEFAULT_FORMAT = 'YYYY-MM-DD';

export type Moment = ReturnType<typeof moment>;

/** The configured format, or the default when it is missing or blank. */
export function formatOf(setting: unknown): string {
  return typeof setting === 'string' && setting.trim() !== '' ? setting : DEFAULT_FORMAT;
}

/** The configured folder as a vault path; `''` is the vault root or "not set". */
export function folderOf(setting: unknown): string {
  if (typeof setting !== 'string') return '';
  const value = setting.trim().replace(/^\/+|\/+$/g, '');
  return value === '' ? '' : normalizePath(value);
}

/** The note's path relative to the daily folder, without `.md`; it may contain `/`. Also the template's `{{title}}`. */
export function noteName(date: Moment, format: string): string {
  return date.format(format).trim();
}

export function notePath(folder: string, name: string): string {
  return normalizePath(`${folder === '' ? '' : `${folder}/`}${name}.md`);
}

/**
 * The day `path` stands for, or `null` when it is not a daily note: the path below `folder`,
 * without `.md`, has to parse strictly with `format`.
 */
export function dateOfPath(path: string, folder: string, format: string): Moment | null {
  if (!path.toLowerCase().endsWith('.md')) return null;
  const prefix = folder === '' ? '' : `${folder}/`;
  if (path.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return null;
  const name = path.slice(prefix.length, -'.md'.length);
  const date = moment(name, format, true);
  return date.isValid() ? date : null;
}

export interface DatedPath {
  path: string;
  date: Moment;
}

/** Every daily note among `paths`, oldest first. */
export function datedPaths(paths: Iterable<string>, folder: string, format: string): DatedPath[] {
  const dated: DatedPath[] = [];
  for (const path of paths) {
    const date = dateOfPath(path, folder, format);
    if (date) dated.push({ path, date });
  }
  return dated.sort((a, b) => a.date.valueOf() - b.date.valueOf() || a.path.localeCompare(b.path));
}

/** The closest daily note strictly before (`-1`) or after (`1`) the day of `date`. */
export function neighbour(dated: DatedPath[], date: Moment, direction: -1 | 1): DatedPath | null {
  const day = date.clone().startOf('day').valueOf();
  let best: DatedPath | null = null;
  for (const entry of dated) {
    const value = entry.date.clone().startOf('day').valueOf();
    if (direction === 1 ? value <= day : value >= day) continue;
    if (!best || (direction === 1 ? value < best.date.valueOf() : value > best.date.valueOf())) best = entry;
  }
  return best;
}
