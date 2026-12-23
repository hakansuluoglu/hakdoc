// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { invalidPropertyName, renamePropertyInText } from './rename';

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
