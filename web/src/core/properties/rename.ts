// Renaming a property in the frontmatter of a note's text. DOM-free.
import { getFrontMatterInfo } from '@obsidian';
import { isMap, isScalar, parseDocument, Scalar, type Document } from 'yaml';

export type RenameOutcome = { status: 'renamed'; text: string } | { status: 'absent' } | { status: 'conflict' } | { status: 'unreadable' };

/** The name a top-level key has in the parsed frontmatter, or `null` for a key that is not a scalar. */
function keyName(key: unknown): string | null {
  if (!isScalar(key)) return null;
  return key.value === null || key.value === undefined ? '' : String(key.value);
}

/**
 * Parses frontmatter the way the metadata cache does. A lone CR ends a line for the note but not
 * for the YAML parser; replacing it keeps every offset.
 */
function parseFrontmatter(yaml: string): Document.Parsed {
  return parseDocument(yaml.includes('\r') ? yaml.replace(/\r(?!\n)/g, '\n') : yaml);
}

/** The ways the new name can be written in place of the old key, the old key's quoting first. */
function spellings(to: string, type: Scalar['type']): string[] {
  const double = JSON.stringify(to);
  if (type === Scalar.QUOTE_DOUBLE) return [double];
  if (type === Scalar.QUOTE_SINGLE) return [`'${to.replace(/'/g, "''")}'`, double];
  return [to, double];
}

/**
 * Renames the key `from` (matched case-insensitively) to `to` in the note's frontmatter. Only the
 * key's own text is replaced: values, comments, quoting and line endings stay byte for byte, and
 * the body of the note is never touched. `conflict` when the note already has `to` as another
 * key; `unreadable` when the frontmatter has the key but is not valid YAML.
 */
export function renamePropertyInText(text: string, from: string, to: string): RenameOutcome {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return { status: 'absent' };
  const doc = parseFrontmatter(info.frontmatter);
  if (!isMap(doc.contents)) return { status: 'absent' };
  const pairs = doc.contents.items;
  const names = pairs.map((pair) => keyName(pair.key));
  const wanted = from.toLowerCase();
  const index = names.findIndex((name) => name !== null && name.toLowerCase() === wanted);
  if (index === -1) return { status: 'absent' };
  if (doc.errors.length > 0) return { status: 'unreadable' };
  if (names[index] === to) return { status: 'absent' };
  if (names.some((name, at) => at !== index && name !== null && name.toLowerCase() === to.toLowerCase())) return { status: 'conflict' };
  const key = pairs[index]?.key as Scalar;
  const range = key.range;
  if (!range) return { status: 'unreadable' };
  for (const written of spellings(to, key.type)) {
    const yaml = info.frontmatter.slice(0, range[0]) + written + info.frontmatter.slice(range[1]);
    // The new key must read back as exactly `to` and end where its text ends, so the rest of the
    // block keeps its meaning.
    const check = parseFrontmatter(yaml);
    if (check.errors.length > 0 || !isMap(check.contents) || check.contents.items.length !== pairs.length) continue;
    const next = check.contents.items[index]?.key;
    if (!isScalar(next) || next.value !== to || next.range?.[0] !== range[0] || next.range?.[1] !== range[0] + written.length) continue;
    return { status: 'renamed', text: text.slice(0, info.from) + yaml + text.slice(info.to) };
  }
  return { status: 'unreadable' };
}

/** Why a name cannot be used for a property, or `null`. */
export function invalidPropertyName(name: string): boolean {
  return name.trim() === '' || /[\r\n]/.test(name) || /^[\s]|[\s]$/.test(name);
}
