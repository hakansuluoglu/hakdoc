import { describe, expect, it } from 'vitest';
import { parseYaml, stringifyYaml } from './yaml.ts';

describe('parseYaml', () => {
  it('returns plain JSON values with frontmatter typing', () => {
    const value = parseYaml(
      'title: Sample\ncount: 007\nratio: 3.5\ndone: true\ndue: 2026-12-24\nwhen: 2026-12-24T09:30:00\nempty:\nnested:\n  key: value\nlist:\n  - a\n  - 2\n',
    );
    expect(value).toStrictEqual({
      title: 'Sample',
      count: 7,
      ratio: 3.5,
      done: true,
      due: '2026-12-24',
      when: '2026-12-24T09:30:00',
      empty: null,
      nested: { key: 'value' },
      list: ['a', 2],
    });
  });

  it('returns null for an empty document and throws on invalid YAML', () => {
    expect(parseYaml('')).toBeNull();
    expect(() => parseYaml('title: [unclosed\ntags: x')).toThrow();
  });

  it('keeps flow lists and quoted strings', () => {
    expect(parseYaml('tags: [inline-one, "#hashed", nested/tag]')).toStrictEqual({
      tags: ['inline-one', '#hashed', 'nested/tag'],
    });
  });
});

describe('stringifyYaml', () => {
  it('writes block lists, plain scalars and keeps key order', () => {
    const text = stringifyYaml({
      title: 'Sample Properties',
      aliases: ['First Alias', 'Second Alias'],
      count: 42,
      done: true,
      due: '2026-12-24',
      empty: null,
      nested: { key: 'value' },
    });
    expect(text).toBe(
      'title: Sample Properties\naliases:\n  - First Alias\n  - Second Alias\ncount: 42\ndone: true\ndue: 2026-12-24\nempty:\nnested:\n  key: value\n',
    );
  });

  it('quotes only where a plain scalar would change meaning', () => {
    expect(stringifyYaml({ related: '[[Target Note]]', n: '42', t: 'true', hash: '#tag', colon: 'a: b' })).toBe(
      'related: "[[Target Note]]"\nn: "42"\nt: "true"\nhash: "#tag"\ncolon: "a: b"\n',
    );
  });

  it('does not fold long values', () => {
    const long = 'word '.repeat(60).trim();
    expect(stringifyYaml({ summary: long })).toBe(`summary: ${long}\n`);
  });

  it('round-trips typical frontmatter unchanged', () => {
    const source =
      'title: Sample Properties\naliases:\n  - First Alias\ntags:\n  - project\n  - area/home\ncount: 42\nratio: 3.5\ndone: true\ndue: 2026-12-24\nrelated: "[[Target Note]]"\nurl: https://example.com\nempty:\nnested:\n  key: value\n';
    expect(stringifyYaml(parseYaml(source))).toBe(source);
  });
});
