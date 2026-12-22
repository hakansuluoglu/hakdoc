import type * as O from 'obsidian';

const PROPERTY_TYPES: readonly string[] = ['note', 'formula', 'file'] satisfies O.BasesPropertyType[];

/**
 * Splits a Bases property id (`note.status`, `file.name`, `formula.total`) at its first dot.
 * Property names may themselves contain dots, so everything after the prefix is the name.
 *
 * The typings only admit prefixed ids. An id without a known prefix (bases files written by hand
 * use bare names for note properties) is treated as a note property with the whole id as its name.
 */
export function parsePropertyId(propertyId: O.BasesPropertyId): O.BasesProperty {
  const id = String(propertyId);
  const dot = id.indexOf('.');
  if (dot !== -1) {
    const prefix = id.slice(0, dot);
    if (PROPERTY_TYPES.includes(prefix)) {
      return { type: prefix as O.BasesPropertyType, name: id.slice(dot + 1) };
    }
  }
  return { type: 'note', name: id };
}
