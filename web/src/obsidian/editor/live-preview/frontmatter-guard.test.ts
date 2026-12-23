// @vitest-environment node
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { frontmatterGuard } from './frontmatter-guard';

function stateOf(doc: string, anchor: number, hidden = true): EditorState {
  return EditorState.create({ doc, selection: { anchor }, extensions: [frontmatterGuard({ hidesFrontmatter: () => hidden })] });
}

const type = (state: EditorState, from: number, insert: string): EditorState =>
  state.update({ changes: { from, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.type' }).state;

describe('frontmatterGuard', () => {
  it('typing at the end of a note that is only frontmatter starts the body on its own line', () => {
    const doc = '---\na: 1\n---';
    const next = type(stateOf(doc, doc.length), doc.length, 'b');
    expect(next.doc.toString()).toBe('---\na: 1\n---\nb');
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it('text a browser inserts in front of the hidden block goes to the body instead', () => {
    // Safari, a note that is only frontmatter: the typed letter arrives as a line of its own at 0.
    const only = '---\na: 1\n---';
    let next = type(stateOf(only, only.length), 0, 'b\n');
    expect(next.doc.toString()).toBe('---\na: 1\n---\nb');
    expect(next.selection.main.head).toBe(next.doc.length);
    // The next letters follow it in the body, as ordinary typing.
    next = type(next, next.doc.length, 'ody');
    expect(next.doc.toString()).toBe('---\na: 1\n---\nbody');

    // With a body, the text lands at the body's start.
    const withBody = '---\na: 1\n---\nFirst';
    const moved = type(stateOf(withBody, 13), 0, 'x');
    expect(moved.doc.toString()).toBe('---\na: 1\n---\nxFirst');
    expect(moved.selection.main.head).toBe(14);
  });

  it('typing inside the hidden block is dropped, and deleting backwards from the body leaves it alone', () => {
    const doc = '---\na: 1\n---\nFirst';
    expect(type(stateOf(doc, 13), 5, 'x').doc.toString()).toBe(doc);
    const deleted = stateOf(doc, 13).update({ changes: { from: 12, to: 13 }, userEvent: 'delete.backward' }).state;
    expect(deleted.doc.toString()).toBe(doc);
  });

  it('does nothing while the frontmatter is shown as text, and nothing to changes that are not typing', () => {
    const doc = '---\na: 1\n---\nFirst';
    expect(type(stateOf(doc, 0, false), 0, 'x').doc.toString()).toBe('x' + doc);
    const programmatic = stateOf(doc, 13).update({ changes: { from: 0, insert: 'x' } }).state;
    expect(programmatic.doc.toString()).toBe('x' + doc);
  });
});
