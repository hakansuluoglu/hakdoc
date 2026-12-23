// Counting words and characters. DOM-free.

export interface TextCount {
  words: number;
  characters: number;
}

// A word is a run of letters, digits and marks, with apostrophes, hyphens and the like allowed
// inside it; scripts written without spaces (Han, kana, Thai, …) count one word per character,
// which is what readers of those scripts expect of a word count.
const SPACELESS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
const WORD = new RegExp(`[${SPACELESS}]|(?:(?![${SPACELESS}])[\\p{L}\\p{N}\\p{M}])+(?:['’\\-_.](?:(?![${SPACELESS}])[\\p{L}\\p{N}\\p{M}])+)*`, 'gu');

/** The note's body: everything after the frontmatter block. */
export function withoutFrontmatter(text: string): string {
  const match = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return match ? text.slice(match[0].length) : text.replace(/^﻿/, '');
}

export function countText(text: string): TextCount {
  let words = 0;
  for (const _match of text.matchAll(WORD)) words++;
  // Characters as a reader counts them: code points, without line breaks.
  let characters = 0;
  for (const char of text) if (char !== '\n' && char !== '\r') characters++;
  return { words, characters };
}
