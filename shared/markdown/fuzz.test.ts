/**
 * Robustness: arbitrary combinations of syntax fragments must never throw,
 * every position must stay inside the text, and what the cache calls
 * `original` must be the source text at its position.
 */
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { parseMarkdown } from './parse.ts';

const ATOMS = [
  '[[', ']]', '[', ']', '(', ')', '!', '#', 'tag', '%%', '==', '=', '$', '$$', '^', '^id', ' ', '\n', '\n\n',
  '> ', '- ', '1. ', '|', '\\', '*', '_', '`', '~~', 'a', 'b c', '[!note]', '[^1]', '[^1]: ', '^[', '---', '\t',
  '    ', '<b>', '</b>', '\r\n', 'é', '🎉', ':', 'x.md', '+', 'http://a.b', '[ ] ', '```', '$$\n', '%%\n', '<div>',
  '&amp;', '***', 'me@a.co', 'www.a.b', '﻿', '\r',
];

/** Small deterministic generator, so a failure can be reproduced from its index. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

interface Positioned {
  type: string;
  position: { start: { line: number; col: number; offset: number }; end: { line: number; col: number; offset: number } };
  children?: Positioned[];
  title?: unknown;
}

function check(node: Positioned, text: string): void {
  const { start, end } = node.position;
  if (start.offset < 0 || start.offset > end.offset || end.offset > text.length || start.col < 0 || end.col < 0) {
    throw new Error(`bad position on ${node.type}: ${JSON.stringify(node.position)}`);
  }
  if (start.line > end.line) throw new Error(`lines out of order on ${node.type}`);
  const kids = [...(Array.isArray(node.title) ? (node.title as Positioned[]) : []), ...(node.children ?? [])];
  let previous = -1;
  for (const kid of kids) {
    if (kid.position.start.offset < previous) throw new Error(`children out of order in ${node.type}`);
    previous = kid.position.start.offset;
    check(kid, text);
  }
}

describe('fuzz', () => {
  it('parses 3000 random fragment mixes without throwing and with sane positions', () => {
    const random = generator(20261223);
    const failures: string[] = [];
    for (let index = 0; index < 3000; index++) {
      let text = '';
      const count = 1 + Math.floor(random() * 30);
      for (let part = 0; part < count; part++) text += ATOMS[Math.floor(random() * ATOMS.length)];
      try {
        check(parseMarkdown(text) as unknown as Positioned, text);
        const cache = extractMetadata(text);
        for (const ref of [...(cache.links ?? []), ...(cache.embeds ?? [])]) {
          const source = text.slice(ref.position.start.offset, ref.position.end.offset);
          if (source !== ref.original) throw new Error(`original ${JSON.stringify(ref.original)} is not ${JSON.stringify(source)}`);
        }
        for (const tag of cache.tags ?? []) {
          if (text.slice(tag.position.start.offset, tag.position.end.offset) !== tag.tag) throw new Error('tag text mismatch');
        }
        const sections = cache.sections ?? [];
        for (let at = 1; at < sections.length; at++) {
          if (sections[at]!.position.start.offset < sections[at - 1]!.position.end.offset) throw new Error('sections overlap');
        }
      } catch (error) {
        failures.push(`#${index} ${JSON.stringify(text)}: ${(error as Error).message.split('\n')[0]}`);
      }
    }
    expect(failures.slice(0, 5)).toStrictEqual([]);
  }, 60_000);
});
