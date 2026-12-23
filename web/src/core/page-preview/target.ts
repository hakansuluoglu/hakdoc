// What a link text previews: which part of which note. DOM-free.

export interface TextSlice {
  from: number;
  to: number;
}

interface Positioned {
  position: { start: { offset: number }; end: { offset: number } };
}

/** The body of a note: where its text starts after the frontmatter block. */
export function bodyStart(text: string): number {
  const match = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return match ? match[0].length : 0;
}

/**
 * Cuts `[from, to)` into pieces that end on block boundaries, each about `size` characters, so a
 * long note is rendered a screenful at a time. `sections` are the note's top-level blocks.
 */
export function chunkBySections(sections: Positioned[], from: number, to: number, size: number): TextSlice[] {
  const chunks: TextSlice[] = [];
  let start = from;
  for (const section of sections) {
    const end = section.position.end.offset;
    if (end <= from) continue;
    if (section.position.start.offset >= to) break;
    if (end - start >= size && end < to) {
      chunks.push({ from: start, to: end });
      start = end;
    }
  }
  if (to > start) chunks.push({ from: start, to });
  return chunks;
}
