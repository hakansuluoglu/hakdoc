import { describe, expect, it } from 'vitest';
import {
  getFrontMatterInfo,
  parseFrontMatterAliases,
  parseFrontMatterCssClasses,
  parseFrontMatterEntry,
  parseFrontMatterStringArray,
  parseFrontMatterTags,
} from './frontmatter.ts';
import { extractMetadata } from './metadata.ts';
import { parseYaml } from './yaml.ts';

describe('getFrontMatterInfo', () => {
  it('locates the block, its YAML and the start of the body', () => {
    const content = '---\nkey1: value1\nkey2: value2\n---\nmain content\n';
    const info = getFrontMatterInfo(content);
    expect(info).toStrictEqual({ exists: true, frontmatter: 'key1: value1\nkey2: value2\n', from: 4, to: 30, contentStart: 34 });
    expect(content.slice(info.from, info.to)).toBe(info.frontmatter);
    expect(content.slice(info.contentStart)).toBe('main content\n');
    expect(parseYaml(info.frontmatter)).toStrictEqual({ key1: 'value1', key2: 'value2' });
  });

  it('handles CRLF, an empty block and a block that ends the file', () => {
    expect(getFrontMatterInfo('---\r\na: 1\r\n---\r\nbody')).toStrictEqual({
      exists: true,
      frontmatter: 'a: 1\r\n',
      from: 5,
      to: 11,
      contentStart: 16,
    });
    expect(getFrontMatterInfo('---\n---\n')).toStrictEqual({ exists: true, frontmatter: '', from: 4, to: 4, contentStart: 8 });
    expect(getFrontMatterInfo('---\na: 1\n---')).toStrictEqual({ exists: true, frontmatter: 'a: 1\n', from: 4, to: 9, contentStart: 12 });
  });

  it('reports no frontmatter when the first line is not a fence or the block is not closed', () => {
    const none = { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 };
    for (const content of ['', 'text', '\n---\na: 1\n---\n', '---\na: 1\n', '----\na: 1\n----\n', ' ---\na: 1\n---\n', '---']) {
      expect(getFrontMatterInfo(content), JSON.stringify(content)).toStrictEqual(none);
    }
  });
});

describe('getFrontMatterInfo and the parser agree', () => {
  it.each([
    ['LF', '---\na: 1\nb: two\n---\nbody'],
    ['CRLF', '---\r\na: 1\r\nb: two\r\n---\r\nbody'],
    ['lone CR', '---\ra: 1\rb: two\r---\rbody'],
    ['byte-order mark', '\ufeff---\na: 1\nb: two\n---\nbody'],
    ['trailing blanks on the fences', '--- \na: 1\nb: two\n---\t\nbody'],
  ])('%s: same block, same YAML', (_name, text) => {
    const info = getFrontMatterInfo(text);
    const cache = extractMetadata(text);
    expect(info.exists).toBe(true);
    expect(cache.frontmatter).toStrictEqual({ a: 1, b: 'two' });
    // The YAML the helper reports lies inside the yaml section; the body starts right after it.
    const position = cache.frontmatterPosition!;
    expect(info.frontmatter.split(/\r\n|\r|\n/)).toStrictEqual(['a: 1', 'b: two', '']);
    expect(text.slice(info.from, info.to)).toBe(info.frontmatter);
    expect(info.from).toBeGreaterThan(position.start.offset);
    expect(info.to).toBeLessThan(position.end.offset);
    expect(text.slice(info.contentStart)).toBe('body');
  });

  it.each(['---\na: 1\nbody', 'x\n---\na: 1\n---\n', '----\na: 1\n----\n'])('no frontmatter for either: %j', (text) => {
    expect(getFrontMatterInfo(text).exists).toBe(false);
    expect(extractMetadata(text).frontmatter).toBeUndefined();
    expect(extractMetadata(text).sections?.[0]?.type).not.toBe('yaml');
  });
});

describe('parseFrontMatterEntry', () => {
  it('reads by exact name or by pattern', () => {
    expect(parseFrontMatterEntry({ foo: 'bar' }, 'foo')).toBe('bar');
    expect(parseFrontMatterEntry({ baz: 'qux' }, /ba./)).toBe('qux');
    expect(parseFrontMatterEntry({ foo: 'bar' }, 'Foo')).toBeNull();
    expect(parseFrontMatterEntry({ foo: 'bar' }, 'toString')).toBeNull();
    expect(parseFrontMatterEntry(null, 'foo')).toBeNull();
  });
});

describe('parseFrontMatterStringArray', () => {
  it('returns trimmed strings and never splits a single string', () => {
    expect(parseFrontMatterStringArray({ foo: ['bar', ' baz '] }, 'foo')).toStrictEqual(['bar', 'baz']);
    expect(parseFrontMatterStringArray({ foo: 'bar baz' }, 'foo')).toStrictEqual(['bar baz']);
    expect(parseFrontMatterStringArray({ foo: ['bar', 'baz'] }, /fo./)).toStrictEqual(['bar', 'baz']);
    expect(parseFrontMatterStringArray({ foo: 1 }, 'foo')).toBeNull();
    expect(parseFrontMatterStringArray({}, 'foo')).toBeNull();
  });
});

describe('parseFrontMatterTags', () => {
  it('prefixes # and accepts a list or a single string', () => {
    expect(parseFrontMatterTags({ tags: ['foo', '#bar'] })).toStrictEqual(['#foo', '#bar']);
    expect(parseFrontMatterTags({ tags: 'baz' })).toStrictEqual(['#baz']);
    expect(parseFrontMatterTags({ tags: ['inline-one', '#hashed', 'nested/tag'] })).toStrictEqual([
      '#inline-one',
      '#hashed',
      '#nested/tag',
    ]);
  });

  it('drops entries with a space or comma instead of splitting them', () => {
    expect(parseFrontMatterTags({ tags: 'one, two three' })).toStrictEqual([]);
    expect(parseFrontMatterTags({ tags: ['ok', 'two words', 'a,b', '', '  '] })).toStrictEqual(['#ok']);
  });

  it('accepts purely numeric entries here', () => {
    expect(parseFrontMatterTags({ tags: [2026, '2027'] })).toStrictEqual(['#2026', '#2027']);
  });

  it('matches the key case-insensitively and ignores the legacy singular key', () => {
    expect(parseFrontMatterTags({ TAGS: ['a'] })).toStrictEqual(['#a']);
    expect(parseFrontMatterTags({ tag: 'single-tag' })).toBeNull();
    expect(parseFrontMatterTags({ tags: { a: 1 } })).toBeNull();
    expect(parseFrontMatterTags({ tags: null })).toBeNull();
    expect(parseFrontMatterTags(null)).toBeNull();
  });
});

describe('parseFrontMatterAliases', () => {
  it('accepts a list or a single string, never split on commas', () => {
    expect(parseFrontMatterAliases({ aliases: ['foo', 'bar'] })).toStrictEqual(['foo', 'bar']);
    expect(parseFrontMatterAliases({ aliases: 'Comma One, Comma Two' })).toStrictEqual(['Comma One, Comma Two']);
  });

  it('drops non-strings and empty strings, and ignores the legacy singular key', () => {
    expect(parseFrontMatterAliases({ aliases: ['a', 3, '', null, ' b '] })).toStrictEqual(['a', 'b']);
    expect(parseFrontMatterAliases({ alias: 'Single Alias' })).toBeNull();
    expect(parseFrontMatterAliases({ Aliases: 'x' })).toStrictEqual(['x']);
    expect(parseFrontMatterAliases({})).toBeNull();
  });
});

describe('parseFrontMatterCssClasses', () => {
  it('accepts a list or a single string and ignores entries with a space', () => {
    expect(parseFrontMatterCssClasses({ cssclasses: ['wide-page', 'no-inline-title'] })).toStrictEqual([
      'wide-page',
      'no-inline-title',
    ]);
    expect(parseFrontMatterCssClasses({ cssclasses: 'single-class' })).toStrictEqual(['single-class']);
    expect(parseFrontMatterCssClasses({ cssclasses: 'a b' })).toStrictEqual([]);
    expect(parseFrontMatterCssClasses({ cssclass: 'legacy-class' })).toStrictEqual([]);
  });
});
