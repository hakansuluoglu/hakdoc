import { describe, expect, it } from 'vitest';
import { contentLiterals, needsContent, parseQuery, type QueryNode } from './query';

/** A compact rendering of the tree, so expectations stay readable. */
function show(node: QueryNode | null): string {
  if (!node) return '∅';
  switch (node.type) {
    case 'text':
      return node.phrase ? `"${node.text}"` : node.text;
    case 'regex':
      return `/${node.source}/`;
    case 'and':
      return `(${node.children.map(show).join(' & ')})`;
    case 'or':
      return `(${node.children.map(show).join(' | ')})`;
    case 'not':
      return `!${show(node.child)}`;
    case 'scope':
      return `${node.scope}:${show(node.child)}`;
    case 'case':
      return `${node.sensitive ? 'match' : 'ignore'}:${show(node.child)}`;
    case 'tag':
      return `tag:${show(node.child)}`;
    case 'property':
      return node.value ? `[${show(node.key)}=${show(node.value)}]` : `[${show(node.key)}]`;
    case 'null':
      return 'null';
    case 'compare':
      return `${node.op}${node.value}`;
  }
}

const parsed = (query: string): string => show(parseQuery(query).node);

describe('parseQuery', () => {
  it('requires every word', () => {
    expect(parsed('meeting notes')).toBe('(meeting & notes)');
    expect(parsed('  single  ')).toBe('single');
    expect(parsed('')).toBe('∅');
  });

  it('reads quoted phrases, with escaped quotes', () => {
    expect(parsed('"star wars" episode')).toBe('("star wars" & episode)');
    expect(parsed('"say \\"hi\\""')).toBe('"say "hi""');
  });

  it('searches for an unfinished phrase and reports it', () => {
    const result = parseQuery('"star wa');
    expect(show(result.node)).toBe('"star wa"');
    expect(result.errors).toEqual([{ kind: 'unclosed', what: 'quote' }]);
  });

  it('splits alternatives at OR, which binds weaker than a space', () => {
    expect(parsed('meeting OR meetup')).toBe('(meeting | meetup)');
    expect(parsed('a b OR c d')).toBe('((a & b) | (c & d))');
    expect(parsed('or lowercase')).toBe('(or & lowercase)');
    expect(parsed('ORANGE')).toBe('ORANGE');
  });

  it('groups with parentheses', () => {
    expect(parsed('meeting (work OR meetup) personal')).toBe('(meeting & (work | meetup) & personal)');
  });

  it('negates a word or a group with a leading hyphen, not a hyphen inside a word', () => {
    expect(parsed('meeting -work')).toBe('(meeting & !work)');
    expect(parsed('meeting -(work meetup)')).toBe('(meeting & !(work & meetup))');
    expect(parsed('well-known')).toBe('well-known');
    expect(parsed('a - b')).toBe('(a & - & b)');
  });

  it('reads the operators, with a word, a phrase, a group or an expression as argument', () => {
    expect(parsed('file:.jpg')).toBe('file:.jpg');
    expect(parsed('path:"Daily notes/2022-07"')).toBe('path:"Daily notes/2022-07"');
    expect(parsed('content:"happy cat"')).toBe('content:"happy cat"');
    expect(parsed('line:(mix flour)')).toBe('line:(mix & flour)');
    expect(parsed('-line:(mix flour)')).toBe('!line:(mix & flour)');
    expect(parsed('task:(call OR email)')).toBe('task:(call | email)');
    expect(parsed('task-todo:call task-done:pay')).toBe('(task-todo:call & task-done:pay)');
    expect(parsed('block:x section:y')).toBe('(block:x & section:y)');
    expect(parsed('path:/\\d{4}-\\d{2}/')).toBe('path:/\\d{4}-\\d{2}/');
    expect(parsed('match-case:HappyCat ignore-case:ikea')).toBe('(match:HappyCat & ignore:ikea)');
    expect(parsed('tag:#work')).toBe('tag:#work');
  });

  it('ignores an operator that has no argument yet, and leaves unknown prefixes as words', () => {
    expect(parsed('tag:')).toBe('∅');
    expect(parsed('meeting file:')).toBe('meeting');
    expect(parsed('http://example.org')).toBe('http://example.org');
    expect(parsed('note:thing')).toBe('note:thing');
  });

  it('reads regular expressions between slashes', () => {
    expect(parsed('/\\d{4}-\\d{2}-\\d{2}/')).toBe('/\\d{4}-\\d{2}-\\d{2}/');
    expect(parsed('/a\\/b/ c')).toBe('(/a\\/b/ & c)');
    expect(parsed('a/b')).toBe('a/b');
    expect(parsed('/unfinished')).toBe('/unfinished');
  });

  it('reports an invalid expression and keeps the rest', () => {
    const result = parseQuery('word /(/');
    expect(show(result.node)).toBe('word');
    expect(result.errors).toEqual([{ kind: 'regex', source: '(' }]);
  });

  it('reads property filters', () => {
    expect(parsed('[status]')).toBe('[status]');
    expect(parsed('[aliases:Name]')).toBe('[aliases=Name]');
    expect(parsed('[aliases:null]')).toBe('[aliases=null]');
    expect(parsed('[status:Draft OR Published]')).toBe('[status=(Draft | Published)]');
    expect(parsed('[status:"In progress"]')).toBe('[status="In progress"]');
    expect(parsed('meeting [duration:<5]')).toBe('(meeting & [duration=<5])');
    expect(parsed('[rating:>=4] -[done:true]')).toBe('([rating=>=4] & ![done=true])');
    expect(parsed('[due:/^2026/]')).toBe('[due=/^2026/]');
  });

  it('does not hang or throw on stray punctuation', () => {
    for (const query of [')', '(', '[', ']', '[:', '[a:', '-', '--', '"', '//', '(()', 'a OR', 'OR', 'OR OR a', '-(', 'tag:(']) {
      expect(() => parseQuery(query)).not.toThrow();
    }
    expect(parsed('a OR')).toBe('a');
    expect(parsed('OR a')).toBe('a');
  });
});

describe('contentLiterals', () => {
  it('collects the words that are looked for in content, longest first, folded', () => {
    const { node } = parseQuery('İstanbul OR line:(fox "quick brown") -cat file:name path:dir tag:#t [key:value] /re/');
    expect(contentLiterals(node, 10)).toEqual(['quick brown', 'istanbul', 'fox', 'cat']);
    expect(contentLiterals(node, 2)).toEqual(['quick brown', 'istanbul']);
  });

  it('knows which queries never need a text', () => {
    expect(needsContent(parseQuery('tag:#a file:b [c] path:d').node)).toBe(false);
    expect(needsContent(parseQuery('tag:#a word').node)).toBe(true);
    expect(needsContent(parseQuery('-line:x').node)).toBe(true);
    expect(needsContent(parseQuery('').node)).toBe(false);
  });
});
