import { describe, expect, it } from 'vitest';
import { applyChanges, mergeProperties, planInsertion } from './insert';

function insert(doc: string, at: number, template: string, to: number = at): { text: string; cursor: number } {
  const plan = planInsertion(doc, at, to, template);
  return { text: applyChanges(doc, plan.changes), cursor: plan.cursor };
}

describe('merging template properties (vault-format §6.2)', () => {
  it('joins lists without duplicates, merges objects, lets the template win for plain values', () => {
    expect(
      mergeProperties(
        { tags: ['a', 'b'], status: 'draft', meta: { x: 1, y: 2 }, keep: 'me' },
        { tags: ['b', 'c'], status: 'done', meta: { y: 3, z: 4 }, added: true },
      ),
    ).toEqual({ tags: ['a', 'b', 'c'], status: 'done', meta: { x: 1, y: 3, z: 4 }, keep: 'me', added: true });
  });

  it('does not let an empty template value overwrite, but adds the empty property when it is new', () => {
    expect(mergeProperties({ status: 'draft' }, { status: null, due: null })).toEqual({ status: 'draft', due: null });
  });

  it('joins a list with a single value on either side', () => {
    expect(mergeProperties({ tags: 'a' }, { tags: ['b'] })).toEqual({ tags: ['a', 'b'] });
    expect(mergeProperties({ tags: ['a'] }, { tags: 'b' })).toEqual({ tags: ['a', 'b'] });
    expect(mergeProperties({ tags: null }, { tags: ['b'] })).toEqual({ tags: ['b'] });
  });

  it('keeps the note\'s key order and appends new keys', () => {
    expect(Object.keys(mergeProperties({ b: 1, a: 2 }, { c: 3, a: 4 }))).toEqual(['b', 'a', 'c']);
  });
});

describe('planning a template insertion (vault-format §6.2)', () => {
  it('inserts a template without properties at the caret and replaces the selection', () => {
    expect(insert('one\ntwo\n', 4, 'NEW ')).toEqual({ text: 'one\nNEW two\n', cursor: 8 });
    expect(insert('one\ntwo\n', 4, 'NEW', 7)).toEqual({ text: 'one\nNEW\n', cursor: 7 });
  });

  it('inserts the whole template, properties first, at the very start of a note without properties', () => {
    const template = '---\ntags:\n  - daily\n---\n# Title\n';
    expect(insert('', 0, template)).toEqual({ text: template, cursor: template.length });
    expect(insert('body\n', 0, template).text).toBe(`${template}body\n`);
  });

  it('creates the properties block and inserts only the body when the caret is elsewhere', () => {
    const out = insert('first\nsecond\n', 6, '---\ntags:\n  - daily\n---\n# Title\n');
    expect(out.text).toBe('---\ntags:\n  - daily\n---\nfirst\n# Title\nsecond\n');
    expect(out.text.slice(0, out.cursor)).toBe('---\ntags:\n  - daily\n---\nfirst\n# Title\n');
  });

  it('merges into existing properties instead of pasting a second block', () => {
    const doc = '---\ntags:\n  - a\nstatus: draft\n---\nbody\n';
    const out = insert(doc, doc.length, '---\ntags:\n  - b\nstatus: done\n---\nfrom template\n');
    expect(out.text).toBe('---\ntags:\n  - a\n  - b\nstatus: done\n---\nbody\nfrom template\n');
    expect(out.cursor).toBe(out.text.length);
    expect(out.text.match(/^---$/gm)).toHaveLength(2);
  });

  it('leaves the properties block untouched when the template adds nothing new', () => {
    const doc = '---\n# a comment the user wrote\ntags: [a]\n---\nbody';
    const out = insert(doc, doc.length, '---\ntags: [a]\n---\n!');
    expect(out.text).toBe(`${doc}!`);
  });

  it('never puts the body inside the properties block', () => {
    const doc = '---\ntags: [a]\n---\nbody\n';
    const out = insert(doc, 5, '---\nx: 1\n---\nT\n');
    expect(out.text).toBe('---\ntags:\n  - a\nx: 1\n---\nT\nbody\n');
  });

  it('leaves unreadable properties alone and still inserts the body', () => {
    const doc = '---\ntags: [a\n---\nbody\n';
    expect(insert(doc, doc.length, '---\nx: 1\n---\nT\n').text).toBe(`${doc}T\n`);
    const good = '---\ntags: [a]\n---\nbody\n';
    expect(insert(good, good.length, '---\n- just\n- a list\n---\nT\n').text).toBe(`${good}T\n`);
  });

  it('keeps Windows line endings in the block it writes', () => {
    const out = insert('a\r\nb\r\n', 3, '---\nx: 1\n---\nT');
    expect(out.text).toBe('---\r\nx: 1\r\n---\r\na\r\nTb\r\n');
  });
});
