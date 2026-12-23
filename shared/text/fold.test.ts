import { describe, expect, it } from 'vitest';
import { foldText } from './fold.ts';

describe('foldText', () => {
  it('lower-cases plain text', () => {
    expect(foldText('Hello World 42')).toBe('hello world 42');
  });

  it('drops diacritics and keeps the length', () => {
    const text = 'İstanbul IĞDIR Çay sınıf Öğrenci Ærø café';
    const folded = foldText(text);
    expect(folded).toBe('istanbul igdir cay sinif ogrenci ærø cafe');
    expect(folded).toHaveLength(text.length);
  });

  it('leaves letters without a lower case or decomposition alone', () => {
    expect(foldText('ß 日本語 😀')).toBe('ß 日本語 😀');
  });

  it('keeps offsets for long mixed text', () => {
    const text = `${'a'.repeat(40_000)}Ü${'B'.repeat(40_000)}`;
    const folded = foldText(text);
    expect(folded).toHaveLength(text.length);
    expect(folded.charAt(40_000)).toBe('u');
    expect(folded.endsWith('b')).toBe(true);
  });
});
