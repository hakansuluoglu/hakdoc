/**
 * The four base files are thin re-exports of shared/markdown; this checks the
 * wiring (alias resolution in the web build) and one behaviour of each.
 */
import { describe, expect, it } from 'vitest';
import * as api from '../index';
import { getAllTags, iterateCacheRefs, iterateRefs, resolveSubpath } from './cache-helpers';
import {
  getFrontMatterInfo,
  parseFrontMatterAliases,
  parseFrontMatterEntry,
  parseFrontMatterStringArray,
  parseFrontMatterTags,
} from './frontmatter';
import { getLinkpath, parseLinktext, stripHeading, stripHeadingForLink } from './links';
import { parseYaml, stringifyYaml } from './yaml';

describe('markdown core re-exports', () => {
  it('are the functions the module index exposes', () => {
    const exported = api as unknown as Record<string, unknown>;
    const functions = {
      getAllTags,
      iterateCacheRefs,
      iterateRefs,
      resolveSubpath,
      getFrontMatterInfo,
      parseFrontMatterAliases,
      parseFrontMatterEntry,
      parseFrontMatterStringArray,
      parseFrontMatterTags,
      getLinkpath,
      parseLinktext,
      stripHeading,
      stripHeadingForLink,
      parseYaml,
      stringifyYaml,
    };
    for (const [name, fn] of Object.entries(functions)) expect(exported[name], name).toBe(fn);
  });

  it('work in the browser build', () => {
    expect(parseYaml('a: 1\nb: [x, y]')).toStrictEqual({ a: 1, b: ['x', 'y'] });
    expect(stringifyYaml({ tags: ['a'] })).toBe('tags:\n  - a\n');
    expect(getFrontMatterInfo('---\na: 1\n---\nbody').contentStart).toBe(13);
    expect(parseFrontMatterTags({ tags: ['a', '#b'] })).toStrictEqual(['#a', '#b']);
    expect(parseFrontMatterAliases({ aliases: 'x' })).toStrictEqual(['x']);
    expect(parseFrontMatterEntry({ k: 1 }, 'k')).toBe(1);
    expect(parseFrontMatterStringArray({ k: 'a b' }, 'k')).toStrictEqual(['a b']);
    expect(getLinkpath('Note#Heading')).toBe('Note');
    expect(parseLinktext('Note#^id')).toStrictEqual({ path: 'Note', subpath: '#^id' });
    expect(stripHeading('A: b?')).toBe('A b');
    expect(stripHeadingForLink('A: b?')).toBe('A b?');
    expect(getAllTags({ tags: [{ tag: '#t', position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 2, offset: 2 } } }] })).toStrictEqual(['#t']);
    expect(iterateRefs([], () => true)).toBe(false);
    expect(iterateCacheRefs({}, () => true)).toBe(false);
    expect(resolveSubpath({}, '#x')).toBeNull();
  });
});
