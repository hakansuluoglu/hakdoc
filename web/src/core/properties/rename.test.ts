// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { invalidPropertyName, renamePropertyInText } from './rename';

/** The note's text after a rename, or what came back instead. */
function renamed(text: string, from: string, to: string): string {
  const outcome = renamePropertyInText(text, from, to);
  return outcome.status === 'renamed' ? outcome.text : `<${outcome.status}>`;
}

describe('renaming a property', () => {
  it('renames the key in place and leaves the body alone', () => {
    const text = '---\ntitle: A\nstatus: open\ntags:\n  - x\n---\n# Body\n\nstatus: not a property\n';
    const outcome = renamePropertyInText(text, 'status', 'state');
    expect(outcome).toEqual({ status: 'renamed', text: '---\ntitle: A\nstate: open\ntags:\n  - x\n---\n# Body\n\nstatus: not a property\n' });
  });

  it('matches the key whatever its case', () => {
    const outcome = renamePropertyInText('---\nStatus: open\n---\n', 'status', 'state');
    expect(outcome).toEqual({ status: 'renamed', text: '---\nstate: open\n---\n' });
  });

  it('reports a note that already has the new name', () => {
    expect(renamePropertyInText('---\nstatus: open\nstate: x\n---\n', 'status', 'state')).toEqual({ status: 'conflict' });
  });

  it('leaves notes without the property, without frontmatter or with unreadable frontmatter alone', () => {
    expect(renamePropertyInText('---\ntitle: A\n---\n', 'status', 'state')).toEqual({ status: 'absent' });
    expect(renamePropertyInText('No frontmatter', 'status', 'state')).toEqual({ status: 'absent' });
    expect(renamePropertyInText('---\n: : :\n  - [\n---\n', 'status', 'state')).toEqual({ status: 'absent' });
    expect(renamePropertyInText('---\nstatus: open\n---\n', 'status', 'status')).toEqual({ status: 'absent' });
    expect(renamePropertyInText('---\n- status\n- other\n---\n', 'status', 'state')).toEqual({ status: 'absent' });
  });

  it('reports a note whose frontmatter has the property but cannot be read, and does not touch it', () => {
    expect(renamePropertyInText('---\nstatus: open\ntitle: A\ntitle: B\n---\n', 'status', 'state')).toEqual({ status: 'unreadable' });
    // Unreadable, but the property is not in it: nothing to report.
    expect(renamePropertyInText('---\nother: open\ntitle: A\ntitle: B\n---\n', 'status', 'state')).toEqual({ status: 'absent' });
  });

  it('keeps CRLF line endings', () => {
    const outcome = renamePropertyInText('---\r\nstatus: open\r\n---\r\nBody\r\n', 'status', 'state');
    expect(outcome).toEqual({ status: 'renamed', text: '---\r\nstate: open\r\n---\r\nBody\r\n' });
  });

  it('rejects names that are empty or padded', () => {
    expect(invalidPropertyName('')).toBe(true);
    expect(invalidPropertyName(' x')).toBe(true);
    expect(invalidPropertyName('a\nb')).toBe(true);
    expect(invalidPropertyName('due date')).toBe(false);
  });
});

describe('renaming a property leaves every other byte of the note as it was', () => {
  it('keeps comments, number-like strings, long numbers, flow lists, hex and anchors', () => {
    const before = [
      '---',
      'status: draft # keep this',
      'zip: 01234',
      'version: 1.10',
      'id: 12345678901234567890',
      'tags: [a, b]',
      'hex: 0x1F',
      'anch: &x foo',
      'ref: *x',
      'when: 2024-01-05',
      '---',
      'Body with status: draft',
      '',
    ].join('\n');
    const after = [
      '---',
      'state: draft # keep this',
      'zip: 01234',
      'version: 1.10',
      'id: 12345678901234567890',
      'tags: [a, b]',
      'hex: 0x1F',
      'anch: &x foo',
      'ref: *x',
      'when: 2024-01-05',
      '---',
      'Body with status: draft',
      '',
    ].join('\n');
    expect(renamed(before, 'status', 'state')).toBe(after);
  });

  it('keeps comment lines, unusual quoting, nested keys, block scalars, key order and spacing', () => {
    const before = [
      '---',
      '# status: a comment that names the key',
      "title: 'It''s \"quoted\"'",
      'subtitle: "tab\\there"',
      'details:',
      '  status: nested, not a property of the note',
      'notes: |',
      '  first line',
      '  status: inside a block scalar',
      'summary: >-',
      '  folded',
      '  text',
      'Status:   open   # spaced, with a comment',
      'list:',
      '  - one',
      '  -   two',
      'plain: a long',
      '  continued plain value',
      'empty:',
      '---',
      '',
    ].join('\n');
    const after = before.replace('Status:   open', 'phase:   open');
    expect(after).not.toBe(before);
    expect(renamed(before, 'status', 'phase')).toBe(after);
  });

  it('keeps the quoting of a quoted key', () => {
    expect(renamed('---\n"due date": 2024-01-01 # d\nx: 01\n---\n', 'due date', 'deadline')).toBe('---\n"deadline": 2024-01-01 # d\nx: 01\n---\n');
    expect(renamed("---\n'due': [ a,b ]\nx: 01\n---\n", 'due', "it's due")).toBe("---\n'it''s due': [ a,b ]\nx: 01\n---\n");
  });

  it('quotes a new name that would not read back as itself', () => {
    const note = (key: string): string => `---\n${key}: draft # keep\nzip: 01234\n---\nBody\n`;
    expect(renamed(note('status'), 'status', 'a #b')).toBe(note('"a #b"'));
    expect(renamed(note('status'), 'status', 'true')).toBe(note('"true"'));
    expect(renamed(note('status'), 'status', '- x')).toBe(note('"- x"'));
    expect(renamed(note('status'), 'status', 'a: b')).toBe(note('"a: b"'));
    expect(renamed(note('status'), 'status', '[x]')).toBe(note('"[x]"'));
    expect(renamed(note('status'), 'status', 'due date')).toBe(note('due date'));
  });

  it('renames inside a flow mapping', () => {
    expect(renamed('---\n{status: x, b: [1, 2], zip: 01}\n---\n', 'status', 'state')).toBe('---\n{state: x, b: [1, 2], zip: 01}\n---\n');
    expect(renamed('---\n{status: x, b: [1, 2]}\n---\n', 'status', 'a, c')).toBe('---\n{"a, c": x, b: [1, 2]}\n---\n');
  });

  it('keeps a byte-order mark, CRLF and lone CR line endings', () => {
    expect(renamed('﻿---\r\nstatus: open # c\r\nzip: 01\r\n---\r\nBody\r\n', 'status', 'state')).toBe('﻿---\r\nstate: open # c\r\nzip: 01\r\n---\r\nBody\r\n');
    expect(renamed('---\rstatus: open\rzip: 01\r---\rBody\r', 'status', 'state')).toBe('---\rstate: open\rzip: 01\r---\rBody\r');
  });

  it('changes only the case of the name', () => {
    expect(renamed('---\ndue: 2024-01-01 # d\nzip: 01\n---\n', 'due', 'Due')).toBe('---\nDue: 2024-01-01 # d\nzip: 01\n---\n');
  });
});
