// The stored form of a note's metadata (design/compat/vault-format.md §4): the runtime
// `CachedMetadata` with every `position` object written as `pos: [startLine, startCol, startOffset,
// endLine, endCol, endOffset]` and `frontmatterPosition` as `frontmatterPos`. Six numbers instead of
// three objects make a record cheaper to hand between the worker, the page and IndexedDB.
// DOM-free: this module also runs inside the index worker.
import type * as O from 'obsidian';

export type CompactPos = [number, number, number, number, number, number];

/** A stored metadata record. Only the shape that matters to this module is typed. */
export interface CompactMetadata {
  v: number;
  frontmatterPos?: CompactPos;
  [key: string]: unknown;
}

function packPos(position: O.Pos): CompactPos {
  const { start, end } = position;
  return [start.line, start.col, start.offset, end.line, end.col, end.offset];
}

function unpackPos(pos: CompactPos): O.Pos {
  return {
    start: { line: pos[0], col: pos[1], offset: pos[2] },
    end: { line: pos[3], col: pos[4], offset: pos[5] },
  };
}

// Key order is kept (the replacement key takes the place of the original one), so an expanded
// record lists its keys the way the parser wrote them.
function swapKey(item: Record<string, unknown>, from: string, to: string, convert: (value: never) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(item)) {
    if (key === from) out[to] = convert(item[key] as never);
    else out[key] = item[key];
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function convert(
  source: Record<string, unknown>,
  from: string,
  to: string,
  fn: (value: never) => unknown,
  topFrom: string,
  topTo: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (key === topFrom) {
      out[topTo] = fn(value as never);
    } else if (key === 'frontmatter') {
      // Arbitrary user data: a property may itself be called `position` or `pos`.
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.map((item: unknown) => (isRecord(item) && from in item ? swapKey(item, from, to, fn) : item));
    } else if (key === 'blocks' && isRecord(value)) {
      const blocks: Record<string, unknown> = {};
      for (const id of Object.keys(value)) {
        const block = value[id];
        blocks[id] = isRecord(block) && from in block ? swapKey(block, from, to, fn) : block;
      }
      out[key] = blocks;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Runtime metadata to its stored form. */
export function compactMetadata(metadata: O.CachedMetadata): CompactMetadata {
  return convert(metadata as Record<string, unknown>, 'position', 'pos', packPos, 'frontmatterPosition', 'frontmatterPos') as CompactMetadata;
}

/** Stored form back to what `getFileCache` returns. */
export function expandMetadata(compact: CompactMetadata): O.CachedMetadata {
  return convert(compact, 'pos', 'position', unpackPos, 'frontmatterPos', 'frontmatterPosition') as O.CachedMetadata;
}
