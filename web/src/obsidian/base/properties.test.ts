import { describe, expect, it } from 'vitest';
import type * as O from 'obsidian';
import { parsePropertyId } from './properties';

describe('parsePropertyId', () => {
  it('splits the three known prefixes', () => {
    expect(parsePropertyId('note.status')).toEqual({ type: 'note', name: 'status' });
    expect(parsePropertyId('file.name')).toEqual({ type: 'file', name: 'name' });
    expect(parsePropertyId('formula.total')).toEqual({ type: 'formula', name: 'total' });
  });

  it('splits at the first dot only', () => {
    expect(parsePropertyId('note.a.b')).toEqual({ type: 'note', name: 'a.b' });
    expect(parsePropertyId('file.')).toEqual({ type: 'file', name: '' });
  });

  it('treats an id without a known prefix as a note property', () => {
    expect(parsePropertyId('status' as O.BasesPropertyId)).toEqual({ type: 'note', name: 'status' });
    expect(parsePropertyId('my.prop' as O.BasesPropertyId)).toEqual({ type: 'note', name: 'my.prop' });
  });
});
