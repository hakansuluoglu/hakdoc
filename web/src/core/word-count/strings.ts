const number = new Intl.NumberFormat('en');

export const STRINGS = {
  name: 'Word count',
  description: 'Shows the number of words and characters of the note or of the selection.',
  words: (count: number): string => `${number.format(count)} ${count === 1 ? 'word' : 'words'}`,
  characters: (count: number): string => `${number.format(count)} ${count === 1 ? 'character' : 'characters'}`,
  selected: 'selected',
  labelNote: (words: string, characters: string): string => `${words}, ${characters}`,
  labelSelection: (words: string, characters: string): string => `${words}, ${characters} selected`,
  menu: (words: string, characters: string): string => `${words} · ${characters}`,
  menuSelection: (words: string, characters: string): string => `${words} · ${characters} selected`,
} as const;
