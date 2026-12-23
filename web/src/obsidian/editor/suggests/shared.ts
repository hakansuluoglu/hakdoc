// Helpers shared by the built-in editor suggests.
import { syntaxTree } from '@codemirror/language';
import type * as O from 'obsidian';
import { renderMatches } from '../../base/search';
import { asInternal } from '../../internal';
import { tokenClassNodeProp } from '../cm/stream-language';

/** The text of the cursor line up to the cursor. */
export function textBefore(editor: O.Editor, cursor: O.EditorPosition): string {
  return editor.getLine(cursor.line).slice(0, cursor.ch);
}

/** The text of the cursor line from the cursor on. */
export function textAfter(editor: O.Editor, cursor: O.EditorPosition): string {
  return editor.getLine(cursor.line).slice(cursor.ch);
}

/**
 * Start of the wikilink the cursor is inside (`[[` not yet closed on this line), as the index of
 * the first character after the brackets; -1 when the cursor is not inside one.
 */
export function openWikilink(before: string): number {
  const open = before.lastIndexOf('[[');
  if (open < 0 || before.indexOf(']]', open) > -1) return -1;
  return open + 2;
}

/** Token class names of the character before a position; `[]` when unstyled or when the editor has no tree. */
export function tokenClassesBefore(editor: O.Editor, pos: O.EditorPosition): string[] {
  try {
    const cm = asInternal(editor).cm;
    if (!cm) return [];
    const offset = editor.posToOffset(pos);
    const classes = syntaxTree(cm.state).resolveInner(offset, -1).type.prop(tokenClassNodeProp);
    return classes ? classes.split(' ') : [];
  } catch {
    return [];
  }
}

/** Whether the position is inside code, math or frontmatter, where Markdown completions make no sense. */
export function inLiteralText(editor: O.Editor, pos: O.EditorPosition): boolean {
  const classes = tokenClassesBefore(editor, pos);
  return classes.some((name) => name == 'hmd-codeblock' || name == 'inline-code' || name == 'math' || name == 'hmd-frontmatter');
}

export interface RowOptions {
  title: string;
  /** Ranges of `title` to emphasise. */
  matches?: O.SearchMatches | null;
  note?: string;
  flair?: string;
  flairLabel?: string;
}

/** One popup row: `div.suggestion-content` (title, optional note) and an optional `div.suggestion-aux`. */
export function renderRow(el: HTMLElement, options: RowOptions): void {
  el.addClass('mod-complex');
  const content = el.createDiv({ cls: 'suggestion-content' });
  const title = content.createDiv({ cls: 'suggestion-title' });
  if (options.matches && options.matches.length) renderMatches(title, options.title, options.matches);
  else title.setText(options.title);
  if (options.note) content.createDiv({ cls: 'suggestion-note', text: options.note });
  if (options.flair) {
    const flair = el.createDiv({ cls: 'suggestion-aux' }).createSpan({ cls: 'suggestion-flair', text: options.flair });
    if (options.flairLabel) flair.setAttribute('aria-label', options.flairLabel);
  }
}

/**
 * Replaces `from..to` on one line with `text`, closing the wikilink with `]]` unless the text after
 * `to` already starts with it, and leaves the cursor after the closing brackets. One undo step.
 */
export function completeWikilink(editor: O.Editor, from: O.EditorPosition, to: O.EditorPosition, text: string): void {
  const closed = textAfter(editor, to).startsWith(']]');
  editor.transaction({
    changes: [{ from, to, text: closed ? text : text + ']]' }],
    selection: { from: { line: from.line, ch: from.ch + text.length + 2 } },
  });
}

/** Characters a tag may contain: anything but white space and punctuation other than `_`, `-` and `/`. */
export const TAG_CHAR = '[^\\u2000-\\u206F\\u2E00-\\u2E7F\'!"#$%&()*+,.:;<=>?@^`{|}~\\[\\]\\\\\\s]';
