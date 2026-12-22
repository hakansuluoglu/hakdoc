import type * as O from 'obsidian';

/** The app version HakDoc declares; see design/architecture.md ("Declared app version"). */
export const apiVersion: typeof O.apiVersion = '1.15.1';

export function requireApiVersion(version: string): boolean {
  return compareVersions(apiVersion, version) >= 0;
}

/**
 * Compares dotted numeric versions; missing parts count as 0. An unparseable `wanted` yields 0, so
 * `requireApiVersion('garbage')` is true as observed upstream (plugin-loader §7.1).
 */
function compareVersions(current: string, wanted: string): number {
  const a = parseVersion(current);
  const b = parseVersion(wanted);
  if (!a || !b) return 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The numeric parts of a version. A pre-release or build suffix (`2.0.0-beta`, `1.16.0+build`) is
 * cut off and the numbers before it still count: answering "yes" to a newer version just because
 * it carries a suffix would send a plugin down a code path this host does not implement. A part
 * that is not a number at all makes the whole version unparseable (`null`).
 */
function parseVersion(version: unknown): number[] | null {
  if (typeof version !== 'string') return null;
  const core = version.trim().split(/[-+]/)[0] as string;
  const numbers = core.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  return numbers.some(Number.isNaN) ? null : numbers;
}
