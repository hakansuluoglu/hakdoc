import { describe, expect, it } from 'vitest';
import { moment } from '@obsidian';
import { appendContent, applyComposerTemplate, isUnsafeNoteName, mergeNotes, noteNameFromHeading, replacementFor, tidyContent } from './compose';

describe('note composer text operations', () => {
  it('replaces an extracted range by a link, an embed or nothing, keeping the spacing of a block', () => {
    expect(replacementFor('link', '[[New]]', 'selected words', false)).toBe('[[New]]');
    expect(replacementFor('embed', '[[New]]', 'selected words', false)).toBe('![[New]]');
    expect(replacementFor('none', '[[New]]', 'selected words', false)).toBe('');
    expect(replacementFor('link', '[[New]]', '## H\ntext\n\n', true)).toBe('[[New]]\n\n');
    expect(replacementFor('link', '[[New]]', '## H\ntext\n', true)).toBe('[[New]]\n');
    expect(replacementFor('link', '[[New]]', '## H\ntext', true)).toBe('[[New]]');
    expect(replacementFor('none', '[[New]]', '## H\ntext\n\n', true)).toBe('');
  });

  it('tidies extracted content and joins content with one blank line', () => {
    expect(tidyContent('\n\n  text\nmore\n\n\n')).toBe('  text\nmore\n');
    expect(tidyContent('  \n')).toBe('');
    expect(appendContent('first\n\n\n', '\nsecond\n')).toBe('first\n\nsecond\n');
    expect(appendContent('', 'second\n')).toBe('second\n');
    expect(appendContent('first\n', '  \n')).toBe('first\n');
  });

  it('fills the composer template, never reading the content itself as variables', () => {
    const out = applyComposerTemplate('# {{newTitle}}\nfrom [[{{fromTitle}}]] on {{date:YYYY}}\n\n{{content}}\n\n---\n', {
      content: 'body with {{title}} and {{date}}\n',
      fromTitle: 'Source',
      newTitle: 'New',
    });
    expect(out).toBe(`# New\nfrom [[Source]] on ${moment().format('YYYY')}\n\nbody with {{title}} and {{date}}\n\n---\n`);
  });

  it('appends the content when the template has no {{content}}', () => {
    expect(applyComposerTemplate('---\ntype: extract\n---\n', { content: 'body\n', fromTitle: 'S', newTitle: 'N' })).toBe('---\ntype: extract\n---\n\nbody\n');
  });

  it('merges a whole note into another: bodies joined, properties merged with the target winning', () => {
    const target = '---\ntags:\n  - a\nstatus: kept\n---\ntarget body\n';
    const source = '---\ntags:\n  - b\n  - a\nstatus: lost\nextra: 1\n---\nsource body\n';
    expect(mergeNotes(target, source)).toBe('---\ntags:\n  - a\n  - b\nstatus: kept\nextra: 1\n---\ntarget body\n\nsource body\n');
  });

  it('merges notes with and without properties', () => {
    expect(mergeNotes('target\n', 'source\n')).toBe('target\n\nsource\n');
    expect(mergeNotes('target\n', '---\nx: 1\n---\nsource\n')).toBe('---\nx: 1\n---\ntarget\n\nsource\n');
    expect(mergeNotes('---\nx: 1\n---\ntarget\n', 'source\n')).toBe('---\nx: 1\n---\ntarget\n\nsource\n');
    expect(mergeNotes('', 'source\n')).toBe('source\n');
    // Nothing new in the source's properties: the target's block is kept byte for byte.
    expect(mergeNotes('---\n# comment\nx: 1\n---\ntarget\n', '---\nx: 2\n---\nsource\n')).toBe('---\n# comment\nx: 1\n---\ntarget\n\nsource\n');
  });

  it('names notes only in ways a link can point at', () => {
    expect(noteNameFromHeading('C# tips')).toBe('C tips');
    expect(noteNameFromHeading('Q3 | Plan')).toBe('Q3 Plan');
    expect(noteNameFromHeading('[Draft] Pros/Cons: 2^10?')).toBe('Draft Pros Cons 2 10');
    expect(noteNameFromHeading('Plain heading')).toBe('Plain heading');
    expect(isUnsafeNoteName('Plain heading')).toBe(false);
    expect(isUnsafeNoteName('Projects/Plan')).toBe(false);
    for (const name of ['C# tips', 'Q3 | Plan', '[Draft]', 'a^b', 'Projects/Why?', 'a*b']) expect(isUnsafeNoteName(name), name).toBe(true);
  });

  it('never drops properties it cannot read', () => {
    const source = '---\ntags: [a\n---\nsource\n';
    expect(mergeNotes('target\n', source)).toBe(`target\n\n${source}`);
  });
});
