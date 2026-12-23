// Renaming a property in the frontmatter of a note's text. DOM-free.
import { getFrontMatterInfo, parseYaml, stringifyYaml } from '@obsidian';

export type RenameOutcome = { status: 'renamed'; text: string } | { status: 'absent' } | { status: 'conflict' };

/**
 * Renames the key `from` (matched case-insensitively) to `to` in the note's frontmatter, keeping
 * the key's position and value. `conflict` when the note already has `to` as another key; the body
 * of the note is never touched.
 */
export function renamePropertyInText(text: string, from: string, to: string): RenameOutcome {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return { status: 'absent' };
  let parsed: unknown;
  try {
    parsed = parseYaml(info.frontmatter);
  } catch {
    return { status: 'absent' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { status: 'absent' };
  const source = parsed as Record<string, unknown>;
  const wanted = from.toLowerCase();
  const keys = Object.keys(source);
  const key = keys.find((name) => name.toLowerCase() === wanted);
  if (key === undefined) return { status: 'absent' };
  if (key === to) return { status: 'absent' };
  if (keys.some((name) => name !== key && name.toLowerCase() === to.toLowerCase())) return { status: 'conflict' };
  const next: Record<string, unknown> = {};
  for (const name of keys) next[name === key ? to : name] = source[name];
  const eol = /\r\n/.test(text.slice(0, info.contentStart)) ? '\r\n' : '\n';
  let yaml = stringifyYaml(next);
  if (!yaml.endsWith('\n')) yaml += '\n';
  return { status: 'renamed', text: text.slice(0, info.from) + yaml.replace(/\r?\n/g, eol) + text.slice(info.to) };
}

/** Why a name cannot be used for a property, or `null`. */
export function invalidPropertyName(name: string): boolean {
  return name.trim() === '' || /[\r\n]/.test(name) || /^[\s]|[\s]$/.test(name);
}
