import { describe, expect, it } from 'vitest';
import { countText, withoutFrontmatter } from './count';

describe('word count', () => {
  it('counts words and characters of plain text', () => {
    expect(countText('')).toEqual({ words: 0, characters: 0 });
    expect(countText('Hello, world!')).toEqual({ words: 2, characters: 13 });
    expect(countText('one\ntwo\r\nthree')).toEqual({ words: 3, characters: 11 });
  });

  it('keeps contractions, hyphenated words and numbers together', () => {
    expect(countText("don't re-read 3.14 file_name").words).toBe(4);
    expect(countText('“Çalışkan öğrenci” — günlük notlar').words).toBe(4);
  });

  it('counts scripts without spaces by character', () => {
    expect(countText('你好世界').words).toBe(4);
    expect(countText('日本語 text ですよ').words).toBe(7);
  });

  it('does not count punctuation, symbols or emoji as words, and counts an emoji as one character', () => {
    expect(countText('--- *** ### 👍')).toEqual({ words: 0, characters: 13 });
  });

  it('leaves the frontmatter out', () => {
    expect(withoutFrontmatter('---\ntags: [a]\n---\nBody text')).toBe('Body text');
    expect(withoutFrontmatter('---\r\ntitle: x\r\n---\r\nBody')).toBe('Body');
    expect(withoutFrontmatter('No frontmatter\n---\nrule')).toBe('No frontmatter\n---\nrule');
    expect(withoutFrontmatter('---\nunclosed')).toBe('---\nunclosed');
  });
});
