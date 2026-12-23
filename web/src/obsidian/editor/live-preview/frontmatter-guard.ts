// While the properties block edits the frontmatter, its lines are replaced by an empty widget in
// Live Preview (design/compat/editor.md §7.3). A caret must then never sit inside that hidden text,
// and typing or deleting must not reach into it: the first editable position is the start of the body.
import { EditorSelection, EditorState, type Extension, type Text, type TransactionSpec } from '@codemirror/state';

interface GuardHost {
  hidesFrontmatter?(): boolean;
}

/** End of the closing fence line when the document starts with a frontmatter block, else -1. */
function frontmatterEnd(doc: Text): number {
  if (doc.line(1).text != '---') return -1;
  for (let n = 2; n <= doc.lines; n++) {
    if (doc.line(n).text == '---') return doc.line(n).to;
  }
  return -1;
}

/** First position after the frontmatter block (the start of the body), or -1 when there is no block. */
export function frontmatterBodyStart(doc: Text): number {
  const end = frontmatterEnd(doc);
  return end < 0 ? -1 : Math.min(doc.length, end + 1);
}

function isTyping(tr: { isUserEvent(event: string): boolean }): boolean {
  return (tr.isUserEvent('input') || tr.isUserEvent('delete')) && !tr.isUserEvent('input.properties');
}

export function frontmatterGuard(host: GuardHost): Extension {
  const active = (): boolean => !!host.hidesFrontmatter?.();
  return [
    // Typing and deleting leave the hidden block alone. Programmatic changes (plugins, undo, the
    // properties block itself) are not user input and pass.
    EditorState.changeFilter.of((tr) => {
      if (!tr.docChanged || !isTyping(tr) || !active()) return true;
      const end = frontmatterEnd(tr.startState.doc);
      if (end < 0) return true;
      // The line break after the closing fence belongs to the block too.
      return [0, Math.min(tr.startState.doc.length, end + 1)];
    }),
    EditorState.transactionFilter.of((tr) => {
      if (!active()) return tr;
      const before = tr.startState.doc;
      const oldEnd = frontmatterEnd(before);
      // Typed text belongs to the body, wherever the browser put it. Two places need help:
      // - a note that is only frontmatter: text typed at its very end starts the body on a new line;
      // - the very start of the note. No caret can be there while the block is hidden, but with
      //   nothing editable next to the caret Safari inserts the text in front of the hidden block's
      //   widget, which would turn the properties into ordinary text. The change filter above lets
      //   an insertion at position 0 pass (it touches the protected range only from outside).
      if (oldEnd >= 0 && tr.docChanged && isTyping(tr)) {
        const onlyBlock = oldEnd == before.length;
        let inserted = '', atEnd = true, atStart = true, any = false;
        tr.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
          any = true;
          if (fromA != before.length || toA != before.length) atEnd = false;
          if (fromA != 0 || toA != 0) atStart = false;
          inserted += text.toString();
        });
        if (any && atStart) {
          // A line of its own in front of the block arrives with its line break; the body needs none.
          const text = inserted.replace(/\n+$/, '');
          if (!text) return [];
          const from = onlyBlock ? before.length : oldEnd + 1;
          const insert = onlyBlock ? '\n' + text : text;
          const spec: TransactionSpec = {
            changes: { from, insert },
            selection: { anchor: from + insert.length },
            userEvent: 'input.type',
            scrollIntoView: true,
          };
          return spec;
        }
        if (onlyBlock && any && atEnd && inserted && !inserted.startsWith('\n')) {
          const spec: TransactionSpec = {
            changes: { from: before.length, insert: '\n' + inserted },
            selection: { anchor: before.length + 1 + inserted.length },
            userEvent: 'input.type',
            scrollIntoView: true,
          };
          return spec;
        }
      }
      if (!tr.selection && !tr.docChanged) return tr;
      const doc = tr.newDoc;
      const end = frontmatterEnd(doc);
      if (end < 0) return tr;
      const bodyStart = Math.min(doc.length, end + 1);
      const selection = tr.newSelection;
      if (selection.ranges.every((range) => range.from >= bodyStart)) return tr;
      const clamp = (pos: number): number => Math.max(pos, bodyStart);
      const moved = EditorSelection.create(
        selection.ranges.map((range) => EditorSelection.range(clamp(range.anchor), clamp(range.head))),
        selection.mainIndex,
      );
      return [tr, { selection: moved, sequential: true }];
    }),
  ];
}
