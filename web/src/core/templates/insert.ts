// Works out what inserting a template into a note changes (design/compat/vault-format.md §6.2):
// the template's properties are merged into the note's own instead of pasting a second YAML block.
import { getFrontMatterInfo, parseYaml, stringifyYaml } from '@obsidian';

export interface TextChange {
  /** Offsets into the note as it is before the insertion. */
  from: number;
  to: number;
  insert: string;
}

export interface InsertionPlan {
  changes: TextChange[];
  /** Where the caret goes afterwards, as an offset into the changed note: the end of the inserted text. */
  cursor: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function union(a: unknown[], b: unknown[]): unknown[] {
  const out = a.slice();
  for (const item of b) if (!out.some((existing) => sameValue(existing, item))) out.push(item);
  return out;
}

/**
 * Merges a template's properties into a note's: lists are joined without duplicates, nested
 * objects are merged, any other value is replaced by the template's unless the template leaves it
 * empty. The note's key order is kept; new keys follow in the template's order.
 */
export function mergeProperties(note: Record<string, unknown>, template: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...note };
  for (const [key, value] of Object.entries(template)) {
    const own = Object.prototype.hasOwnProperty.call(out, key);
    const current = out[key];
    if (value === null || value === undefined) {
      if (!own) out[key] = null;
    } else if (Array.isArray(value)) {
      if (Array.isArray(current)) out[key] = union(current, value);
      else if (current === null || current === undefined || current === '') out[key] = value.slice();
      else out[key] = union([current], value);
    } else if (Array.isArray(current)) {
      out[key] = union(current, [value]);
    } else if (isPlainObject(value) && isPlainObject(current)) {
      out[key] = mergeProperties(current, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** The properties of a YAML block, or `null` when it does not parse to a mapping. */
function parseProperties(yaml: string): Record<string, unknown> | null {
  if (yaml.trim() === '') return {};
  try {
    const parsed: unknown = parseYaml(yaml);
    if (parsed === null || parsed === undefined) return {};
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Plans the insertion of `template` (variables already filled in) over the selection `from`..`to`
 * of `doc`. Applying the changes is one step for the editor, hence one step to undo.
 */
export function planInsertion(doc: string, from: number, to: number, template: string): InsertionPlan {
  const start = Math.max(0, Math.min(from, to));
  const end = Math.min(doc.length, Math.max(from, to));
  const whole: InsertionPlan = { changes: [{ from: start, to: end, insert: template }], cursor: start + template.length };

  const templateInfo = getFrontMatterInfo(template);
  if (!templateInfo.exists) return whole;
  const noteInfo = getFrontMatterInfo(doc);
  // At the very start of a note without properties the template goes in as it is, properties first.
  if (!noteInfo.exists && start === 0) return whole;

  const templateProperties = parseProperties(templateInfo.frontmatter);
  const noteProperties = noteInfo.exists ? parseProperties(noteInfo.frontmatter) : {};
  const body = template.slice(templateInfo.contentStart);
  // The body never lands inside the note's own properties block.
  const bodyFrom = Math.max(start, noteInfo.contentStart);
  const bodyTo = Math.max(end, bodyFrom);
  const bodyChange: TextChange = { from: bodyFrom, to: bodyTo, insert: body };
  // Properties that cannot be read are left alone on either side; the body is still inserted.
  if (!templateProperties || !noteProperties) return { changes: [bodyChange], cursor: bodyFrom + body.length };

  const merged = mergeProperties(noteProperties, templateProperties);
  if (sameValue(merged, noteProperties) || Object.keys(merged).length === 0) return { changes: [bodyChange], cursor: bodyFrom + body.length };
  const eol = /\r\n/.test(doc) ? '\r\n' : '\n';
  const block = `---${eol}${stringifyYaml(merged).replace(/\r?\n/g, eol)}---${eol}`;
  const blockChange: TextChange = { from: 0, to: noteInfo.exists ? noteInfo.contentStart : 0, insert: block };
  return {
    changes: [blockChange, bodyChange],
    cursor: bodyFrom + (block.length - (blockChange.to - blockChange.from)) + body.length,
  };
}

/** `doc` with `changes` applied; their offsets refer to `doc` and must not overlap. */
export function applyChanges(doc: string, changes: TextChange[]): string {
  let out = doc;
  for (const change of changes.slice().sort((a, b) => b.from - a.from)) out = out.slice(0, change.from) + change.insert + out.slice(change.to);
  return out;
}
